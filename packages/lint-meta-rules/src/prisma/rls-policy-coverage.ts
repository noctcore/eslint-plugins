import { createHash } from 'node:crypto';

import type { IMetaRule, IViolation } from '@noctcore/harness';

import { foldRls, type FoldedRls, type TableRls } from './migration-rls';
import { readSchemaModels, tenantBearingModels, type SchemaModel } from './schema-models';

/** A model whose policy is decided and not built yet. */
export interface RlsPendingEntry {
  /** The open issue that will give it a policy, in whatever form your tracker uses (`#673`, `PROJ-12`, a URL). */
  readonly issue: string;
  readonly reason: string;
}

/** An applied migration whose DO body statements are accepted, pinned to its content. */
export interface RlsAcknowledgedMigration {
  readonly reason: string;
  /**
   * The SHA-256 (hex) of the file's content with line endings normalised to
   * `\n`, as `git cat-file blob HEAD:<path> | shasum -a 256` prints it for a
   * file committed with LF endings. A changed file no longer matches, so a
   * statement added later is not silenced; the finding prints the new hash.
   */
  readonly sha256: string;
}

/** The hash an acknowledgment pins: SHA-256 hex of the content, line endings normalised to `\n`. */
export function migrationContentHash(sql: string): string {
  return createHash('sha256').update(sql.replace(/\r\n/gu, '\n'), 'utf8').digest('hex');
}

/**
 * Options for {@link createRlsPolicyCoverageRule}.
 *
 * Every path is relative to the repo root the harness runs in. Map keys are
 * Prisma model names (`Invoice`), as the schema spells them; policy names are
 * as the migrations spell them (quoted names keep their case, unquoted ones
 * fold to lower case).
 */
export interface RlsPolicyCoverageOptions {
  /** Rule id, for running more than one instance. Default `rls-policy-coverage`. */
  readonly id?: string;
  /** The Prisma schema: a `.prisma` file or a folder of them. Default `prisma/schema.prisma`. */
  readonly schemaPath?: string;
  /**
   * Glob of the migration files, replayed in path order. Default
   * `prisma/migrations/*\/migration.sql` (Prisma Migrate's layout, whose folder
   * names sort by timestamp).
   */
  readonly migrationsGlob?: string;
  /**
   * Which models must be covered: `'tenant'` (every model carrying the
   * `tenantFields`), `'all'` (every model of the schema), or an explicit list of
   * model names. Default `'tenant'`.
   */
  readonly models?: 'tenant' | 'all' | readonly string[];
  /**
   * The columns that make a model tenant-bearing, for `models: 'tenant'`: exact
   * names or patterns (`*TenantId`), all of which a model must carry. Default
   * `['tenantId']`, as `tenant-model-registry-parity` reads it.
   */
  readonly tenantFields?: readonly string[];
  /**
   * A regular expression (source text) a policy must match to count as binding
   * rows to the tenant. It is tested on each expression of the policy (`USING`,
   * `WITH CHECK`) with comments removed; a match must start in code, not inside
   * a string literal, and every branch of a top-level `OR` must carry one.
   * Default `current_setting\s*\(`; a project with its own function passes
   * something like `"app_current_tenant_id"\s*\(`.
   */
  readonly tenantPredicate?: string;
  /**
   * When set, the covering read policy must also carry this name, with
   * `{table}` replaced by the table name, e.g. `{table}_tenant_isolation`.
   */
  readonly tenantPolicyName?: string;
  /** Model -> why it needs no policy. */
  readonly exempt?: Readonly<Record<string, string>>;
  /** Model -> the open issue that will give it a policy, and why it has none yet. */
  readonly pending?: Readonly<Record<string, RlsPendingEntry>>;
  /**
   * A regular expression (source text) every `pending` issue must match, such as
   * `^#\d+$`. Default: any non-empty text, so no tracker is assumed. Whether the
   * issue is still open is never checked: the rule runs offline.
   */
  readonly issuePattern?: string;
  /**
   * Policy -> why it may skip the tenant predicate. Only an INSERT policy can be
   * open: Postgres ORs the permissive policies of a command, so an open policy
   * for any other command would show or hand over every tenant's rows.
   */
  readonly openPolicies?: Readonly<Record<string, string>>;
  /**
   * Migration path (as the glob returns it) -> why its DO body statements are
   * accepted, and the hash of the content that was reviewed: a DO body already
   * applied that cannot be edited (its checksum is recorded), such as an
   * idempotent `IF NOT EXISTS ... CREATE POLICY`.
   *
   * While the hash matches, the file's DO body findings are silenced. A
   * statement there that removes or widens coverage is still assumed to run; one
   * that adds coverage (ENABLE, FORCE, a binding or restrictive CREATE POLICY)
   * is applied only when it is sure to run: at the top level of the outermost
   * BEGIN block (no enclosing IF, CASE, LOOP or nested block), in a block with
   * no EXCEPTION section, with no RETURN, EXIT, CONTINUE, ROLLBACK or RAISE
   * above NOTICE before it and no ROLLBACK after it, or a CREATE POLICY
   * directly under `IF NOT EXISTS (SELECT ... FROM pg_policies WHERE ...
   * policyname = '<the same name>' ...) THEN`.
   * So an unconditional `DROP POLICY IF EXISTS ...; CREATE POLICY ...` block,
   * or the recognised guard, counts like plain statements; anything behind
   * other control flow is silenced but adds nothing. A rename inside a DO body, a
   * statement whose table is not read, and a file that does not lex are never
   * silenced. An entry whose hash no longer matches, or whose file has nothing
   * to silence, is reported.
   */
  readonly acknowledgedMigrations?: Readonly<Record<string, RlsAcknowledgedMigration>>;
  /** Shorter than this and a reason is a label, not a reason. Default `20`. */
  readonly minReasonLength?: number;
  /** Path reported for map problems. Default: `schemaPath`. */
  readonly registryFile?: string;
  /** Whether a violation fails CI. Default `true`. */
  readonly ciCritical?: boolean;
}

