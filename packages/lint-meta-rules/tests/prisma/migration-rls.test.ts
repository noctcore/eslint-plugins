import { describe, expect, test } from 'bun:test';

import { findRlsStatements, foldRls } from '../../src/prisma/migration-rls';
import { lexSql } from '../../src/prisma/migration-sql';

const READS_TENANT = /"app_current_tenant_id"\s*\(/u;

const POLICY = (table: string): string => `
ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY;
CREATE POLICY "${table}_tenant_isolation" ON "${table}" AS PERMISSIVE FOR ALL
    USING ("tenantId" = "app_current_tenant_id"())
    WITH CHECK ("tenantId" = "app_current_tenant_id"());
`;

const find = (sql: string) => findRlsStatements(lexSql(sql), READS_TENANT);

const stateOf = (migrations: Readonly<Record<string, string>>, table: string) => {
  const folded = foldRls(
    Object.entries(migrations).map(([name, sql]) => ({ name, sql })),
    READS_TENANT,
  );
  const state = folded.tables.get(table);
  return {
    enabled: state?.enabled ?? false,
    forced: state?.forced ?? false,
    policies: Object.fromEntries(state?.policies ?? []),
    unreadable: folded.unreadable,
  };
};

describe('findRlsStatements', () => {
  test('reads each statement with its table, policy, command and line', () => {
    expect(
      find(POLICY('Invoice')).map(({ line, change, table, policy, command, readsTenant }) => ({
        line,
        change,
        table,
        policy,
        command,
        readsTenant,
      })),
    ).toEqual([
      {
        line: 2,
        change: 'ENABLE ROW LEVEL SECURITY',
        table: 'Invoice',
        policy: undefined,
        command: undefined,
        readsTenant: undefined,
      },
      {
        line: 3,
        change: 'FORCE ROW LEVEL SECURITY',
        table: 'Invoice',
        policy: undefined,
        command: undefined,
        readsTenant: undefined,
      },
      {
        line: 4,
        change: 'CREATE POLICY',
        table: 'Invoice',
        policy: 'Invoice_tenant_isolation',
        command: 'ALL',
        readsTenant: true,
      },
    ]);
  });

  test('ignores comments, string literals and a function body that only say the words', () => {
    const sql = `
-- ALTER TABLE "Invoice" ENABLE ROW LEVEL SECURITY;
/* CREATE POLICY "x" ON "Invoice" USING (true); */
COMMENT ON TABLE "Invoice" IS 'DISABLE ROW LEVEL SECURITY was considered';
CREATE FUNCTION "f"() RETURNS void LANGUAGE sql AS $$ SELECT 'DROP POLICY "x" ON "Invoice"' $$;
`;
    expect(find(sql)).toEqual([]);
  });

  test('reads NO FORCE as itself, several actions of one ALTER TABLE, and a schema-qualified name', () => {
    expect(
      find(`ALTER TABLE ONLY public."Invoice" NO FORCE ROW LEVEL SECURITY, DISABLE ROW LEVEL SECURITY;`).map(
        ({ change, table }) => [change, table],
      ),
    ).toEqual([
      ['NO FORCE ROW LEVEL SECURITY', 'Invoice'],
      ['DISABLE ROW LEVEL SECURITY', 'Invoice'],
    ]);
  });

  test('folds an unquoted name to lower case, as Postgres does', () => {
    expect(find('ALTER TABLE Invoice ENABLE ROW LEVEL SECURITY;')[0]?.table).toBe('invoice');
  });

  test('reads the command of a policy and whether it reads the tenant', () => {
    const [open, bound] = find(`
CREATE POLICY "Account_signup_insert" ON "Account" AS PERMISSIVE FOR INSERT WITH CHECK (true);
CREATE POLICY "Account_read" ON "Account" FOR SELECT USING ("id" = "app_current_tenant_id"());`);
    expect([open?.command, open?.readsTenant]).toEqual(['INSERT', false]);
    expect([bound?.command, bound?.readsTenant]).toEqual(['SELECT', true]);
  });

  test('does not read the tenant from a predicate that only names it in a comment', () => {
    const [policy] = find(
      `CREATE POLICY "p" ON "Invoice" USING (true /* "app_current_tenant_id"() */);`,
    );
    expect(policy?.readsTenant).toBe(false);
  });

  test('reads a statement inside a DO body from where its command starts, and marks it', () => {
    expect(
      find(`DO $$ BEGIN ALTER TABLE "Invoice" DISABLE ROW LEVEL SECURITY; END $$;`).map(({ change, table, inDoBody }) => [
        change,
        table,
        inDoBody,
      ]),
    ).toEqual([['DISABLE ROW LEVEL SECURITY', 'Invoice', true]]);
    // No command it knows: by its words, with no table.
    expect(find(`DO $$ BEGIN EXECUTE 'x'; PERFORM 1 /* */; ROW LEVEL SECURITY; END $$;`).map(({ table }) => table)).toEqual([
      null,
    ]);
  });

  test('reports a statement it cannot read with no table, never as nothing', () => {
    const found = find(`ALTER TABLE ROW LEVEL SECURITY;`);
    expect(found.length).toBe(1);
    expect(found[0]?.table).toBeNull();
  });
});

describe('foldRls', () => {
  test('leaves a table enabled, forced and with its policy', () => {
    expect(stateOf({ '1_policies': POLICY('Invoice') }, 'Invoice')).toEqual({
      enabled: true,
      forced: true,
      policies: { Invoice_tenant_isolation: { command: 'ALL', restrictive: false, readsTenant: true, usingBound: true, checkBound: true } },
      unreadable: [],
    });
  });

  test('a table no statement names has no state', () => {
    expect(stateOf({ '1_policies': POLICY('Invoice') }, 'Customer')).toEqual({
      enabled: false,
      forced: false,
      policies: {},
      unreadable: [],
    });
  });

  test('replays in folder order: a later DISABLE, NO FORCE or DROP POLICY wins', () => {
    const later = stateOf(
      {
        '2_undo': `ALTER TABLE "Invoice" DISABLE ROW LEVEL SECURITY;
                   ALTER TABLE "Invoice" NO FORCE ROW LEVEL SECURITY;
                   DROP POLICY IF EXISTS "Invoice_tenant_isolation" ON "Invoice";`,
        '1_policies': POLICY('Invoice'),
      },
      'Invoice',
    );
    expect(later).toEqual({ enabled: false, forced: false, policies: {}, unreadable: [] });
  });

  test('a renamed policy keeps what it says, a rewritten one is judged by its new text', () => {
    const renamed = stateOf(
      {
        '1_policies': POLICY('Invoice'),
        '2_rename': `ALTER POLICY "Invoice_tenant_isolation" ON "Invoice" RENAME TO "Invoice_scope";`,
      },
      'Invoice',
    );
    expect(renamed.policies).toEqual({ Invoice_scope: { command: 'ALL', restrictive: false, readsTenant: true, usingBound: true, checkBound: true } });

    const rewritten = stateOf(
      {
        '1_policies': POLICY('Invoice'),
        '2_open': `ALTER POLICY "Invoice_tenant_isolation" ON "Invoice" USING (true);`,
      },
      'Invoice',
    );
    // The USING is rewritten open; the WITH CHECK it does not name stays bound.
    expect(rewritten.policies).toEqual({
      Invoice_tenant_isolation: { command: 'ALL', restrictive: false, readsTenant: false, usingBound: false, checkBound: true },
    });
  });

  test('a dropped table loses its state and a renamed table carries it', () => {
    expect(
      stateOf({ '1_policies': POLICY('Invoice'), '2_drop': `DROP TABLE IF EXISTS "Invoice" CASCADE;` }, 'Invoice')
        .enabled,
    ).toBe(false);
    const moved = {
      '1_policies': POLICY('Invoice'),
      '2_rename': `-- renamed\nALTER TABLE "Invoice" RENAME TO "Bill";`,
    };
    expect(stateOf(moved, 'Invoice').enabled).toBe(false);
    expect(stateOf(moved, 'Bill').enabled).toBe(true);
    // A column rename is not a table rename.
    const column = {
      '1_policies': POLICY('Invoice'),
      '2_rename': `ALTER TABLE "Invoice" RENAME COLUMN "name" TO "label";`,
    };
    expect(stateOf(column, 'Invoice').enabled).toBe(true);
  });

  test('reports a file it cannot lex and a statement it cannot read, instead of skipping them', () => {
    const open = stateOf({ '1_open': `ALTER TABLE "Invoice" ENABLE ROW LEVEL SECURITY; /* never closed` }, 'Invoice');
    expect(open.unreadable.length).toBe(1);
    expect(open.unreadable[0]?.why ?? '').toMatch(/block comment opened on line 1 never closes/u);

    const odd = stateOf({ '1_odd': `ALTER TABLE ROW LEVEL SECURITY;` }, 'Invoice');
    expect(odd.unreadable.length).toBe(1);
    expect(odd.unreadable[0]?.why ?? '').toMatch(/cannot be read/u);
  });
});

describe('a DO body written as a string', () => {
  const ENABLED = `ALTER TABLE "Inv" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Inv" FORCE ROW LEVEL SECURITY;
CREATE POLICY t ON "Inv" USING (tid = current_setting('a'));`;
  const fold = (later: string) => foldRls([{ name: '1', sql: ENABLED }, { name: '2', sql: later }], /current_setting\s*\(/u);

  test.each([
    ['plain', `DO 'BEGIN ALTER TABLE "Inv" DISABLE ROW LEVEL SECURITY; END';`],
    ['E string', `DO E'BEGIN ALTER TABLE "Inv" DISABLE ROW LEVEL SECURITY; END';`],
    ['after LANGUAGE', `DO LANGUAGE plpgsql 'BEGIN ALTER TABLE "Inv" DISABLE ROW LEVEL SECURITY; END';`],
  ])('reads a DISABLE inside a %s body as unreadable, never as nothing', (_, later) => {
    const folded = fold(later);
    expect(folded.unreadable.map((entry) => [entry.migration, entry.why])).toEqual([
      ['2', expect.stringMatching(/DISABLE ROW LEVEL SECURITY/u)],
    ]);
  });

  test('undoes doubled quotes and E escapes inside the body, so its own strings stay strings', () => {
    const plain = fold(`DO 'BEGIN RAISE NOTICE ''DISABLE ROW LEVEL SECURITY''; END';`);
    expect(plain.unreadable).toEqual([]);
    const escaped = fold(`DO E'BEGIN RAISE NOTICE \\'DISABLE ROW LEVEL SECURITY\\'; END';`);
    expect(escaped.unreadable).toEqual([]);
  });

  test('a body left open inside is reported, and a string after anything but DO stays a string', () => {
    const open = fold(`DO 'BEGIN RAISE NOTICE ''x; END';`);
    expect(open.unreadable.map((entry) => entry.why)).toEqual([expect.stringMatching(/DO body/u)]);
    expect(fold(`COMMENT ON TABLE "Inv" IS 'ALTER TABLE "Inv" DISABLE ROW LEVEL SECURITY';`).unreadable).toEqual([]);
  });
});

describe('which expression binds the tenant', () => {
  const policy = (expressions: string) =>
    find(`CREATE POLICY p ON "Inv" ${expressions};`).map(({ usingBound, checkBound, readsTenant }) => ({
      usingBound,
      checkBound,
      readsTenant,
    }))[0];
  const CALL = '"app_current_tenant_id"()';

  test('an open USING beside a bound WITH CHECK is open', () => {
    expect(policy(`USING (true) WITH CHECK (tid = ${CALL})`)).toEqual({
      usingBound: false,
      checkBound: true,
      readsTenant: false,
    });
  });

  test('a top-level OR binds only when every branch carries the predicate', () => {
    expect(policy(`USING (tid = ${CALL} OR true)`)?.readsTenant).toBe(false);
    expect(policy(`USING ((tid = ${CALL}) OR (owner = ${CALL}))`)?.readsTenant).toBe(true);
    expect(policy(`USING (tid = ${CALL} AND (a OR b))`)?.readsTenant).toBe(true);
    expect(policy(`USING (((tid = ${CALL} OR true)))`)?.readsTenant).toBe(false);
  });

  test('a predicate written inside a string literal is text, not a call', () => {
    const found = findRlsStatements(
      lexSql(`CREATE POLICY p ON "Inv" USING (note <> 'current_setting(');`),
      /current_setting\s*\(/u,
    );
    expect(found[0]?.readsTenant).toBe(false);
  });

  test('a policy with no expression binds nothing', () => {
    expect(policy('FOR SELECT')).toEqual({ usingBound: null, checkBound: null, readsTenant: false });
  });
});

describe('statements inside a DO body are never applied', () => {
  const COVERED = `ALTER TABLE "Invoice" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Invoice" FORCE ROW LEVEL SECURITY;
CREATE POLICY t ON "Invoice" USING ("tenantId" = current_setting('app.t'));`;
  const PREDICATE = /current_setting\s*\(/u;
  const fold = (...sql: string[]) => foldRls(sql.map((text, index) => ({ name: String(index), sql: text })), PREDICATE);

  test.each([
    ['\\n', String.raw`\n`],
    ['\\012', String.raw`\012`],
    ['\\x0a', String.raw`\x0a`],
    ['\\r', String.raw`\r`],
  ])('an escaped line break (%s) ends a comment inside an E string body', (_, lineBreak) => {
    const later = `DO E'BEGIN${lineBreak}  -- turn it off for the backfill${lineBreak}  ALTER TABLE "Invoice" DISABLE ROW LEVEL SECURITY;${lineBreak}END';`;
    const folded = fold(COVERED, later);
    expect(folded.unreadable.map((entry) => entry.why)).toEqual([expect.stringMatching(/^line 1 .*DISABLE ROW LEVEL SECURITY/u)]);
  });

  const CONDITIONAL = (open: string, close: string, quote: (text: string) => string) =>
    `DO ${open}BEGIN IF current_setting(${quote('app.env')}, true) = ${quote('never')} THEN RAISE NOTICE ${quote('x')}; ALTER TABLE "Invoice" ENABLE ROW LEVEL SECURITY; ALTER TABLE "Invoice" FORCE ROW LEVEL SECURITY; CREATE POLICY t ON "Invoice" USING ("tenantId" = current_setting(${quote('app.t')})); END IF; END ${close};`;

  test.each([
    ['$$', CONDITIONAL('$$ ', '$$', (text) => `'${text}'`)],
    ["'...'", CONDITIONAL("'", "'", (text) => `''${text}''`)],
    ["E'...'", CONDITIONAL("E'", "'", (text) => `\\'${text}\\'`)],
  ])('a conditional %s body leaves the table bare and reports every RLS statement in it', (_, sql) => {
    const folded = fold(sql);
    expect(folded.tables.get('Invoice')).toBeUndefined();
    expect(folded.unreadable.map((entry) => entry.why)).toEqual([
      expect.stringMatching(/ENABLE ROW LEVEL SECURITY/u),
      expect.stringMatching(/FORCE ROW LEVEL SECURITY/u),
      expect.stringMatching(/CREATE POLICY/u),
    ]);
  });

  test('a DROP TABLE or rename inside a DO body is reported, and assumed to run', () => {
    const folded = fold(COVERED, `DO $$ BEGIN DROP TABLE "Invoice"; ALTER TABLE "Invoice" RENAME TO "Bill"; END $$;`);
    expect(folded.tables.get('Invoice')).toBeUndefined();
    expect(folded.tables.get('Bill')).toBeUndefined();
    expect(folded.unreadable.map(({ kind, tables, why }) => [kind, tables, why])).toEqual([
      ['do-table', ['Invoice'], expect.stringMatching(/drops `Invoice` inside a DO body/u)],
      ['do-table', ['Invoice', 'Bill'], expect.stringMatching(/renames `Invoice`, `Bill` inside a DO body/u)],
    ]);
    const several = fold(`DO $$ BEGIN IF true THEN DROP TABLE IF EXISTS legacy, "Old" CASCADE; END IF; END $$;`);
    expect(several.unreadable.map((entry) => entry.tables)).toEqual([['legacy', 'Old']]);
    // No name after IF EXISTS: unreadable, never read as a table called `if`.
    const malformed = fold(`DO $$ BEGIN DROP TABLE IF EXISTS; END $$;`);
    expect(malformed.unreadable.map(({ kind, tables }) => [kind, tables])).toEqual([['do-table', undefined]]);
  });
});

describe('restrictive policies', () => {
  test('a CREATE POLICY ... AS RESTRICTIVE is folded as restrictive', () => {
    const folded = foldRls(
      [{ name: '1', sql: `CREATE POLICY live ON "Invoice" AS RESTRICTIVE USING (deleted_at IS NULL);` }],
      READS_TENANT,
    );
    expect(folded.tables.get('Invoice')?.policies.get('live')).toMatchObject({ restrictive: true, readsTenant: false });
  });
});

describe('CREATE TABLE', () => {
  const COVERED = POLICY('Invoice');
  const stateAfter = (later: string) =>
    foldRls(
      [
        { name: '1', sql: COVERED },
        { name: '2', sql: later },
      ],
      READS_TENANT,
    ).tables.get('Invoice');

  test('a plain CREATE TABLE of the same name starts it with no row-level security', () => {
    expect(stateAfter(`CREATE TABLE "Invoice" ("id" TEXT NOT NULL);`)).toBeUndefined();
    expect(stateAfter(`CREATE UNLOGGED TABLE public."Invoice" ("id" TEXT);`)).toBeUndefined();
  });

  test('a CREATE TABLE in another schema is another table, in both directions', () => {
    // other."Invoice" does not reset public."Invoice" ...
    expect(stateAfter(`CREATE TABLE other."Invoice" ("id" TEXT);`)?.enabled).toBe(true);
    // ... and public."Invoice" does not reset other."Invoice".
    const folded = foldRls(
      [
        { name: '1', sql: POLICY('Invoice').replaceAll('ON "Invoice"', 'ON other."Invoice"').replaceAll('TABLE "Invoice"', 'TABLE other."Invoice"') },
        { name: '2', sql: `CREATE TABLE public."Invoice" ("id" TEXT);` },
      ],
      READS_TENANT,
    );
    expect(folded.tables.get('other.Invoice')?.enabled).toBe(true);
    expect(folded.tables.get('other.Invoice')?.policies.size).toBe(1);
    expect(folded.tables.get('Invoice')).toBeUndefined();
    // An explicit public. is the default schema.
    expect(stateAfter(`CREATE TABLE public."Invoice" ("id" TEXT);`)).toBeUndefined();
  });

  test('a rename keeps the table in its schema', () => {
    const folded = foldRls(
      [
        { name: '1', sql: `ALTER TABLE other."Invoice" ENABLE ROW LEVEL SECURITY;` },
        { name: '2', sql: `ALTER TABLE other."Invoice" RENAME TO "Bill";` },
      ],
      READS_TENANT,
    );
    expect([...folded.tables.keys()]).toEqual(['other.Bill']);
  });

  test('CREATE TABLE IF NOT EXISTS, or another table, keeps the state', () => {
    expect(stateAfter(`CREATE TABLE IF NOT EXISTS "Invoice" ("id" TEXT);`)?.enabled).toBe(true);
    expect(stateAfter(`CREATE TABLE "Invoice2" ("id" TEXT);`)?.enabled).toBe(true);
  });
});

