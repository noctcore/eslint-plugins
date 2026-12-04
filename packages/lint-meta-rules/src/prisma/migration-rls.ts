import { lexSql, lineAt, splitStatements, type LexedSql } from './migration-sql';

/*
 * The row-level security statements of migration SQL, and what they leave on
 * each table once every migration has been applied in order.
 *
 * Read with the lexer of migration-sql.ts: keywords are matched in the text
 * with comments, string literals and the contents of quoted identifiers
 * blanked, so a comment that says "ENABLE ROW LEVEL SECURITY" is not a
 * statement, and names are then read back from the same offsets of the text
 * that keeps them. A statement inside a `DO` body is seen (the body runs with
 * the migration) but its table is not read, so it is reported as unreadable;
 * one inside a function body, or built as a string and run with EXECUTE, is
 * not seen at all.
 */

/** What one statement does to a table's row-level security. */
export type RlsChange =
  | 'ENABLE ROW LEVEL SECURITY'
  | 'DISABLE ROW LEVEL SECURITY'
  | 'FORCE ROW LEVEL SECURITY'
  | 'NO FORCE ROW LEVEL SECURITY'
  | 'CREATE POLICY'
  | 'DROP POLICY'
  | 'ALTER POLICY';

/** The command a policy applies to; `ALL` when it names none. */
export type PolicyCommand = 'ALL' | 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE';

export interface RlsStatement {
  /** Which statement of the file it is, from 0. */
  readonly index: number;
  /** 1-based line the statement starts on. */
  readonly line: number;
  readonly change: RlsChange;
  /** The table, without its schema, or `null` when the name could not be read. */
  readonly table: string | null;
  /** The policy a `CREATE`, `DROP` or `ALTER POLICY` names. */
  readonly policy?: string;
  /** The name an `ALTER POLICY ... RENAME TO` gives it. */
  readonly renamedTo?: string;
  readonly command?: PolicyCommand;
  /** Whether the statement's text (comments removed) matches the tenant predicate. */
  readonly readsTenant?: boolean;
  /** The statement with comments removed and whitespace collapsed, shortened if long. */
  readonly statement: string;
}

const WORD = '[A-Za-z0-9_$\\u{80}-\\u{10FFFF}]';
const START = `(?<!${WORD})`;
const END = `(?!${WORD})`;
/** An identifier as the blanked text holds it: two quotes around blanks, or a bare word. */
const IDENT = `(?:"[^"]*"|[A-Za-z_\\u{80}-\\u{10FFFF}]${WORD}*)`;
const NAME = `${IDENT}(?:\\s*\\.\\s*${IDENT})*`;
const SEP = '(?:\\s+|(?<=")|(?="))';

const ALTER_TABLE = new RegExp(
  `^\\s*ALTER${SEP}TABLE${SEP}(?:IF\\s+EXISTS${SEP})?(?:ONLY${SEP})?(${NAME})(?:\\s*\\*)?`,
  'diu',
);
const CREATE_POLICY = new RegExp(`^\\s*CREATE${SEP}POLICY${SEP}(${IDENT})${SEP}ON${SEP}(${NAME})`, 'diu');
const DROP_POLICY = new RegExp(
  `^\\s*DROP${SEP}POLICY${SEP}(?:IF\\s+EXISTS${SEP})?(${IDENT})${SEP}ON${SEP}(${NAME})`,
  'diu',
);
const ALTER_POLICY = new RegExp(`^\\s*ALTER${SEP}POLICY${SEP}(${IDENT})${SEP}ON${SEP}(${NAME})`, 'diu');
const RENAME_TO = new RegExp(`${START}RENAME${SEP}TO${SEP}(${IDENT})`, 'diu');
const POLICY_COMMAND = new RegExp(`${START}FOR\\s+(ALL|SELECT|INSERT|UPDATE|DELETE)${END}`, 'iu');
const DROP_TABLE = new RegExp(`^\\s*DROP${SEP}TABLE${SEP}(?:IF\\s+EXISTS${SEP})?`, 'iu');
/** Any statement that touches row-level security at all, for the ones the patterns above cannot read. */
const ANY_RLS = new RegExp(`${START}(?:ROW\\s+LEVEL\\s+SECURITY|(?:CREATE|DROP|ALTER)\\s+POLICY)${END}`, 'iu');

const TABLE_ACTIONS: readonly (readonly [RlsChange, RegExp])[] = [
  // `NO FORCE` first: its text ends in the plain `FORCE` action.
  ['NO FORCE ROW LEVEL SECURITY', /^NO\s+FORCE\s+ROW\s+LEVEL\s+SECURITY$/iu],
  ['FORCE ROW LEVEL SECURITY', /^FORCE\s+ROW\s+LEVEL\s+SECURITY$/iu],
  ['ENABLE ROW LEVEL SECURITY', /^ENABLE\s+ROW\s+LEVEL\s+SECURITY$/iu],
  ['DISABLE ROW LEVEL SECURITY', /^DISABLE\s+ROW\s+LEVEL\s+SECURITY$/iu],
];