const DEFAULT_ID = 'rls-policy-coverage';
const DEFAULT_SCHEMA_PATH = 'prisma/schema.prisma';
const DEFAULT_MIGRATIONS_GLOB = 'prisma/migrations/*/migration.sql';
const DEFAULT_TENANT_FIELDS = ['tenantId'];
const DEFAULT_TENANT_PREDICATE = 'current_setting\\s*\\(';
const DEFAULT_MIN_REASON_LENGTH = 20;

/** Whether the migrations touched the table's row-level security at all. */
function isBound(state: TableRls | undefined): boolean {
  return state !== undefined && (state.enabled || state.forced || state.policies.size > 0);
}

/** A regular expression from option text, or `null` when it does not compile. */
function compile(source: string): RegExp | null {
  try {
    return new RegExp(source, 'u');
  } catch {
    return null;
  }
}

/**
 * Every tenant-scoped table is bound by row-level security in the migrations,
 * or the reason it is not is on the record.
 *
 * Row-level security is the tenant boundary under the application's own scope,
 * and it only holds for a table somebody remembered to give a policy. A table
 * added without one is readable across every tenant the moment a query slips
 * past the application layer, and nothing fails. So every model the rule holds
 * is in one of three states: covered (the migrations, replayed in order, leave
 * its table with ENABLE and FORCE ROW LEVEL SECURITY and a read policy matching
 * the tenant predicate), exempt with a reason, or pending with the issue that
 * will cover it. The maps are held to the migrations the other way too, and
 * every policy that skips the tenant predicate must be a listed INSERT policy.
 *
 * A policy binds when each expression it has (USING, WITH CHECK) calls the
 * predicate in code, outside string literals, on every top-level OR branch. An
 * AS RESTRICTIVE policy is never open and never the covering read policy.
 * Statements inside a DO body are folded pessimistically (one that adds
 * coverage is assumed not to run, one that removes or widens it is assumed to
 * run) and reported as unreadable, unless the file is in
 * `acknowledgedMigrations` with a matching hash: then they are folded as
 * written and silenced, except a rename and a statement whose table is not
 * read.
 * What it cannot see: whether that expression is RIGHT (what the predicate is
 * compared with, a nested OR). Fails closed on an unreadable schema, a migration
 * file it cannot read, and SQL it cannot lex or fold (a DO body, dollar-quoted
 * or a plain string, that touches row-level security).
 */
