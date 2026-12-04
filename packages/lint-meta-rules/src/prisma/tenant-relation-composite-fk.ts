import type { IMetaRule, IViolation } from '@noctcore/harness';

import { readSchemaModels, type SchemaModel } from './schema-models';

/** A relation between tenant-bearing models that is keyed on one column on purpose. */
export interface CompositeFkWaiver {
  /** The model whose relations are waived, or every model when omitted. */
  readonly model?: string;
  /** The relation field, or every relation of `model` into `target` when omitted. */
  readonly field?: string;
  /** The model the relation points at. */
  readonly target: string;
  /** Why the relation cannot carry the tenant field, in a sentence a reviewer can check. */
  readonly reason: string;
}

/**
 * Options for {@link createTenantRelationCompositeFkRule}.
 *
 * Every path is relative to the repo root the harness runs in. Model names are
 * as the schema spells them (`Customer`).
 */
export interface TenantRelationCompositeFkOptions {
  /** Rule id, for running more than one instance. Default `tenant-relation-composite-fk`. */
  readonly id?: string;
  /** The Prisma schema: a `.prisma` file or a folder of them. Default `prisma/schema.prisma`. */
  readonly schemaPath?: string;
  /**
   * The tenant column, by exact name. A relation between two models that both
   * declare it must key on it. Default `tenantId`.
   */
  readonly tenantField?: string;
  /** Relations that are single-column on purpose, each with its reason. Default none. */
  readonly waivers?: readonly CompositeFkWaiver[];
  /** Whether a violation fails CI. Default `true`. */
  readonly ciCritical?: boolean;
}

const DEFAULT_ID = 'tenant-relation-composite-fk';
const DEFAULT_SCHEMA_PATH = 'prisma/schema.prisma';
const DEFAULT_TENANT_FIELD = 'tenantId';

function matches(waiver: CompositeFkWaiver, model: string, field: string, target: string): boolean {
  return (
    waiver.target === target &&
    (waiver.model === undefined || waiver.model === model) &&
    (waiver.field === undefined || waiver.field === field)
  );
}

/**
 * A relation between two tenant-bearing models keys on the tenant too.
 *
 * A tenant scope applied to the ROOT of a query (a client extension, a
 * repository filter) does nothing for what hangs under it: a nested `include`,
 * `select` or `connect` follows the foreign key wherever it points. That is
 * safe only when every relation from one tenant-bearing model to another is a
 * composite key, `fields: [tenantId, x]` onto `references: [tenantId, id]`, so
 * the database itself refuses a child and parent of different tenants. A
 * single-column `@relation(fields: [customerId], references: [id])` between two
 * scoped models migrates, passes every single-tenant test, and lets a nested
 * read return another tenant's row.
 */
export function createTenantRelationCompositeFkRule(options: TenantRelationCompositeFkOptions = {}): IMetaRule {
  const id = options.id ?? DEFAULT_ID;
  const schemaPath = options.schemaPath ?? DEFAULT_SCHEMA_PATH;
  const tenantField = options.tenantField ?? DEFAULT_TENANT_FIELD;
  const waivers = options.waivers ?? [];

  return {
    id,
    category: 'config',
    ciCritical: options.ciCritical ?? true,
    description:
      'Every Prisma @relation between two models that both carry the tenant field keys on that field in fields and references (a composite foreign key), so a nested include or connect cannot cross tenants; exceptions are waived with a reason.',
    run(ctx) {
      const violations: IViolation[] = [];
      const report = (file: string, message: string): void => {
        violations.push({ file, rule: id, message });
      };

      const models = readSchemaModels(ctx, schemaPath);
      if (models === null) {
        report(
          schemaPath,
          `Could not read a Prisma schema with any model at "${schemaPath}", so no relation can be checked. Point \`schemaPath\` at the schema file or folder rather than dropping the check.`,
        );
        return violations;
      }

      const hasTenant = (model: SchemaModel): boolean => model.fields.some((field) => field.name === tenantField);
      const bearing = new Set(models.filter(hasTenant).map((model) => model.name));
      const used = new Set<CompositeFkWaiver>();

      for (const model of models) {
        if (!bearing.has(model.name)) continue;
        for (const relation of model.relations) {
          if (!bearing.has(relation.target)) continue;
          const local = relation.fields.indexOf(tenantField);
          const remote = relation.references.indexOf(tenantField);
          if (local >= 0 && local === remote) continue;
          // A waiver is used only when it suppresses a finding: one on a
          // relation that is composite now is stale.
          const waiver = waivers.find((entry) => matches(entry, model.name, relation.field, relation.target));
          if (waiver !== undefined) {
            used.add(waiver);
            continue;
          }
          report(
            model.file,
            `${model.file}:${String(relation.line)} \`${model.name}.${relation.field}\` joins two tenant-bearing models on (${relation.fields.join(', ')}) -> ${relation.target}(${relation.references.join(', ')}) without \`${tenantField}\` on both sides at the same position, so the database accepts a ${model.name} pointing at another tenant's ${relation.target}, and a nested include or connect follows it past a root-level tenant scope. Make it \`fields: [${tenantField}, ...]\`, \`references: [${tenantField}, id]\` (the target needs @@unique([${tenantField}, id])), or waive it with the reason.`,
          );
        }
      }

      for (const waiver of waivers) {
        const scope = `${waiver.model ?? '*'}.${waiver.field ?? '*'} -> ${waiver.target}`;
        if ((waiver.reason ?? '').trim() === '') {
          report(schemaPath, `The waiver for ${scope} gives no reason. Say why the relation cannot carry \`${tenantField}\`.`);
        }
        if (!used.has(waiver)) {
          report(
            schemaPath,
            `The waiver for ${scope} matches no relation between tenant-bearing models (it is gone, renamed, or composite now). Remove it: a stale waiver pre-approves the next relation of that shape.`,
          );
        }
      }
      return violations;
    },
  };
}
