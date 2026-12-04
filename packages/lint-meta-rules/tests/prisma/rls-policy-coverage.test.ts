import { describe, expect, test } from 'bun:test';

import { createRlsPolicyCoverageRule, migrationContentHash, type RlsPolicyCoverageOptions } from '../../src/prisma';
import { createFakeCtx } from '../test-utils/createFakeCtx';

const SCHEMA = 'prisma/schema.prisma';
const MIGRATIONS = 'prisma/migrations';
const PREDICATE = '"app_current_tenant_id"\\s*\\(';

const POLICY = (table: string, column = 'tenantId'): string => `
ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY;
CREATE POLICY "${table}_tenant_isolation" ON "${table}" AS PERMISSIVE FOR ALL
    USING ("${column}" = "app_current_tenant_id"())
    WITH CHECK ("${column}" = "app_current_tenant_id"());
`;

const REASON = 'Global rows that belong to no tenant: the table has no tenant column at all.';

/** A model block: tenant-bearing unless `fields` says otherwise. */
const model = (name: string, fields: readonly string[] = ['tenantId'], extra = ''): string =>
  `model ${name} {\n  id String @id\n${fields.map((field) => `  ${field} String\n`).join('')}${extra}}\n`;

function run(
  models: readonly string[],
  migrations: Readonly<Record<string, string>>,
  options: RlsPolicyCoverageOptions = {},
): string[] {
  const files: Record<string, string> = { [SCHEMA]: models.join('\n') };
  for (const [name, sql] of Object.entries(migrations)) files[`${MIGRATIONS}/${name}/migration.sql`] = sql;
  const rule = createRlsPolicyCoverageRule({ tenantPredicate: PREDICATE, ...options });
  return (rule.run?.(createFakeCtx({ files })) ?? []).map((violation) => {
    expect(violation.rule).toBe(options.id ?? 'rls-policy-coverage');
    return violation.message;
  });
}