export function createRlsPolicyCoverageRule(options: RlsPolicyCoverageOptions = {}): IMetaRule {
  const id = options.id ?? DEFAULT_ID;
  const schemaPath = options.schemaPath ?? DEFAULT_SCHEMA_PATH;
  const migrationsGlob = options.migrationsGlob ?? DEFAULT_MIGRATIONS_GLOB;
  const scope = options.models ?? 'tenant';
  const tenantFields = options.tenantFields ?? DEFAULT_TENANT_FIELDS;
  const predicateSource = options.tenantPredicate ?? DEFAULT_TENANT_PREDICATE;
  const exempt = options.exempt ?? {};
  const pending = options.pending ?? {};
  const openPolicies = options.openPolicies ?? {};
  const acknowledged = options.acknowledgedMigrations ?? {};
  const minReason = options.minReasonLength ?? DEFAULT_MIN_REASON_LENGTH;
  const registryFile = options.registryFile ?? schemaPath;

  return {
    id,
    category: 'config',
    ciCritical: options.ciCritical ?? true,
    description:
      'Every tenant-scoped Prisma model has ENABLE and FORCE row level security and a tenant policy in the migrations, or a reasoned exemption, or a pending entry naming an issue; no other policy skips the tenant unless listed.',
    run(ctx) {
      const violations: IViolation[] = [];
      const report = (file: string, message: string): void => {
        violations.push({ file, rule: id, message });
      };

      const predicate = compile(predicateSource);
      if (predicate === null) {
        report(registryFile, `\`tenantPredicate\` is not a valid regular expression (${predicateSource}), so no policy can be judged. Fix the option rather than dropping the check.`);
        return violations;
      }
      const issuePattern = options.issuePattern === undefined ? null : compile(options.issuePattern);
      if (options.issuePattern !== undefined && issuePattern === null) {
        report(registryFile, `\`issuePattern\` is not a valid regular expression (${options.issuePattern}). Fix the option.`);
      }

      const models = readSchemaModels(ctx, schemaPath);
      if (models === null) {
        report(
          schemaPath,
          `Could not read a Prisma schema with any model at "${schemaPath}", so no table can be held to a row-level security policy. Point \`schemaPath\` at the schema file or folder rather than dropping the check.`,
        );
        return violations;
      }

      const migrations: { name: string; sql: string }[] = [];
      const hashes = new Map<string, string>();
      for (const file of ctx.glob(migrationsGlob).sort()) {
        const sql = ctx.read(file);
        if (sql === null) {
          report(
            file,
            `Cannot read ${file}, so its row-level security statements cannot be folded. The coverage check fails closed on a migration it cannot read.`,
          );
          continue;
        }
        migrations.push({ name: file, sql });
        if (Object.hasOwn(acknowledged, file)) hashes.set(file, migrationContentHash(sql));
      }
      // An acknowledgment holds only while the file hashes to what was reviewed.
      const pinned = new Set<string>();
      for (const [migration, entry] of Object.entries(acknowledged)) {
        const actual = hashes.get(migration);
        const expected = (entry.sha256 ?? '').trim().toLowerCase();
        if (actual === undefined) continue;
        if (actual === expected) {
          pinned.add(migration);
        } else {
          report(
            registryFile,
            `\`acknowledgedMigrations\` pins \`${migration}\` to sha256 ${expected === '' ? '(none)' : expected}, but its content now hashes to ${actual}. The acknowledgment is ignored: review the file's DO blocks again, then update the hash.`,
          );
        }
      }
      // A pinned file's DO bodies were reviewed: what they add counts when it is sure to run.
      const folded: FoldedRls = foldRls(migrations, predicate, { trusted: pinned });

      const byName = new Map(models.map((model) => [model.name, model]));
      let held: SchemaModel[];
      if (scope === 'all') {
        held = models;
      } else if (scope === 'tenant') {
        held = tenantBearingModels(models, tenantFields);
      } else {
        held = [];
        for (const name of scope) {
          const model = byName.get(name);
          if (model === undefined) {
            report(registryFile, `\`models\` lists \`${name}\`, but no model of that name is in "${schemaPath}". Remove the entry, or fix the name.`);
          } else {
            held.push(model);
          }
        }
      }

      // A DROP TABLE or rename inside a DO body matters only for a table the
      // rule tracks (held, or tenant-bearing); one it cannot name always does.
      const tracked = new Set([...held, ...tenantBearingModels(models, tenantFields)].map((model) => model.table));
      const unterminated = new Set(folded.unreadable.filter((entry) => entry.kind === 'unterminated').map((entry) => entry.migration));
      const silenceable = new Set<string>();
      for (const entry of folded.unreadable) {
        if (entry.kind === 'do-table' && entry.tables !== undefined && !entry.tables.some((table) => tracked.has(table))) {
          continue;
        }
        if (entry.acknowledgeable) {
          silenceable.add(entry.migration);
          if (pinned.has(entry.migration)) continue;
        }
        const ignored =
          entry.kind === 'unterminated' && Object.hasOwn(acknowledged, entry.migration)
            ? ' Its `acknowledgedMigrations` entry is ignored: a file that does not lex is never silenced.'
            : '';
        const remedy = entry.acknowledgeable
          ? ' To clear it: if the migration is not applied yet, write the DO body as plain statements; if it is applied and cannot change, list it in `acknowledgedMigrations` with the reason and its sha256. Its DO body statements that add coverage then count only when they are sure to run (top level of the outermost block, or the IF NOT EXISTS pg_policies guard); ones behind other control flow add nothing.'
          : entry.kind === 'unterminated'
            ? ' To clear it: close what the file leaves open. No acknowledgment applies to a file that does not lex.'
            : entry.rename === true
              ? ' To clear it: write the rename as a plain `ALTER TABLE ... RENAME TO` statement. A rename inside a DO body cannot be acknowledged, because the rule cannot tell which name ends up covered, so keep renames out of DO bodies.'
              : ' To clear it: write the statement as a plain `ALTER TABLE`, `CREATE POLICY`, `DROP POLICY` or `DROP TABLE` that names its table. A statement whose table is not read cannot be acknowledged, so keep such statements out of DO bodies.';
        report(
          entry.migration,
          `Cannot fold the row-level security statements of ${entry.migration}: ${entry.why}. The coverage check fails closed on SQL it cannot read.${remedy}${ignored}`,
        );
      }
      for (const migration of Object.keys(acknowledged)) {
        if (!silenceable.has(migration) && !unterminated.has(migration)) {
          report(
            registryFile,
            `\`acknowledgedMigrations\` lists \`${migration}\`, but no migration of that path has a DO body statement an acknowledgment can silence. Remove the entry.`,
          );
        }
      }

      const missingFor = (model: SchemaModel, state: TableRls | undefined): string[] => {
        const missing: string[] = [];
        if (state?.enabled !== true) missing.push('ENABLE ROW LEVEL SECURITY');
        if (state?.forced !== true) missing.push('FORCE ROW LEVEL SECURITY');
        const wanted = options.tenantPolicyName?.replaceAll('{table}', model.table);
        const readPolicy = [...(state?.policies ?? new Map())].some(
          ([name, policy]) =>
            !policy.restrictive &&
            policy.readsTenant &&
            policy.usingBound === true &&
            (policy.command === 'ALL' || policy.command === 'SELECT') &&
            (wanted === undefined || name === wanted),
        );
        if (!readPolicy) {
          const onlyRestrictive = [...(state?.policies ?? new Map())].some(
            ([name, policy]) =>
              policy.restrictive &&
              policy.readsTenant &&
              (policy.command === 'ALL' || policy.command === 'SELECT') &&
              (wanted === undefined || name === wanted),
          );
          missing.push(
            (wanted === undefined
              ? 'a policy for reads that matches the tenant predicate'
              : `a policy for reads named \`${wanted}\` that matches the tenant predicate`) +
              (onlyRestrictive ? ' (an AS RESTRICTIVE policy does not count)' : ''),
          );
        }
        return missing;
      };

      for (const model of held) {
        const state = folded.tables.get(model.table);
        const isExempt = Object.hasOwn(exempt, model.name);
        const isPending = Object.hasOwn(pending, model.name);
        if (isExempt && isPending) {
          report(registryFile, `\`${model.name}\` is in both \`exempt\` and \`pending\`. It is either staying without a policy or getting one: keep one entry.`);
        }
        if (isExempt || isPending) {
          if (isBound(state)) {
            report(
              registryFile,
              `\`${model.name}\` is in \`${isExempt ? 'exempt' : 'pending'}\`, but the migrations give its table row-level security. Remove the entry: the map must not describe a table that is bound.`,
            );
          }
          continue;
        }
        const missing = missingFor(model, state);
        if (missing.length > 0) {
          report(
            model.file,
            `${model.file}:${String(model.line)} \`${model.name}\` is not covered by row-level security: after every migration its table \`${model.table}\` lacks ${missing.join(', ')}. Give it the policy in the migration that creates it, or record why it needs none (\`exempt\`) or which open issue will add it (\`pending\`).`,
          );
        }
      }

      for (const [table, state] of folded.tables) {
        for (const [policy, { command, readsTenant, restrictive }] of state.policies) {
          // A restrictive policy is ANDed with the permissive ones: it can only narrow access.
          if (readsTenant || restrictive) continue;
          if (!Object.hasOwn(openPolicies, policy)) {
            report(
              migrationsGlob,
              `Policy \`${policy}\` on \`${table}\` does not match the tenant predicate. Postgres ORs the permissive policies of a command, so it widens what every tenant policy on the table allows. Bind it to the tenant, or, for an INSERT that must be open, list it in \`openPolicies\` with the reason.`,
            );
          } else if (command !== 'INSERT') {
            report(
              registryFile,
              `Policy \`${policy}\` on \`${table}\` is in \`openPolicies\` but applies to ${command}. Only an INSERT policy may be open: for any other command it would show or hand over every tenant's rows.`,
            );
          }
        }
      }

      const livePolicies = new Set([...folded.tables.values()].flatMap((state) => [...state.policies.keys()]));
      for (const policy of Object.keys(openPolicies)) {
        if (!livePolicies.has(policy)) {
          report(registryFile, `\`openPolicies\` lists \`${policy}\`, but no migration leaves a policy of that name. Remove the entry.`);
        }
      }

      const entries: readonly (readonly [string, string, string])[] = [
        ...Object.entries(exempt).map(([model, reason]) => ['exempt', model, reason] as const),
        ...Object.entries(pending).map(([model, entry]) => ['pending', model, entry.reason] as const),
        ...Object.entries(openPolicies).map(([policy, reason]) => ['openPolicies', policy, reason] as const),
        ...Object.entries(acknowledged).map(([migration, entry]) => ['acknowledgedMigrations', migration, entry.reason] as const),
      ];
      for (const [map, key, reason] of entries) {
        if (map !== 'openPolicies' && map !== 'acknowledgedMigrations' && !byName.has(key)) {
          report(registryFile, `\`${map}\` lists \`${key}\`, but no model of that name is in "${schemaPath}". Remove the entry.`);
        }
        const length = (reason ?? '').trim().length;
        if (length < minReason) {
          report(registryFile, `\`${map}\` gives \`${key}\` no real reason (${String(length)} characters). Say why, in a sentence a reviewer can check.`);
        }
      }
      for (const [model, entry] of Object.entries(pending)) {
        const issue = (entry.issue ?? '').trim();
        if (issue === '') {
          report(registryFile, `\`pending\` names no issue for \`${model}\`. A pending policy names the open issue that will add it.`);
        } else if (issuePattern !== null && !issuePattern.test(issue)) {
          report(registryFile, `\`pending\` names \`${issue}\` for \`${model}\`, which does not match \`issuePattern\` (${options.issuePattern ?? ''}). Name the issue the way your tracker spells it.`);
        }
      }
      return violations;
    },
  };
}
