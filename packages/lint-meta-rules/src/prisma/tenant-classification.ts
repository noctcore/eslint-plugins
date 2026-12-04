import type { IMetaCtx } from '@noctcore/harness';

import { isGlobPattern } from '../rules/glob-match';
import { delegateOf, isTenantBearing, readSchemaModels, type SchemaModel } from './schema-models';

/*
 * The schema half of `tenant-model-registry-parity` when it is widened past
 * exact column names: `tenantFields` patterns, and models owned through a
 * tenant-bearing owner. The messages follow `reconcileTenantRegistry` from
 * `@noctcore/eslint-plugin-prisma`, which the rule still uses unchanged when
 * neither widening is configured.
 */

export interface ClassificationInput {
  readonly schemaPath: string;
  readonly tenantFields: readonly string[];
  readonly ownerModels: readonly string[];
  readonly scopedModels: readonly string[];
  readonly unscopedByDesign: Readonly<Record<string, string>>;
}

export interface ClassificationMessage {
  /** Where to report it; the caller's registry file when omitted. */
  readonly file?: string;
  readonly text: string;
}

/** How a classified model reaches a tenant. */
type Reach = { readonly kind: 'column' } | { readonly kind: 'owner'; readonly owner: string; readonly via: readonly string[] };

/** The tenant fields, as a message names them: `tenantId + a column matching *TenantId`. */
function describeFields(tenantFields: readonly string[]): string {
  return tenantFields.map((entry) => (isGlobPattern(entry) ? `a column matching ${entry}` : entry)).join(' + ');
}

/**
 * Delegate accessor -> how it reaches a tenant, for every tenant-bearing model
 * and every model owned (directly or through another owned model) by one of
 * `owners`. A model with the tenant columns is tenant-bearing, never owned.
 */
function classify(
  models: readonly SchemaModel[],
  tenantFields: readonly string[],
  owners: ReadonlySet<string>,
): Map<string, Reach> {
  const reach = new Map<string, Reach>();
  for (const model of models) {
    if (isTenantBearing(model, tenantFields)) reach.set(delegateOf(model.name), { kind: 'column' });
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const model of models) {
      const accessor = delegateOf(model.name);
      if (reach.has(accessor)) continue;
      for (const relation of model.relations) {
        const target = delegateOf(relation.target);
        if (target === accessor) continue;
        if (owners.has(target) || reach.get(target)?.kind === 'owner') {
          reach.set(accessor, { kind: 'owner', owner: target, via: relation.fields });
          grew = true;
          break;
        }
      }
    }
  }
  return reach;
}

/** The widened reconciliation; see the file comment. */
export function classifySchemaModels(ctx: IMetaCtx, input: ClassificationInput): ClassificationMessage[] {
  const models = readSchemaModels(ctx, input.schemaPath);
  if (models === null) {
    return [
      {
        file: input.schemaPath,
        text: `Could not read a Prisma schema with any model at "${input.schemaPath}", so tenant-bearing models cannot be derived. Point \`schemaPath\` at the schema file or folder rather than dropping the check.`,
      },
    ];
  }

  const messages: ClassificationMessage[] = [];
  const known = new Set(models.map((model) => delegateOf(model.name)));
  const owners = new Set<string>();
  for (const owner of input.ownerModels) {
    const accessor = delegateOf(owner);
    if (known.has(accessor)) {
      owners.add(accessor);
    } else {
      messages.push({
        text: `\`ownerModels\` lists \`${owner}\`, but no model of that name is in the Prisma schema. Remove it, or fix the name.`,
      });
    }
  }

  const fields = describeFields(input.tenantFields);
  const ownerList = [...owners].map((owner) => `\`${owner}\``).join(', ');
  const classifiedAs = owners.size === 0 ? `with ${fields}` : `with ${fields} or owned through ${ownerList}`;
  const reach = classify(models, input.tenantFields, owners);
  const scoped = new Set(input.scopedModels);

  for (const model of [...reach.keys()].sort()) {
    const how = reach.get(model);
    const exemption = input.unscopedByDesign[model];
    if (scoped.has(model) && exemption !== undefined) {
      messages.push({
        text: `\`${model}\` is BOTH isolated by the tenant-scope extension and listed as unscoped by design. One of the two is wrong; the extension is the boundary, so drop the exemption unless the model is genuinely leaving it.`,
      });
      continue;
    }
    if (how?.kind === 'owner') {
      if (scoped.has(model)) {
        messages.push({
          text: `\`${model}\` is isolated by the tenant-scope extension, but it has no tenant column (${fields}) for the extension to inject: it reaches a tenant only through \`${how.owner}\`. Drop it from the scoped models and exempt it with how its queries are scoped instead.`,
        });
      } else if (exemption === undefined) {
        messages.push({
          text: `\`${model}\` has no tenant column but is owned through \`${how.owner}\` (via ${how.via.join(', ')}) in the Prisma schema, and it is neither isolated by the tenant-scope extension nor exempt, so nothing records how its queries are scoped. Add an unscoped-by-design entry saying how (every query names the owner, say), and give it hand-scope columns.`,
        });
      }
      continue;
    }
    if (!scoped.has(model) && exemption === undefined) {
      messages.push({
        text: `\`${model}\` carries ${fields} in the Prisma schema but is neither isolated by the tenant-scope extension nor exempt. Unless row-level security covers it, it has no tenant boundary at all. Add it to the extension, or add an unscoped-by-design entry saying how it is scoped instead.`,
      });
    }
  }

  for (const model of Object.keys(input.unscopedByDesign)) {
    if (!reach.has(model)) {
      messages.push({
        text: `\`${model}\` is listed as unscoped by design but no schema model ${classifiedAs} maps to that accessor. The exemption is stale: delete it, or fix the accessor name.`,
      });
    }
  }
  for (const model of input.scopedModels) {
    if (!reach.has(model)) {
      messages.push({
        text: `\`${model}\` is isolated by the tenant-scope extension but no schema model ${classifiedAs} maps to that accessor, so the scope filter can never match. Either the model lost its tenant column or the accessor is misspelled.`,
      });
    }
  }
  return messages;
}
