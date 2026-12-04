import { describe, expect, test } from 'bun:test';

import { lexSql, splitStatements } from '../../src/prisma/migration-sql';

/** Whether `word` survives in the executed part of `sql`. */
function executes(sql: string, word: RegExp): boolean {
  return word.test(lexSql(sql).code);
}

describe('lexSql', () => {
  test('keeps every offset, so line numbers survive', () => {
    const sql = '-- a\nSELECT \'x\';\n/* b\n c */ SELECT "y";\n';
    const lexed = lexSql(sql);

    expect(lexed.code.length).toBe(sql.length);
    expect(lexed.display.length).toBe(sql.length);
    expect([...lexed.code].map((char, index) => (char === '\n') === (sql[index] === '\n'))).toEqual(
      [...sql].map(() => true),
    );
  });

  test('keeps the same length as the input in UTF-16 units, emoji included', () => {
    const sql = '-- 🚨🚨 careful\nCOMMENT ON TABLE "A" IS \'🚀 ok 🚀\';\nDROP TABLE "Legacy";\n';
    const lexed = lexSql(sql);

    expect(lexed.code.length).toBe(sql.length);
    expect(lexed.display.length).toBe(sql.length);
    expect(lexed.code.indexOf('DROP TABLE')).toBe(sql.indexOf('DROP TABLE'));
  });

  test('blanks line and block comments in both views', () => {
    const lexed = lexSql('SELECT 1; -- DROP TABLE x\n/* RENAME */ SELECT 2;');

    expect(lexed.code).not.toMatch(/DROP|RENAME/u);
    expect(lexed.display).not.toMatch(/DROP|RENAME/u);
    expect(lexed.lineComments).toEqual([{ line: 1, text: '-- DROP TABLE x' }]);
  });

  test('blanks literal and quoted-identifier contents in code but keeps them for display', () => {
    const lexed = lexSql(`COMMENT ON TABLE "rename me" IS 'DROP TABLE';`);

    expect(lexed.code).not.toMatch(/rename|DROP/iu);
    expect(lexed.display).toMatch(/"rename me" IS 'DROP TABLE'/u);
  });

  test('ends a line comment at a carriage return as well as at a line feed, as Postgres does', () => {
    const sql = '-- note\rDROP TABLE "A";\n-- crlf\r\nSELECT 1; -- last';
    const lexed = lexSql(sql);

    expect(lexed.code).toMatch(/DROP TABLE "\s";/u);
    expect(lexed.display).toMatch(/DROP TABLE "A";/u);
    expect(lexed.code.length).toBe(sql.length);
    expect(lexed.lineComments).toEqual([
      { line: 1, text: '-- note' },
      { line: 2, text: '-- crlf' },
      { line: 3, text: '-- last' },
    ]);
    expect(executes('DO $$ BEGIN -- x\rDROP TABLE "A"; END $$;', /DROP TABLE/u)).toBe(true);
  });

  test('nests block comments the way Postgres does', () => {
    const lexed = lexSql('/* outer /* inner */ still comment DROP TABLE x */ SELECT 1;');

    expect(lexed.code).not.toMatch(/DROP/u);
    expect(lexed.code).toMatch(/SELECT 1;/u);
    expect(lexed.unterminated).toBeNull();
  });

  test("reads doubled quotes and E'' backslash escapes without leaving the literal", () => {
    const lexed = lexSql("SELECT 'it''s DROP TABLE', E'\\' RENAME', \"a\"\"RENAME\"; SELECT 2;");

    expect(lexed.code).not.toMatch(/DROP|RENAME/u);
    expect(lexed.unterminated).toBeNull();
  });

  test('does not take an identifier ending in e for an E-string prefix', () => {
    // `name'\'` is a plain literal holding one backslash, so DROP TABLE is code.
    expect(executes("SELECT name'\\'; DROP TABLE x;", /DROP TABLE/u)).toBe(true);
  });

  test('reports what is left open at the end of the file, with its line', () => {
    expect(lexSql("SELECT 1;\nSELECT 'oops;\n").unterminated).toEqual({
      what: 'string literal',
      line: 2,
    });
    expect(lexSql('SELECT "x;').unterminated).toEqual({ what: 'quoted identifier', line: 1 });
    expect(lexSql('\n\n/* /* */').unterminated).toEqual({ what: 'block comment', line: 3 });
  });

  test('reads a dollar-quoted string that is not a DO body as a literal', () => {
    for (const sql of [
      "COMMENT ON TABLE t IS $$it's$$; ALTER TABLE t DROP COLUMN c;",
      'SELECT $$--$$; ALTER TABLE t DROP COLUMN c;',
      'SELECT $$/*$$; ALTER TABLE t DROP COLUMN c;',
      'SELECT $tag$ " $tag$; ALTER TABLE t DROP COLUMN c;',
    ]) {
      const lexed = lexSql(sql);
      expect(lexed.unterminated).toBeNull();
      expect(lexed.code).toMatch(/DROP COLUMN/u);
    }
    expect(executes('SELECT $tag$DROP TABLE x$tag$;', /DROP/u)).toBe(false);
  });

  test('reads DO bodies as code, with or without LANGUAGE, and literals inside them as literals', () => {
    expect(executes('DO LANGUAGE plpgsql $body$ BEGIN DROP TABLE x; END $body$;', /DROP TABLE/u)).toBe(true);
    expect(executes("do $$ begin -- don't\n alter table a rename to b; end $$;", /rename/u)).toBe(true);
    expect(executes("DO $$ BEGIN RAISE NOTICE 'DROP TABLE x'; END $$;", /DROP/u)).toBe(false);
  });

  test('finds DO however much comment or whitespace sits before its body', () => {
    const longComment = `-- ${'x'.repeat(223)}`;
    expect(executes(`DO\n${longComment}\n$$ BEGIN ALTER TABLE t DROP COLUMN c; END $$;`, /DROP COLUMN/u)).toBe(true);
    expect(
      executes(`DO LANGUAGE plpgsql /* ${'y'.repeat(204)} */ $$ BEGIN DROP TABLE x; END $$;`, /DROP TABLE/u),
    ).toBe(true);
    expect(executes(`DO ${' '.repeat(500)}\n\n$b$ BEGIN DROP TABLE x; END $b$;`, /DROP TABLE/u)).toBe(true);
  });

  test('does not take a comment ending in DO for the DO keyword', () => {
    for (const sql of [
      'SELECT -- what to DO\n$$ DROP TABLE x $$;',
      'SELECT /* what to DO */ $$ DROP TABLE x $$;',
    ]) {
      const lexed = lexSql(sql);
      expect(lexed.unterminated).toBeNull();
      expect(lexed.code).not.toMatch(/DROP/u);
    }
  });

  test('takes a dollar-quote tag of any length', () => {
    const tag = `$${'t'.repeat(200)}$`;
    const lexed = lexSql(`SELECT ${tag} DROP TABLE x ${tag}; DO ${tag} BEGIN RENAME; END ${tag};`);

    expect(lexed.literals.map((literal) => literal.kind)).toEqual(['dollar', 'do-body']);
    expect(lexed.code).not.toMatch(/DROP/u);
    expect(lexed.code).toMatch(/RENAME/u);
  });

  test('takes astral characters in a dollar-quote tag', () => {
    for (const sql of [
      "COMMENT ON TABLE t IS $🚨$it's$🚨$; ALTER TABLE t DROP COLUMN c; -- '",
      'SELECT $🚨$--$🚨$; ALTER TABLE t DROP COLUMN d;',
    ]) {
      const lexed = lexSql(sql);
      expect(lexed.unterminated).toBeNull();
      expect(lexed.code).toMatch(/DROP COLUMN/u);
    }
    expect(executes('DO $🚀$ BEGIN DROP TABLE x; END $🚀$;', /DROP TABLE/u)).toBe(true);
  });

  test('ends a DO body at its delimiter even when a word runs into it, as Postgres does', () => {
    const closedTight = lexSql('DO $$ BEGIN ALTER TABLE t DROP COLUMN c; END$$;');
    expect(closedTight.unterminated).toBeNull();
    expect(closedTight.code).toMatch(/DROP COLUMN/u);
    const thenMore = lexSql('DO $b$ BEGIN NULL; END$b$;\nALTER TABLE t ADD COLUMN x INT;');
    expect(thenMore.unterminated).toBeNull();
    expect(thenMore.code).toMatch(/ADD COLUMN x INT/u);
  });

  test('keeps line comments inside a DO body, on their own lines', () => {
    expect(lexSql('DO $$\nBEGIN\n  -- note\n  NULL;\nEND $$;').lineComments).toEqual([
      { line: 3, text: '-- note' },
    ]);
  });

  test('names its blind spots: SQL in a function body or run through EXECUTE is a literal', () => {
    expect(executes('DO $$ BEGIN EXECUTE $q$DROP TABLE x$q$; END $$;', /DROP/u)).toBe(false);
    expect(executes('CREATE FUNCTION f() RETURNS void AS $$ DROP TABLE x $$ LANGUAGE sql;', /DROP/u)).toBe(false);
  });

  test('does not take a $ inside an identifier or a parameter for a dollar quote', () => {
    for (const sql of ['SELECT a$b$ FROM t; DROP TABLE x;', 'SELECT $1; DROP TABLE x;']) {
      const lexed = lexSql(sql);
      expect(lexed.unterminated).toBeNull();
      expect(lexed.code).toMatch(/DROP TABLE/u);
    }
  });

  test('fails closed on a dollar quote or a DO body that never closes', () => {
    expect(lexSql('SELECT 1;\nSELECT $$abc;').unterminated).toEqual({
      what: 'dollar-quoted string',
      line: 2,
    });
    expect(lexSql('DO $x$ BEGIN DROP TABLE a;').unterminated).toEqual({ what: 'DO body', line: 1 });
  });

  test('lists every quoted thing of the text by kind and by where it starts and ends', () => {
    const sql = `SELECT a$$, 'it''s', E'a\\'b', "Col" FROM t; DO $$ BEGIN RAISE 'x'; END $$; SELECT $t$ y $t$;`;
    const { literals } = lexSql(sql);
    expect(literals.map((literal) => [literal.kind, sql.slice(literal.start, literal.end)])).toEqual([
      ['string', "'it''s'"],
      ['string', "'a\\'b'"],
      ['identifier', '"Col"'],
      ['do-body', "$$ BEGIN RAISE 'x'; END $$"],
      ['dollar', '$t$ y $t$'],
    ]);
    for (const literal of literals) {
      expect(literal.start < literal.bodyStart && literal.bodyEnd < literal.end).toBe(true);
    }
    expect(sql.slice(literals[3]?.bodyStart, literals[3]?.bodyEnd)).toBe(" BEGIN RAISE 'x'; END ");
  });

  test('keeps what it had read when the text ends inside a quote', () => {
    const lexed = lexSql("SELECT 'a'; SELECT 'never closed");
    expect(lexed.unterminated?.what).toBe('string literal');
    expect(lexed.literals.length).toBe(1);
  });
});

describe('splitStatements', () => {
  test('splits on the semicolons the lexer left as code, and keeps a last one with none', () => {
    const statements = splitStatements(lexSql("SELECT ';'; -- ;\nSELECT 2"));
    expect(statements.map((statement) => statement.display.trim())).toEqual(["SELECT ';'", 'SELECT 2']);
    expect(statements.map((statement) => statement.terminated)).toEqual([true, false]);
  });
});