describe('rls-policy-coverage', () => {
  test('passes a covered tenant model, an exempt one and a pending one', () => {
    expect(
      run(
        [model('Invoice'), model('Permission'), model('AuditEntry')],
        { '1_policies': POLICY('Invoice') },
        {
          exempt: { Permission: REASON },
          pending: { AuditEntry: { issue: '#673', reason: REASON } },
        },
      ),
    ).toEqual([]);
  });

  test('holds only the tenant-bearing models by default; a model with no tenant column is not asked', () => {
    expect(run([model('Invoice'), model('Country', ['code'])], { '1_policies': POLICY('Invoice') })).toEqual([]);
  });

  test('reports a tenant model with no policy, no exemption and no pending entry, naming what is missing', () => {
    const [message, ...rest] = run([model('Invoice'), model('Customer')], { '1_policies': POLICY('Customer') });
    expect(rest).toEqual([]);
    expect(message ?? '').toMatch(/^prisma\/schema\.prisma:1 `Invoice` is not covered/u);
    expect(message ?? '').toMatch(/lacks ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY, a policy for reads/u);
    expect(message ?? '').toMatch(/`exempt`.*`pending`/u);
  });

  test('the consumer shape: a new migration adds a scoped table without a policy', () => {
    const migrations = {
      '20260101000000_init': POLICY('Customer'),
      '20260102000000_invoice': 'CREATE TABLE "Invoice" ("id" TEXT NOT NULL, "tenantId" TEXT NOT NULL);',
    };
    const red = run([model('Customer'), model('Invoice')], migrations);
    expect(red.length).toBe(1);
    expect(red[0] ?? '').toMatch(/`Invoice` is not covered by row-level security/u);

    const green = run([model('Customer'), model('Invoice')], {
      ...migrations,
      '20260102000000_invoice': `CREATE TABLE "Invoice" ("id" TEXT NOT NULL, "tenantId" TEXT NOT NULL);${POLICY('Invoice')}`,
    });
    expect(green).toEqual([]);
  });

  test('reports each half of a half-bound table: enabled without FORCE, or without a read policy', () => {
    const noForce = run([model('Invoice')], {
      '1_policies': POLICY('Invoice'),
      '2_undo': `ALTER TABLE "Invoice" NO FORCE ROW LEVEL SECURITY;`,
    });
    expect(noForce.length).toBe(1);
    expect(noForce[0] ?? '').toMatch(/lacks FORCE ROW LEVEL SECURITY\. /u);

    const insertOnly = run([model('Invoice')], {
      '1_policies': `
ALTER TABLE "Invoice" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Invoice" FORCE ROW LEVEL SECURITY;
CREATE POLICY "Invoice_insert" ON "Invoice" FOR INSERT WITH CHECK ("tenantId" = "app_current_tenant_id"());`,
    });
    expect(insertOnly.length).toBe(1);
    expect(insertOnly[0] ?? '').toMatch(/lacks a policy for reads that matches the tenant predicate/u);
  });

  test('reports a policy that was dropped, or switched off, by a later migration', () => {
    const dropped = run([model('Invoice')], {
      '1_policies': POLICY('Invoice'),
      '2_drop': `DROP POLICY "Invoice_tenant_isolation" ON "Invoice";`,
    });
    expect(dropped[0] ?? '').toMatch(/lacks a policy for reads/u);
    const disabled = run([model('Invoice')], {
      '1_policies': POLICY('Invoice'),
      '2_off': `ALTER TABLE "Invoice" DISABLE ROW LEVEL SECURITY;`,
    });
    expect(disabled[0] ?? '').toMatch(/lacks ENABLE ROW LEVEL SECURITY\. /u);
  });

  test('reads the table name a model maps to, and an unquoted name as Postgres folds it', () => {
    const mapped = model('Invoice', ['tenantId'], '  @@map("invoices")\n');
    expect(run([mapped], { '1': POLICY('invoices') })).toEqual([]);
    expect(run([mapped], { '1': POLICY('Invoice') }).length).toBe(1);
    // `ALTER TABLE Invoice` names the table "invoice", not the "Invoice" Prisma creates.
    const unquoted = `ALTER TABLE Invoice ENABLE ROW LEVEL SECURITY;\nALTER TABLE Invoice FORCE ROW LEVEL SECURITY;\nCREATE POLICY p ON Invoice USING ("tenantId" = "app_current_tenant_id"());`;
    expect(run([model('Invoice')], { '1': unquoted })[0] ?? '').toMatch(/`Invoice` is not covered/u);
  });

  test('reports a policy that does not read the tenant, because permissive policies are ORed', () => {
    const open = `CREATE POLICY "Invoice_everyone" ON "Invoice" FOR SELECT USING (true);`;
    const found = run([model('Invoice')], { '1_policies': POLICY('Invoice'), '2_open': open });
    expect(found.length).toBe(1);
    expect(found[0] ?? '').toMatch(/Policy `Invoice_everyone` on `Invoice` does not match the tenant predicate/u);
  });

  test('lets a named INSERT policy be open, and refuses the same name for any other command', () => {
    const insert = `CREATE POLICY "Account_signup_insert" ON "Account" FOR INSERT WITH CHECK (true);`;
    const select = `CREATE POLICY "Account_signup_insert" ON "Account" FOR SELECT USING (true);`;
    const openPolicies = { Account_signup_insert: REASON };
    const bound = { '1_policies': POLICY('Account', 'id') };

    expect(run([model('Account')], { ...bound, '2_open': insert }, { openPolicies })).toEqual([]);
    const refused = run([model('Account')], { ...bound, '2_open': select }, { openPolicies });
    expect(refused.length).toBe(1);
    expect(refused[0] ?? '').toMatch(/is in `openPolicies` but applies to SELECT/u);
  });

  test('holds the maps to the migrations: a bound table may not stay exempt or pending', () => {
    const migrations = { '1_policies': POLICY('Invoice') + POLICY('AuditEntry') };
    const exempt = run([model('Invoice')], migrations, { exempt: { Invoice: REASON } });
    expect(exempt[0] ?? '').toMatch(/`Invoice` is in `exempt`, but the migrations give/u);
    const pending = run([model('AuditEntry')], migrations, {
      pending: { AuditEntry: { issue: '#673', reason: REASON } },
    });
    expect(pending[0] ?? '').toMatch(/`AuditEntry` is in `pending`, but the migrations give/u);
  });

  test('reports a stale, doubled, unreasoned or issueless map entry', () => {
    const found = run(
      [model('Permission')],
      {},
      {
        exempt: { Permission: 'global', Gone: REASON },
        pending: { Permission: { issue: ' ', reason: REASON } },
        openPolicies: { Nowhere_insert: REASON },
      },
    );
    expect(found.map((message) => message.replace(/\. .*$/u, '').replace(/, but.*$/u, ''))).toEqual([
      '`Permission` is in both `exempt` and `pending`',
      '`openPolicies` lists `Nowhere_insert`',
      '`exempt` gives `Permission` no real reason (6 characters)',
      '`exempt` lists `Gone`',
      '`pending` names no issue for `Permission`',
    ]);
  });

  test('checks the issue against `issuePattern` when one is set, with no tracker assumed otherwise', () => {
    const pending = { AuditEntry: { issue: 'PROJ-12', reason: REASON } };
    expect(run([model('AuditEntry')], {}, { pending })).toEqual([]);
    const found = run([model('AuditEntry')], {}, { pending, issuePattern: '^#\\d+$' });
    expect(found.length).toBe(1);
    expect(found[0] ?? '').toMatch(/`pending` names `PROJ-12` for `AuditEntry`, which does not match/u);
  });

  test('`models: "all"` holds every model, and an explicit list holds exactly those', () => {
    const schema = [model('Invoice'), model('Country', ['code'])];
    const all = run(schema, { '1': POLICY('Invoice') }, { models: 'all' });
    expect(all.length).toBe(1);
    expect(all[0] ?? '').toMatch(/`Country` is not covered/u);
    expect(run(schema, {}, { models: ['Country'] }).map((message) => /`(\w+)` is not/u.exec(message)?.[1])).toEqual([
      'Country',
    ]);
    const missing = run(schema, {}, { models: ['Ghost'] });
    expect(missing[0] ?? '').toMatch(/`models` lists `Ghost`, but no model of that name/u);
  });

  test('takes tenant fields as patterns', () => {
    const schema = [model('Invite', ['ownerTenantId'])];
    expect(run(schema, {})).toEqual([]);
    expect(run(schema, {}, { tenantFields: ['*TenantId'] })[0] ?? '').toMatch(/`Invite` is not covered/u);
  });

  test('requires the covering policy to carry `tenantPolicyName` when it is set', () => {
    const named = { tenantPolicyName: '{table}_tenant_isolation' };
    expect(run([model('Invoice')], { '1': POLICY('Invoice') }, named)).toEqual([]);
    const renamed = run(
      [model('Invoice')],
      { '1': POLICY('Invoice'), '2': `ALTER POLICY "Invoice_tenant_isolation" ON "Invoice" RENAME TO "scope";` },
      named,
    );
    expect(renamed[0] ?? '').toMatch(/lacks a policy for reads named `Invoice_tenant_isolation`/u);
  });

  test('defaults the predicate to a `current_setting(` call', () => {
    const sql = POLICY('Invoice').replaceAll('"app_current_tenant_id"()', "current_setting('app.tenant_id')");
    const rule = createRlsPolicyCoverageRule();
    const ctx = createFakeCtx({
      files: { [SCHEMA]: model('Invoice'), [`${MIGRATIONS}/1/migration.sql`]: sql },
    });
    expect(rule.run?.(ctx)).toEqual([]);
  });

  test('reports map problems on `registryFile` and honours `id` and `migrationsGlob`', () => {
    const files = {
      [SCHEMA]: model('Invoice'),
      'db/sql/001.sql': POLICY('Invoice'),
    };
    const rule = createRlsPolicyCoverageRule({
      id: 'rls',
      tenantPredicate: PREDICATE,
      migrationsGlob: 'db/sql/*.sql',
      registryFile: 'src/rls.ts',
      exempt: { Gone: REASON },
    });
    const violations = rule.run?.(createFakeCtx({ files })) ?? [];
    expect(violations.map((violation) => [violation.rule, violation.file])).toEqual([['rls', 'src/rls.ts']]);
  });

  test('fails closed on migration SQL it cannot read, and on a schema with no model', () => {
    const unreadable = run([model('Permission')], { '1_open': `/* never closed` }, { exempt: { Permission: REASON } });
    expect(unreadable.length).toBe(1);
    expect(unreadable[0] ?? '').toMatch(/Cannot fold the row-level security statements of prisma\/migrations\/1_open/u);
    expect(run([], {})[0] ?? '').toMatch(/Could not read a Prisma schema with any model/u);
  });

  test('fails closed on a `tenantPredicate` that is not a regular expression', () => {
    expect(run([model('Invoice')], { '1': POLICY('Invoice') }, { tenantPredicate: '(' })[0] ?? '').toMatch(
      /`tenantPredicate` is not a valid regular expression/u,
    );
  });

  test('fails closed on a globbed migration it cannot read, rather than reading it as empty', () => {
    const files = {
      [SCHEMA]: model('Invoice'),
      [`${MIGRATIONS}/1_policies/migration.sql`]: POLICY('Invoice'),
      [`${MIGRATIONS}/2_later/migration.sql`]: null,
    };
    const messages = (createRlsPolicyCoverageRule({ tenantPredicate: PREDICATE }).run?.(createFakeCtx({ files })) ?? []).map(
      (violation) => [violation.file, violation.message],
    );
    expect(messages).toEqual([
      [`${MIGRATIONS}/2_later/migration.sql`, expect.stringMatching(/Cannot read .*fails closed/u)],
    ]);
  });

  test('an open USING beside a bound WITH CHECK neither covers reads nor escapes the open-policy check', () => {
    const sql = `ALTER TABLE "Invoice" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Invoice" FORCE ROW LEVEL SECURITY;
CREATE POLICY "Invoice_tenant_isolation" ON "Invoice" FOR ALL
    USING (true) WITH CHECK ("tenantId" = "app_current_tenant_id"());`;
    const messages = run([model('Invoice')], { '1': sql });
    expect(messages).toEqual([
      expect.stringMatching(/`Invoice` is not covered.*a policy for reads that matches the tenant predicate/u),
      expect.stringMatching(/Policy `Invoice_tenant_isolation` on `Invoice` does not match the tenant predicate/u),
    ]);
  });

  test('a restrictive policy is never open, and never the covering read policy', () => {
    const narrowing = `${POLICY('Invoice')}
CREATE POLICY "Invoice_live" ON "Invoice" AS RESTRICTIVE USING (deleted_at IS NULL);`;
    expect(run([model('Invoice')], { '1': narrowing })).toEqual([]);

    const restrictiveOnly = `ALTER TABLE "Invoice" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Invoice" FORCE ROW LEVEL SECURITY;
CREATE POLICY "Invoice_tenant_isolation" ON "Invoice" AS RESTRICTIVE FOR ALL
    USING ("tenantId" = "app_current_tenant_id"());`;
    expect(run([model('Invoice')], { '1': restrictiveOnly })).toEqual([
      expect.stringMatching(/`Invoice` is not covered.*a policy for reads that matches the tenant predicate/u),
    ]);
  });

  describe('acknowledgedMigrations', () => {
    const IDEMPOTENT = `DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Invoice_tenant_isolation') THEN
    CREATE POLICY "Invoice_tenant_isolation" ON "Invoice" USING ("tenantId" = "app_current_tenant_id"());
  END IF;
END $$;`;
    const ACK = 'Applied in production, its checksum is recorded, so the DO block cannot be rewritten.';
    const path = (name: string): string => `${MIGRATIONS}/${name}/migration.sql`;
    const ack = (name: string, sql: string, reason = ACK) => ({
      acknowledgedMigrations: { [path(name)]: { reason, sha256: migrationContentHash(sql) } },
    });

    test('an applied DO body is a permanent error until its migration is acknowledged', () => {
      expect(run([model('Invoice')], { '1': POLICY('Invoice'), '2': IDEMPOTENT })).toEqual([
        expect.stringMatching(/^Cannot fold the row-level security statements of prisma\/migrations\/2\/migration\.sql: .*acknowledgedMigrations/u),
      ]);
      expect(run([model('Invoice')], { '1': POLICY('Invoice'), '2': IDEMPOTENT }, ack('2', IDEMPOTENT))).toEqual([]);
    });

    test('an acknowledged IF NOT EXISTS guard is silenced, but its policy does not count', () => {
      expect(run([model('Invoice')], { '1': IDEMPOTENT }, ack('1', IDEMPOTENT))).toEqual([
        expect.stringMatching(/`Invoice` is not covered.*lacks ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY, a policy for reads/u),
      ]);
    });

    test('an idempotent DROP POLICY IF EXISTS plus CREATE POLICY in a DO body is reported, and clean once acknowledged', () => {
      const recreate = `DO $$ BEGIN
  DROP POLICY IF EXISTS "Invoice_tenant_isolation" ON "Invoice";
  CREATE POLICY "Invoice_tenant_isolation" ON "Invoice" USING ("tenantId" = "app_current_tenant_id"());
END $$;`;
      const without = run([model('Invoice')], { '1': POLICY('Invoice'), '2': recreate });
      expect(without).toEqual([
        expect.stringMatching(/line 1 .*DROP POLICY.*assumed to run.*To clear it: .*acknowledgedMigrations/u),
        expect.stringMatching(/line 3 .*CREATE POLICY.*assumed not to run.*To clear it: /u),
        expect.stringMatching(/`Invoice` is not covered.*a policy for reads/u),
      ]);
      expect(run([model('Invoice')], { '1': POLICY('Invoice'), '2': recreate }, ack('2', recreate))).toEqual([]);
    });

    test.each([
      ['DISABLE', 'ALTER TABLE "Invoice" DISABLE ROW LEVEL SECURITY', /lacks ENABLE ROW LEVEL SECURITY/u, 1],
      ['NO FORCE', 'ALTER TABLE "Invoice" NO FORCE ROW LEVEL SECURITY', /lacks FORCE ROW LEVEL SECURITY/u, 1],
      ['DROP POLICY', 'DROP POLICY "Invoice_tenant_isolation" ON "Invoice"', /lacks a policy for reads/u, 1],
      ['ALTER POLICY', 'ALTER POLICY "Invoice_tenant_isolation" ON "Invoice" USING (true)', /lacks a policy for reads/u, 2],
      ['open CREATE POLICY', 'CREATE POLICY wide ON "Invoice" FOR SELECT USING (true)', /Policy `wide` on `Invoice` does not match/u, 1],
    ])('a DO body %s is assumed to run; an acknowledgment silences the finding but keeps its effect', (_, statement, consequence, effects) => {
      const weakening = `DO $$ BEGIN IF true THEN ${statement}; END IF; END $$;`;
      const without = run([model('Invoice')], { '1': POLICY('Invoice'), '2': weakening });
      expect(without).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/migrations\/2\/migration\.sql: .*could remove or widen coverage, so it is assumed to run/u),
          expect.stringMatching(consequence),
        ]),
      );
      expect(without.length).toBe(1 + effects);
      // Acknowledged: folded as written, so the weakening still shows in the coverage it leaves.
      const acknowledged = run([model('Invoice')], { '1': POLICY('Invoice'), '2': weakening }, ack('2', weakening));
      expect(acknowledged).toEqual(expect.arrayContaining([expect.stringMatching(consequence)]));
      expect(acknowledged.length).toBe(effects);
    });

    test('a DO body DROP TABLE of a tracked table is assumed to run, and a later plain CREATE TABLE starts it bare', () => {
      const drop = `DO $$ BEGIN DROP TABLE IF EXISTS public."Invoice"; END $$;`;
      const migrations = { '1': POLICY('Invoice'), '2': drop, '3': `CREATE TABLE "Invoice" ("id" TEXT NOT NULL, "tenantId" TEXT NOT NULL);` };
      expect(run([model('Invoice')], migrations)).toEqual([
        expect.stringMatching(/drops `Invoice` inside a DO body.*To clear it: .*acknowledgedMigrations/u),
        expect.stringMatching(/`Invoice` is not covered/u),
      ]);
      expect(run([model('Invoice')], migrations, ack('2', drop))).toEqual([expect.stringMatching(/`Invoice` is not covered/u)]);
    });

    test('a rename inside a DO body is never acknowledged', () => {
      const rename = `DO $$ BEGIN ALTER TABLE legacy RENAME TO "Invoice"; END $$;`;
      expect(run([model('Invoice')], { '1': POLICY('Invoice'), '2': rename }, ack('2', rename))).toEqual([
        expect.stringMatching(/renames `legacy`, `Invoice` inside a DO body.*To clear it: write the rename as a plain `ALTER TABLE \.\.\. RENAME TO` statement\. A rename inside a DO body cannot be acknowledged/u),
        expect.stringMatching(/`acknowledgedMigrations` lists .*2\/migration\.sql.*Remove the entry/u),
      ]);
    });

    test('an acknowledgment is pinned to the content it reviewed', () => {
      const later = `${IDEMPOTENT}\nDO $$ BEGIN ALTER TABLE "Invoice" ENABLE ROW LEVEL SECURITY; END $$;`;
      const messages = run([model('Invoice')], { '1': POLICY('Invoice'), '2': later }, ack('2', IDEMPOTENT));
      expect(messages).toEqual([
        expect.stringMatching(new RegExp(`pins \`prisma/migrations/2/migration\\.sql\` to sha256 ${migrationContentHash(IDEMPOTENT)}, but its content now hashes to ${migrationContentHash(later)}`, 'u')),
        expect.stringMatching(/line 1 .*CREATE POLICY/u),
        expect.stringMatching(/line 6 .*ENABLE ROW LEVEL SECURITY/u),
      ]);
      // Line endings do not change the hash.
      expect(run([model('Invoice')], { '1': POLICY('Invoice'), '2': IDEMPOTENT.replaceAll('\n', '\r\n') }, ack('2', IDEMPOTENT))).toEqual([]);
    });

    test('a stale or reasonless acknowledgement is reported, and a file that does not lex is only reported as that', () => {
      expect(run([model('Invoice')], { '1': POLICY('Invoice') }, ack('1', POLICY('Invoice')))).toEqual([
        expect.stringMatching(/`acknowledgedMigrations` lists `prisma\/migrations\/1\/migration\.sql`, but .* Remove the entry/u),
      ]);
      expect(run([model('Invoice')], { '1': POLICY('Invoice'), '2': IDEMPOTENT }, ack('2', IDEMPOTENT, 'ok'))).toEqual([
        expect.stringMatching(/`acknowledgedMigrations` gives `prisma\/migrations\/2\/migration\.sql` no real reason/u),
      ]);
      const unlexed = `SELECT 'never closed;`;
      expect(run([model('Invoice')], { '1': POLICY('Invoice'), '2': unlexed }, ack('2', unlexed))).toEqual([
        expect.stringMatching(/string literal opened on line 1 never closes.*entry is ignored: a file that does not lex is never silenced/u),
      ]);
    });
  });

  test('a DROP TABLE or rename inside a DO body is reported only for a tracked table', () => {
    const legacy = `DO $$ BEGIN IF to_regclass('legacy') IS NOT NULL THEN DROP TABLE legacy; END IF; END $$;`;
    expect(run([model('Invoice')], { '1': POLICY('Invoice'), '2': legacy }, { exempt: {} })).toEqual([]);
    const tracked = `DO $$ BEGIN IF true THEN DROP TABLE "Invoice"; END IF; END $$;`;
    // Assumed to run, so the table is left bare as well.
    expect(run([model('Invoice')], { '1': POLICY('Invoice'), '2': tracked })).toEqual([
      expect.stringMatching(/drops `Invoice` inside a DO body/u),
      expect.stringMatching(/`Invoice` is not covered/u),
    ]);
    const renamedIn = `DO $$ BEGIN ALTER TABLE legacy RENAME TO "Invoice"; END $$;`;
    expect(run([model('Invoice')], { '1': POLICY('Invoice'), '2': renamedIn })).toEqual([
      expect.stringMatching(/renames `legacy`, `Invoice` inside a DO body/u),
    ]);
    const noName = `DO $$ BEGIN DROP TABLE IF EXISTS; END $$;`;
    expect(run([model('Invoice')], { '1': POLICY('Invoice'), '2': noName })).toEqual([
      expect.stringMatching(/drops a table inside a DO body/u),
    ]);
    const exemptToo = `DO $$ BEGIN DROP TABLE "Country"; END $$;`;
    expect(
      run([model('Invoice'), model('Country')], { '1': POLICY('Invoice'), '2': exemptToo }, { exempt: { Country: REASON } }),
    ).toEqual([expect.stringMatching(/drops `Country`/u)]);
  });

  test('says when the only tenant read policy is restrictive', () => {
    const restrictiveOnly = `ALTER TABLE "Invoice" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Invoice" FORCE ROW LEVEL SECURITY;
CREATE POLICY "Invoice_tenant_isolation" ON "Invoice" AS RESTRICTIVE FOR ALL
    USING ("tenantId" = "app_current_tenant_id"());`;
    expect(run([model('Invoice')], { '1': restrictiveOnly })).toEqual([
      expect.stringMatching(/matches the tenant predicate \(an AS RESTRICTIVE policy does not count\)\. /u),
    ]);
    expect(run([model('Invoice')], {})[0] ?? '').not.toMatch(/AS RESTRICTIVE/u);
  });

  describe('an acknowledged DO body applies what adds coverage only when it is sure to run', () => {
    const ENF = `ALTER TABLE "Invoice" ENABLE ROW LEVEL SECURITY; ALTER TABLE "Invoice" FORCE ROW LEVEL SECURITY; CREATE POLICY t ON "Invoice" USING ("tenantId" = "app_current_tenant_id"());`;
    const FULL = ENF.replaceAll('; ', ';\n');
    const CREATE = `CREATE TABLE "Invoice" (id text, "tenantId" text);\n`;
    const REASON_ACK = 'Applied in production; its checksum is recorded, so it cannot be edited.';
    const pinned = (migrations: Readonly<Record<string, string>>, ...names: string[]) => ({
      acknowledgedMigrations: Object.fromEntries(
        names.map((name) => [
          `${MIGRATIONS}/${name}/migration.sql`,
          { reason: REASON_ACK, sha256: migrationContentHash(migrations[name] ?? '') },
        ]),
      ),
    });
    const NOT_COVERED = /`Invoice` is not covered.*lacks ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY, a policy for reads/u;

    test.each([
      ['C1 an IF on a setting', `DO $$ BEGIN IF current_setting('app.env', true) = 'prod' THEN ${ENF} END IF; END $$;`],
      ['C2 IF false', `DO $$ BEGIN IF false THEN NULL; ${ENF} END IF; END $$;`],
      ['C3 an EXCEPTION section', `DO $$ BEGIN ${ENF} EXCEPTION WHEN others THEN NULL; END $$;`],
      ['C4 a loop over no rows', `DO $$ DECLARE r record; BEGIN FOR r IN SELECT 1 WHERE false LOOP ${ENF} END LOOP; END $$;`],
      ['C5 a RETURN before it', `DO $$ BEGIN RETURN; ${ENF} END $$;`],
      ['a nested block', `DO $$ BEGIN BEGIN ${ENF} END; END $$;`],
      ['a RAISE EXCEPTION before it', `DO $$ BEGIN RAISE EXCEPTION 'stop'; ${ENF} END $$;`],
      ['a ROLLBACK after it', `DO $$ BEGIN ${ENF} ROLLBACK; END $$;`],
      ['a CASE', `DO $$ BEGIN CASE WHEN false THEN ${ENF} ELSE NULL; END CASE; END $$;`],
    ])('%s: silenced by the acknowledgment, but not applied', (_, body) => {
      const migrations = { '1_a': `${CREATE}${body}` };
      expect(run([model('Invoice')], migrations, pinned(migrations, '1_a'))).toEqual([expect.stringMatching(NOT_COVERED)]);
    });

    test('a top-level statement of the outermost block is applied, with a RAISE NOTICE before it', () => {
      const migrations = { '1_a': `${CREATE}DO $$ BEGIN RAISE NOTICE 'policies'; ${ENF} END $$;` };
      expect(run([model('Invoice')], migrations, pinned(migrations, '1_a'))).toEqual([]);
      // Unacknowledged, the same body adds nothing and is reported.
      expect(run([model('Invoice')], migrations).length).toBe(4);
    });

    test('C6 a DISABLE hidden in EXECUTE is not seen, so the acknowledgment is stale', () => {
      const migrations = {
        '1_a': FULL,
        '2_b': `DO $$ BEGIN EXECUTE format('ALTER TABLE %I DISABLE ROW LEVEL SECURITY', 'Invoice'); PERFORM 1; END $$;`,
      };
      expect(run([model('Invoice')], migrations, pinned(migrations, '2_b'))).toEqual([
        expect.stringMatching(/`acknowledgedMigrations` lists .*2_b\/migration\.sql.*Remove the entry/u),
      ]);
    });

    describe('C7 a CREATE POLICY under an IF NOT EXISTS pg_policies guard adds nothing', () => {
      const SCHEMA = [model('Customer'), model('Invoice')];
      const CUSTOMER = `CREATE TABLE "Customer" (id text, "tenantId" text);
ALTER TABLE "Customer" ENABLE ROW LEVEL SECURITY; ALTER TABLE "Customer" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "Customer" USING ("tenantId" = "app_current_tenant_id"());`;
      const INVOICE = `${CREATE}ALTER TABLE "Invoice" ENABLE ROW LEVEL SECURITY; ALTER TABLE "Invoice" FORCE ROW LEVEL SECURITY;\n`;
      const guarded = (condition: string) =>
        `${INVOICE}DO $$ BEGIN IF ${condition} THEN CREATE POLICY tenant_isolation ON "Invoice" USING ("tenantId" = "app_current_tenant_id"()); END IF; END $$;`;
      test.each([
        ['the plain guard', `NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'tenant_isolation' AND tablename = 'Invoice')`],
        ['the same name already on another table', `NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'tenant_isolation')`],
        ['a subquery testing another table', `NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'tenant_isolation' AND tablename = 'Other')`],
        ['an extra condition outside EXISTS', `NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'tenant_isolation') AND (current_setting('app.env', true) = 'prod')`],
        ['OR true inside the subquery', `NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'tenant_isolation' OR true)`],
        ['a literal holding ) THEN inside the subquery', `NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'tenant_isolation' AND ') THEN' <> '')`],
      ])('%s: silenced by the acknowledgment, reported as lacking a policy', (_, condition) => {
        const migrations = { '1_a': CUSTOMER, '2_b': guarded(condition) };
        expect(run(SCHEMA, migrations, pinned(migrations, '2_b'))).toEqual([
          expect.stringMatching(/`Invoice` is not covered.*lacks a policy for reads/u),
        ]);
      });
    });

    test('C8 an unconditional DROP POLICY IF EXISTS then CREATE POLICY is applied', () => {
      const migrations = {
        '1_a': FULL,
        '2_b': `DO $$ BEGIN DROP POLICY IF EXISTS t ON "Invoice"; CREATE POLICY t ON "Invoice" USING ("tenantId" = "app_current_tenant_id"()); END $$;`,
      };
      expect(run([model('Invoice')], migrations, pinned(migrations, '2_b'))).toEqual([]);
    });

    test('C9 a conditional DISABLE is still assumed to run when acknowledged', () => {
      const migrations = { '1_a': FULL, '2_b': `DO $$ BEGIN IF false THEN NULL; ALTER TABLE "Invoice" DISABLE ROW LEVEL SECURITY; END IF; END $$;` };
      expect(run([model('Invoice')], migrations, pinned(migrations, '2_b'))).toEqual([
        expect.stringMatching(/`Invoice` is not covered.*lacks ENABLE ROW LEVEL SECURITY\. /u),
      ]);
    });
  });

  describe('tables are keyed by bare name, whatever the schema', () => {
    const FULL = `ALTER TABLE "Invoice" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Invoice" FORCE ROW LEVEL SECURITY;
CREATE POLICY t ON "Invoice" USING ("tenantId" = "app_current_tenant_id"());`;

    test('S1 a DISABLE qualified with another schema counts against the bare name', () => {
      expect(run([model('Invoice')], { '1_a': FULL, '2_b': `ALTER TABLE app."Invoice" DISABLE ROW LEVEL SECURITY;` })).toEqual([
        expect.stringMatching(/`Invoice` is not covered.*lacks ENABLE ROW LEVEL SECURITY\. /u),
      ]);
    });

    test('S2 a public-qualified DISABLE counts too', () => {
      expect(run([model('Invoice')], { '1_a': FULL, '2_b': `ALTER TABLE public."Invoice" DISABLE ROW LEVEL SECURITY;` })).toEqual([
        expect.stringMatching(/`Invoice` is not covered.*lacks ENABLE ROW LEVEL SECURITY\. /u),
      ]);
    });

    test('S3 a CREATE TABLE in another schema resets the name (fails closed)', () => {
      expect(run([model('Invoice')], { '1_a': FULL, '2_b': `CREATE TABLE audit."Invoice" (id text);` })).toEqual([
        expect.stringMatching(/`Invoice` is not covered.*lacks ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY, a policy for reads/u),
      ]);
    });

    test('S4 a project that qualifies everything with its own schema is covered', () => {
      expect(run([model('Invoice')], { '1_a': FULL.replaceAll('"Invoice"', 'app."Invoice"') })).toEqual([]);
    });
  });
});