/** The same changes found anywhere in a statement, most specific first. */
const FALLBACK_CHANGES: readonly (readonly [RlsChange, RegExp])[] = [
  ['NO FORCE ROW LEVEL SECURITY', new RegExp(`${START}NO\\s+FORCE\\s+ROW\\s+LEVEL\\s+SECURITY${END}`, 'iu')],
  ['FORCE ROW LEVEL SECURITY', new RegExp(`${START}FORCE\\s+ROW\\s+LEVEL\\s+SECURITY${END}`, 'iu')],
  ['DISABLE ROW LEVEL SECURITY', new RegExp(`${START}DISABLE\\s+ROW\\s+LEVEL\\s+SECURITY${END}`, 'iu')],
  ['ENABLE ROW LEVEL SECURITY', new RegExp(`${START}ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY${END}`, 'iu')],
  ['CREATE POLICY', new RegExp(`${START}CREATE\\s+POLICY${END}`, 'iu')],
  ['DROP POLICY', new RegExp(`${START}DROP\\s+POLICY${END}`, 'iu')],
  ['ALTER POLICY', new RegExp(`${START}ALTER\\s+POLICY${END}`, 'iu')],
];

const MAX_QUOTED = 160;

/**
 * The last part of a possibly schema-qualified name, as Postgres resolves it:
 * a quoted name keeps its case (doubled quotes undone), an unquoted one folds
 * to lower case.
 */
export function bareName(written: string): string {
  const parts = written.match(/"(?:[^"]|"")*"|[^.\s"]+/gu) ?? [];
  const last = parts.at(-1) ?? '';
  return last.startsWith('"') ? last.slice(1, -1).replace(/""/gu, '"') : last.toLowerCase();
}

/** Split an action list on the commas outside parentheses. */
function topLevelParts(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let index = 0; index <= text.length; index += 1) {
    const char = text[index];
    if (char === '(') depth += 1;
    else if (char === ')') depth = Math.max(0, depth - 1);
    if (index === text.length || (char === ',' && depth === 0)) {
      parts.push(text.slice(from, index));
      from = index + 1;
    }
  }
  return parts;
}

/** Every statement of lexed SQL that changes a table's row-level security, in file order. */
export function findRlsStatements(lexed: LexedSql, tenantPredicate: RegExp): RlsStatement[] {
  const found: RlsStatement[] = [];
  for (const [index, { code, display, start, terminated }] of splitStatements(lexed).entries()) {
    if (!ANY_RLS.test(code)) continue;
    const leading = code.length - code.trimStart().length;
    const line = lineAt(lexed.code, start + leading);
    const collapsed = `${display.replace(/\s+/gu, ' ').trim()}${terminated ? ';' : ''}`;
    const statement = collapsed.length > MAX_QUOTED ? `${collapsed.slice(0, MAX_QUOTED - 3)}...` : collapsed;
    const nameAt = (span: [number, number] | undefined): string | null =>
      span === undefined ? null : bareName(display.slice(span[0], span[1]));
    const before = found.length;

    const alterTable = ALTER_TABLE.exec(code);
    if (alterTable !== null) {
      const table = nameAt(alterTable.indices?.[1]);
      for (const part of topLevelParts(code.slice(alterTable[0].length))) {
        const action = TABLE_ACTIONS.find(([, pattern]) => pattern.test(part.trim()));
        if (action !== undefined) found.push({ index, line, change: action[0], table, statement });
      }
    }

    const policy =
      (
        [
          ['CREATE POLICY', CREATE_POLICY],
          ['DROP POLICY', DROP_POLICY],
          ['ALTER POLICY', ALTER_POLICY],
        ] as const
      )
        .map(([change, pattern]) => ({ change, match: pattern.exec(code) }))
        .find((candidate) => candidate.match !== null) ?? null;
    if (policy?.match != null) {
      const renamed = policy.change === 'ALTER POLICY' ? RENAME_TO.exec(code) : null;
      const renamedTo = nameAt(renamed?.indices?.[1]);
      const command = POLICY_COMMAND.exec(code)?.[1]?.toUpperCase() as PolicyCommand | undefined;
      found.push({
        index,
        line,
        change: policy.change,
        table: nameAt(policy.match.indices?.[2]),
        policy: nameAt(policy.match.indices?.[1]) ?? '',
        ...(renamedTo === null ? {} : { renamedTo }),
        command: command ?? 'ALL',
        readsTenant: tenantPredicate.test(display),
        statement,
      });
    }

    // Row-level security is named, but in no form read above (inside a `DO`
    // body, say): reported by the words it uses and with no table, so the
    // statement errs toward mattering.
    if (found.length === before) {
      const change = FALLBACK_CHANGES.find(([, pattern]) => pattern.test(code))?.[0];
      found.push({ index, line, change: change ?? 'ENABLE ROW LEVEL SECURITY', table: null, statement });
    }
  }
  return found;
}

