import { lexSql, lineAt, overlapsDoBody, splitStatements, type LexedSql } from './migration-sql';

/*
 * The row-level security statements of migration SQL, and what they leave on
 * each table once every migration has been applied in order.
 *
 * Read with the lexer of migration-sql.ts: keywords are matched in the text
 * with comments, string literals and the contents of quoted identifiers
 * blanked, so a comment that says "ENABLE ROW LEVEL SECURITY" is not a
 * statement, and names are then read back from the same offsets of the text
 * that keeps them. A statement inside a `DO` body (dollar-quoted or a plain
 * string) is seen, as the body runs with the migration, but whether it runs
 * depends on the block's control flow, so it is folded pessimistically: one
 * that would ADD coverage (ENABLE, FORCE, a binding or restrictive CREATE
 * POLICY) is assumed not to run, and one that would REMOVE or widen it
 * (DISABLE, NO FORCE, DROP POLICY, an ALTER POLICY that leaves it unbound, an
 * open CREATE POLICY, a DROP TABLE or rename) is assumed to run. Every such
 * statement is reported as unreadable, marked `acknowledgeable` unless it is a
 * rename or its table is not read; a trusted (acknowledged) migration's DO
 * bodies are folded as written instead, renames still pessimistically. One inside a function body, or built as a string and
 * run with EXECUTE, is not seen at all.
 *
 * A policy binds rows to the tenant when each expression it has (`USING`,
 * `WITH CHECK`) matches the tenant predicate in code, not inside a string
 * literal, on every branch of a top-level `OR`. That is what is proven: that
 * the predicate is called on every path through the expression's top level,
 * not what it is compared with.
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
  /** Whether the statement sits inside a `DO` body, where it may or may not run. */
  readonly inDoBody?: boolean;
  /** Whether a `CREATE POLICY` is `AS RESTRICTIVE` (ANDed with the others, so it can only narrow access). */
  readonly restrictive?: boolean;
  /** Whether the `USING` expression binds to the tenant; `null` when the statement has none. */
  readonly usingBound?: boolean | null;
  /** Whether the `WITH CHECK` expression binds to the tenant; `null` when the statement has none. */
  readonly checkBound?: boolean | null;
  /** Whether the statement has an expression, and every expression it has binds to the tenant. */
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
const RESTRICTIVE = new RegExp(`${START}AS${SEP}RESTRICTIVE${END}`, 'iu');
const POLICY_COMMAND = new RegExp(`${START}FOR\\s+(ALL|SELECT|INSERT|UPDATE|DELETE)${END}`, 'iu');
const DROP_TABLE = new RegExp(`^\\s*DROP${SEP}TABLE${SEP}(?:IF\\s+EXISTS${SEP})?`, 'iu');
/** The same, anywhere in a statement: inside a DO body one may follow `BEGIN` or `THEN`. */
const DROP_TABLE_ANYWHERE = new RegExp(`${START}DROP\\s+TABLE${END}`, 'iu');
const ALTER_TABLE_ANYWHERE = new RegExp(`${START}ALTER\\s+TABLE${END}`, 'iu');
/** The names a DROP TABLE anywhere in a statement drops, for reading one inside a DO body. */
const DROP_TABLE_NAMES = new RegExp(
  `${START}DROP${SEP}TABLE${SEP}(?:IF\\s+EXISTS${SEP})?(?!IF\\s+EXISTS${END})(${NAME}(?:\\s*,\\s*${NAME})*)`,
  'diu',
);
/** Where an RLS command starts inside a DO body statement (after `BEGIN`, `THEN`, ...). */
const COMMAND_START = new RegExp(
  `${START}(?:ALTER${SEP}TABLE|CREATE${SEP}POLICY|DROP${SEP}POLICY|ALTER${SEP}POLICY)${END}`,
  'iu',
);
/** A plain `CREATE TABLE` (not `IF NOT EXISTS`), which starts a table with no row-level security. */
const CREATE_TABLE = new RegExp(
  `^\\s*CREATE${SEP}(?:(?:GLOBAL|LOCAL)\\s+)?(?:(?:TEMP|TEMPORARY|UNLOGGED)\\s+)?TABLE${SEP}(?!IF\\s+NOT\\s+EXISTS${END})(${NAME})`,
  'diu',
);
/** The table an ALTER TABLE anywhere in a statement names, for reading a rename inside a DO body. */
const ALTER_TABLE_NAME = new RegExp(`${START}ALTER${SEP}TABLE${SEP}(?:IF\\s+EXISTS${SEP})?(?:ONLY${SEP})?(${NAME})`, 'diu');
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

const USING_CLAUSE = new RegExp(`${START}USING\\s*\\(`, 'iu');
const CHECK_CLAUSE = new RegExp(`${START}WITH\\s+CHECK\\s*\\(`, 'iu');
const TOP_LEVEL_OR = new RegExp(`${START}OR${END}`, 'giu');

/** The offset of the parenthesis closing the one at `open`, in code, or -1. */
function closingParen(code: string, open: number): number {
  let depth = 0;
  for (let index = open; index < code.length; index += 1) {
    if (code[index] === '(') depth += 1;
    else if (code[index] === ')') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/** `[from, to)` with the parentheses that wrap all of it removed, however many. */
function unwrap(code: string, from: number, to: number): [number, number] {
  for (;;) {
    while (from < to && /\s/u.test(code[from] ?? '')) from += 1;
    while (to > from && /\s/u.test(code[to - 1] ?? '')) to -= 1;
    if (code[from] !== '(' || closingParen(code, from) !== to - 1) return [from, to];
    from += 1;
    to -= 1;
  }
}

/** The branches of a top-level `OR` in `[from, to)` of code, as spans. */
function orBranches(code: string, from: number, to: number): [number, number][] {
  const branches: [number, number][] = [];
  let depth = 0;
  let start = from;
  for (let index = from; index < to; index += 1) {
    const char = code[index];
    if (char === '(') depth += 1;
    else if (char === ')') depth -= 1;
    else if (depth === 0 && (char === 'O' || char === 'o')) {
      TOP_LEVEL_OR.lastIndex = index;
      const match = TOP_LEVEL_OR.exec(code);
      if (match?.index === index) {
        branches.push([start, index]);
        start = index + 2;
        index += 1;
      }
    }
  }
  branches.push([start, to]);
  return branches;
}

/**
 * Whether the expression clause `keyword (...)` of a statement binds rows to
 * the tenant: `null` when the statement has no such clause, `false` when it
 * cannot be read or a top-level `OR` branch lacks the predicate.
 */
function clauseBound(code: string, display: string, clause: RegExp, predicate: RegExp): boolean | null {
  const found = clause.exec(code);
  if (found === null) return null;
  const open = found.index + found[0].length - 1;
  const close = closingParen(code, open);
  if (close === -1) return false;
  const [from, to] = unwrap(code, open + 1, close);
  const global = new RegExp(predicate.source, predicate.flags.replace(/[gy]/gu, '') + 'g');
  const carries = ([start, end]: [number, number]): boolean => {
    const text = display.slice(start, end);
    for (const match of text.matchAll(global)) {
      const at = start + match.index;
      // A match that starts inside a string literal is text, not a call.
      if (code[at] === display[at]) return true;
    }
    return false;
  };
  const branches = orBranches(code, from, to);
  return branches.every((branch) => carries(unwrap(code, branch[0], branch[1])));
}

/** A policy's verdict from its two clauses: it has one, and every one it has binds. */
export function bindsTenant(usingBound: boolean | null, checkBound: boolean | null): boolean {
  return (usingBound !== null || checkBound !== null) && usingBound !== false && checkBound !== false;
}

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

/** The schema a table name without one resolves to, as Prisma and a default search path put it. */
export const DEFAULT_SCHEMA = 'public';

/** One part of a name as Postgres resolves it: quoted keeps its case, unquoted folds to lower case. */
function namePart(part: string): string {
  return part.startsWith('"') ? part.slice(1, -1).replace(/""/gu, '"') : part.toLowerCase();
}

/**
 * The key a table's state is kept under: its bare name in the default schema
 * (written `"Invoice"` or `public."Invoice"`), `schema.name` in any other, so
 * `other."Invoice"` and `public."Invoice"` are different tables. `inSchema`
 * gives the schema a name without one resolves to (the old name's schema, for
 * `RENAME TO`).
 */
export function tableKey(written: string, inSchema: string = DEFAULT_SCHEMA): string {
  const parts = written.match(/"(?:[^"]|"")*"|[^.\s"]+/gu) ?? [];
  const name = namePart(parts.at(-1) ?? '');
  const schema = parts.length >= 2 ? namePart(parts.at(-2) ?? '') : inSchema;
  return schema === DEFAULT_SCHEMA ? name : `${schema}.${name}`;
}