/** One policy as the migrations leave it. */
export interface FoldedPolicy {
  readonly command: PolicyCommand;
  readonly readsTenant: boolean;
}

/** A table's row-level security once every migration is applied. */
export interface TableRls {
  readonly enabled: boolean;
  readonly forced: boolean;
  readonly policies: ReadonlyMap<string, FoldedPolicy>;
}

export interface RlsMigration {
  /** The migration's name, which orders the replay (its folder or file path). */
  readonly name: string;
  readonly sql: string;
}

export interface FoldedRls {
  /** Keyed by table name. A table no statement names is absent. */
  readonly tables: ReadonlyMap<string, TableRls>;
  /** What could not be folded: an unterminated file, or a statement whose table could not be read. */
  readonly unreadable: readonly { readonly migration: string; readonly why: string }[];
}

interface MutableTable {
  enabled: boolean;
  forced: boolean;
  policies: Map<string, FoldedPolicy>;
}

function applyRls(state: MutableTable, statement: RlsStatement): void {
  const policy = statement.policy ?? '';
  switch (statement.change) {
    case 'ENABLE ROW LEVEL SECURITY':
      state.enabled = true;
      return;
    case 'DISABLE ROW LEVEL SECURITY':
      state.enabled = false;
      return;
    case 'FORCE ROW LEVEL SECURITY':
      state.forced = true;
      return;
    case 'NO FORCE ROW LEVEL SECURITY':
      state.forced = false;
      return;
    case 'CREATE POLICY':
      state.policies.set(policy, {
        command: statement.command ?? 'ALL',
        readsTenant: statement.readsTenant === true,
      });
      return;
    case 'DROP POLICY':
      state.policies.delete(policy);
      return;
    case 'ALTER POLICY': {
      const existing = state.policies.get(policy);
      if (existing === undefined) return;
      state.policies.delete(policy);
      // A rename keeps the expressions; any other ALTER POLICY rewrites one,
      // and is judged by what it now says.
      state.policies.set(
        statement.renamedTo ?? policy,
        statement.renamedTo === undefined
          ? { command: existing.command, readsTenant: statement.readsTenant === true }
          : existing,
      );
    }
  }
}

/**
 * Replay the row-level security statements of every migration, in name order,
 * and answer the state each table ends in. A dropped table loses its state; a
 * renamed one carries it.
 */
export function foldRls(migrations: readonly RlsMigration[], tenantPredicate: RegExp): FoldedRls {
  const tables = new Map<string, MutableTable>();
  const unreadable: { migration: string; why: string }[] = [];
  const tableOf = (name: string): MutableTable => {
    let table = tables.get(name);
    if (table === undefined) {
      table = { enabled: false, forced: false, policies: new Map() };
      tables.set(name, table);
    }
    return table;
  };

  const ordered = [...migrations].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const { name, sql } of ordered) {
    const lexed = lexSql(sql);
    if (lexed.unterminated !== null) {
      unreadable.push({
        migration: name,
        why: `a ${lexed.unterminated.what} opened on line ${String(lexed.unterminated.line)} never closes`,
      });
      continue;
    }
    const rls = findRlsStatements(lexed, tenantPredicate);
    for (const statement of rls) {
      if (statement.table === null) {
        unreadable.push({
          migration: name,
          why: `line ${String(statement.line)} \`${statement.statement}\` touches row-level security in a form that cannot be read`,
        });
      }
    }
    // In file order: what a statement does to the table itself, then to its policies.
    for (const [index, { code, display }] of splitStatements(lexed).entries()) {
      if (DROP_TABLE.test(code)) {
        const names = display.replace(DROP_TABLE, (matched) => ' '.repeat(matched.length));
        for (const part of topLevelParts(names)) {
          tables.delete(bareName(part.replace(/\s+(?:CASCADE|RESTRICT)\s*$/iu, '').trim()));
        }
      }
      // `ALTER TABLE a RENAME TO b`, not `RENAME COLUMN x TO y` or `RENAME CONSTRAINT`.
      const from = ALTER_TABLE.exec(code)?.indices?.[1];
      const to = from === undefined ? undefined : RENAME_TO.exec(code)?.indices?.[1];
      if (from !== undefined && to !== undefined) {
        const oldName = bareName(display.slice(from[0], from[1]));
        const state = tables.get(oldName);
        if (state !== undefined) {
          tables.delete(oldName);
          tables.set(bareName(display.slice(to[0], to[1])), state);
        }
      }
      for (const statement of rls) {
        if (statement.index !== index || statement.table === null) continue;
        applyRls(tableOf(statement.table), statement);
      }
    }
  }
  return { tables, unreadable };
}