/** The schema of a table key. */
function schemaOf(key: string): string {
  const dot = key.lastIndexOf('.');
  return dot === -1 ? DEFAULT_SCHEMA : key.slice(0, dot);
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
  for (const [index, { code: fullCode, display: fullDisplay, start, terminated }] of splitStatements(lexed).entries()) {
    if (!ANY_RLS.test(fullCode)) continue;
    const leading = fullCode.length - fullCode.trimStart().length;
    const line = lineAt(lexed.code, start + leading);
    const collapsed = `${fullDisplay.replace(/\s+/gu, ' ').trim()}${terminated ? ';' : ''}`;
    const statement = collapsed.length > MAX_QUOTED ? `${collapsed.slice(0, MAX_QUOTED - 3)}...` : collapsed;
    const before = found.length;

    // Inside a DO body the statement may or may not run. It is read from where
    // its command starts (after `BEGIN`, `THEN`), and marked, so the fold can
    // assume the worst of it.
    const inDo = overlapsDoBody(lexed, start, start + fullCode.length);
    const from = inDo ? (COMMAND_START.exec(fullCode)?.index ?? -1) : 0;
    const code = from < 0 ? '' : fullCode.slice(from);
    const display = from < 0 ? '' : fullDisplay.slice(from);
    const nameAt = (span: [number, number] | undefined): string | null =>
      span === undefined ? null : bareName(display.slice(span[0], span[1]));
    const tableAt = (span: [number, number] | undefined): string | null =>
      span === undefined ? null : tableKey(display.slice(span[0], span[1]));
    const marks = inDo ? { inDoBody: true } : {};

    const alterTable = ALTER_TABLE.exec(code);
    if (alterTable !== null) {
      const table = tableAt(alterTable.indices?.[1]);
      for (const part of topLevelParts(code.slice(alterTable[0].length))) {
        const action = TABLE_ACTIONS.find(([, pattern]) => pattern.test(part.trim()));
        if (action !== undefined) found.push({ index, line, change: action[0], table, statement, ...marks });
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
      const usingBound = clauseBound(code, display, USING_CLAUSE, tenantPredicate);
      const checkBound = clauseBound(code, display, CHECK_CLAUSE, tenantPredicate);
      found.push({
        index,
        line,
        change: policy.change,
        table: tableAt(policy.match.indices?.[2]),
        policy: nameAt(policy.match.indices?.[1]) ?? '',
        ...(renamedTo === null ? {} : { renamedTo }),
        command: command ?? 'ALL',
        restrictive: policy.change === 'CREATE POLICY' && RESTRICTIVE.test(code),
        usingBound,
        checkBound,
        readsTenant: bindsTenant(usingBound, checkBound),
        statement,
        ...marks,
      });
    }

    // Row-level security is named, but in no form read above (inside a `DO`
    // body, say): reported by the words it uses and with no table, so the
    // statement errs toward mattering.
    if (found.length === before) {
      const change = FALLBACK_CHANGES.find(([, pattern]) => pattern.test(fullCode))?.[0];
      found.push({ index, line, change: change ?? 'ENABLE ROW LEVEL SECURITY', table: null, statement, ...marks });
    }
  }
  return found;
}

/** One policy as the migrations leave it. */
export interface FoldedPolicy {
  readonly command: PolicyCommand;
  /** `AS RESTRICTIVE`: it can only narrow what the permissive policies allow. */
  readonly restrictive: boolean;
  /** Whether every expression the policy has binds rows to the tenant (see the file comment). */
  readonly readsTenant: boolean;
  /** Whether its `USING` expression binds to the tenant; `null` when it has none. */
  readonly usingBound: boolean | null;
  /** Whether its `WITH CHECK` expression binds to the tenant; `null` when it has none. */
  readonly checkBound: boolean | null;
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

/** One thing of a migration the fold could not apply. */
export interface UnreadableRls {
  readonly migration: string;
  readonly why: string;
  /**
   * `unterminated`: the file does not lex, so nothing in it was applied.
   * `statement`: a statement touching row-level security whose table is not read
   * (one inside a DO body, or in a form the patterns do not know).
   * `do-table`: a DROP TABLE or table rename inside a DO body.
   */
  readonly kind: 'unterminated' | 'statement' | 'do-table';
  /** For `do-table`: the tables it names, when they could be read. */
  readonly tables?: readonly string[];
  /** For `do-table`: a rename (never acknowledgeable: it moves coverage to a name the fold cannot follow). */
  readonly rename?: boolean;
  /**
   * Whether an acknowledgment may silence it: a DO body statement whose table
   * is read, or a DROP TABLE there whose tables are read. A rename, a statement
   * whose table is not read, and a file that does not lex never are.
   */
  readonly acknowledgeable: boolean;
}

/** Whether a statement could only add coverage, never remove or widen it. */
function onlyStrengthens(statement: RlsStatement): boolean {
  switch (statement.change) {
    case 'ENABLE ROW LEVEL SECURITY':
    case 'FORCE ROW LEVEL SECURITY':
      return true;
    case 'CREATE POLICY':
      return statement.restrictive === true || statement.readsTenant === true;
    default:
      return false;
  }
}

export interface FoldedRls {
  /**
   * Keyed by table: the bare name for a table in the default schema (`public`),
   * `schema.name` for one in any other. A table no statement names is absent.
   */
  readonly tables: ReadonlyMap<string, TableRls>;
  /** What could not be folded, in migration order. */
  readonly unreadable: readonly UnreadableRls[];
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
    case 'CREATE POLICY': {
      const usingBound = statement.usingBound ?? null;
      const checkBound = statement.checkBound ?? null;
      state.policies.set(policy, {
        command: statement.command ?? 'ALL',
        restrictive: statement.restrictive === true,
        readsTenant: bindsTenant(usingBound, checkBound),
        usingBound,
        checkBound,
      });
      return;
    }
    case 'DROP POLICY':
      state.policies.delete(policy);
      return;
    case 'ALTER POLICY': {
      const existing = state.policies.get(policy);
      if (existing === undefined) return;
      state.policies.delete(policy);
      // A rename keeps the expressions; any other ALTER POLICY rewrites the
      // ones it names and keeps the others, and is judged by what it leaves.
      if (statement.renamedTo !== undefined) {
        state.policies.set(statement.renamedTo, existing);
        return;
      }
      const usingBound = statement.usingBound ?? existing.usingBound;
      const checkBound = statement.checkBound ?? existing.checkBound;
      state.policies.set(policy, {
        command: existing.command,
        restrictive: existing.restrictive,
        readsTenant: bindsTenant(usingBound, checkBound),
        usingBound,
        checkBound,
      });
    }
  }
}

/**
 * Replay the row-level security statements of every migration, in name order,
 * and answer the state each table ends in. A dropped table loses its state; a
 * renamed one carries it.
 */
export interface FoldRlsOptions {
  /**
   * Migrations whose DO bodies were reviewed (acknowledged and pinned): their
   * statements are applied as written, every one assumed to run, except a
   * rename, which is still assumed to leave the old name bare.
   */
  readonly trusted?: ReadonlySet<string>;
}

export function foldRls(
  migrations: readonly RlsMigration[],
  tenantPredicate: RegExp,
  options: FoldRlsOptions = {},
): FoldedRls {
  const trusted = options.trusted ?? new Set<string>();
  const tables = new Map<string, MutableTable>();
  const unreadable: UnreadableRls[] = [];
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
        kind: 'unterminated',
        acknowledgeable: false,
        why: `a ${lexed.unterminated.what} opened on line ${String(lexed.unterminated.line)} never closes`,
      });
      continue;
    }
    const rls = findRlsStatements(lexed, tenantPredicate);
    for (const statement of rls) {
      if (statement.table === null) {
        unreadable.push({
          migration: name,
          kind: 'statement',
          acknowledgeable: false,
          why: `line ${String(statement.line)} \`${statement.statement}\` touches row-level security in a form that cannot be read`,
        });
      } else if (statement.inDoBody === true) {
        const strengthens = onlyStrengthens(statement);
        unreadable.push({
          migration: name,
          kind: 'statement',
          acknowledgeable: true,
          why: `line ${String(statement.line)} \`${statement.statement}\` runs inside a DO body, where whether it runs depends on the block (${strengthens ? 'it would add coverage, so it is assumed not to run' : 'it could remove or widen coverage, so it is assumed to run'})`,
        });
      }
    }
    /**
     * The DO body statements of statement `index`: in a trusted migration all
     * applied as written; otherwise only the ones that could weaken coverage,
     * applied as if they ran.
     */
    const isTrusted = trusted.has(name);
    const applyDoBody = (index: number): void => {
      for (const statement of rls) {
        if (statement.index !== index || statement.table === null || statement.inDoBody !== true) continue;
        if (isTrusted) {
          applyRls(tableOf(statement.table), statement);
          continue;
        }
        if (onlyStrengthens(statement)) continue;
        const state = tableOf(statement.table);
        const before = new Map(state.policies);
        applyRls(state, statement);
        // An ALTER POLICY that would bind a policy is not assumed to run.
        const after = state.policies.get(statement.policy ?? '');
        if (statement.change === 'ALTER POLICY' && statement.renamedTo === undefined && after?.readsTenant === true) {
          state.policies = before;
        }
      }
    };
    // In file order: what a statement does to the table itself, then to its policies.
    for (const [index, { code, display, start }] of splitStatements(lexed).entries()) {
      if (overlapsDoBody(lexed, start, start + code.length)) {
        const drops = DROP_TABLE_ANYWHERE.test(code);
        const renames = !drops && ALTER_TABLE_ANYWHERE.test(code) && RENAME_TO.test(code);
        if (drops || renames) {
          const read = (span: [number, number] | undefined, inSchema?: string): string[] | undefined =>
            span === undefined
              ? undefined
              : topLevelParts(display.slice(span[0], span[1])).map((part) =>
                  tableKey(part.replace(/\s+(?:CASCADE|RESTRICT)\s*$/iu, '').trim(), inSchema),
                );
          const named = drops
            ? read(DROP_TABLE_NAMES.exec(code)?.indices?.[1])
            : (() => {
                const from = read(ALTER_TABLE_NAME.exec(code)?.indices?.[1]);
                const old = from?.[0];
                const to = old === undefined ? undefined : read(RENAME_TO.exec(code)?.indices?.[1], schemaOf(old));
                return from === undefined || to === undefined ? undefined : [...from, ...to];
              })();
          const line = lineAt(lexed.code, start + code.length - code.trimStart().length);
          // Assume the worst: the dropped table, or the renamed one's old name,
          // loses its state; the new name gains none.
          if (named !== undefined) {
            for (const table of drops ? named : named.slice(0, -1)) tables.delete(table);
          }
          unreadable.push({
            migration: name,
            kind: 'do-table',
            acknowledgeable: drops && named !== undefined,
            ...(renames ? { rename: true } : {}),
            ...(named === undefined ? {} : { tables: named }),
            why: `line ${String(line)} ${drops ? 'drops' : 'renames'} ${named === undefined ? 'a table' : named.map((table) => `\`${table}\``).join(', ')} inside a DO body, where whether it runs depends on the block`,
          });
        }
        applyDoBody(index);
        continue;
      }
      // A plain CREATE TABLE starts the table with no row-level security.
      const created = CREATE_TABLE.exec(code)?.indices?.[1];
      if (created !== undefined) tables.delete(tableKey(display.slice(created[0], created[1])));
      if (DROP_TABLE.test(code)) {
        const names = display.replace(DROP_TABLE, (matched) => ' '.repeat(matched.length));
        for (const part of topLevelParts(names)) {
          tables.delete(tableKey(part.replace(/\s+(?:CASCADE|RESTRICT)\s*$/iu, '').trim()));
        }
      }
      // `ALTER TABLE a RENAME TO b`, not `RENAME COLUMN x TO y` or `RENAME CONSTRAINT`.
      const from = ALTER_TABLE.exec(code)?.indices?.[1];
      const to = from === undefined ? undefined : RENAME_TO.exec(code)?.indices?.[1];
      if (from !== undefined && to !== undefined) {
        const oldName = tableKey(display.slice(from[0], from[1]));
        const state = tables.get(oldName);
        if (state !== undefined) {
          tables.delete(oldName);
          tables.set(tableKey(display.slice(to[0], to[1]), schemaOf(oldName)), state);
        }
      }
      for (const statement of rls) {
        if (statement.index !== index || statement.table === null || statement.inDoBody === true) continue;
        applyRls(tableOf(statement.table), statement);
      }
    }
  }
  return { tables, unreadable };
}
