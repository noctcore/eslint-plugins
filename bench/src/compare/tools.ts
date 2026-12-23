/**
 * The compared tools and how each one runs: in a container without network,
 * with the sources read-only and one writable output folder.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, posix } from 'node:path';

import { BUN_IMAGE, CONTAINER_REPO, hostUser, isolatedContainerArgs, offlineContainerArgs, runDocker, type IsolatedContainer } from '../container';
import { fetchCodeqlBundle, fetchSemgrepRules, semgrepRulesPath, sourceFiles, type CompareInputs } from './inputs';
import { notifiedFiles, readSarif, type SarifInput, type ToolLog } from './sarif';

/** One `--tools` name. `ours` gives two results: the recommended preset, and every rule. */
export const TOOLS = ['ours', 'community', 'semgrep', 'codeql'] as const;
export type Tool = (typeof TOOLS)[number];

/** One column of the report. */
export const COLUMNS = [
  { id: 'ours-recommended', tool: 'ours', title: 'noctcore, recommended' },
  { id: 'ours', tool: 'ours', title: 'noctcore, every rule' },
  { id: 'community', tool: 'community', title: 'eslint-plugin-security' },
  { id: 'semgrep', tool: 'semgrep', title: 'Semgrep' },
  { id: 'codeql', tool: 'codeql', title: 'CodeQL' },
] as const satisfies readonly { readonly id: string; readonly tool: Tool; readonly title: string }[];
export type ColumnId = (typeof COLUMNS)[number]['id'];

/** What one tool found, reduced to what may be published. */
export interface ToolResult extends ToolLog {
  readonly column: ColumnId;
  readonly version: string;
  readonly setup: string;
  /** How many of the source files it was given the tool says it read. */
  readonly filesRead: number;
  /** The ones it neither read nor names as unparsed. Its silence about them says nothing. */
  readonly unread: readonly string[];
  /** Files it could not parse, or not wholly. */
  readonly unparsed: readonly string[];
  /** Files on which it gave up on a rule, for example at a time limit. */
  readonly unfinished: readonly string[];
}

/** A result with the {@link sourcesDigest} of what the tool was given, so it is never held against other sources. */
export interface StoredResult extends ToolResult {
  readonly sources: string;
}

/** semgrep/semgrep, engine only (LGPL-2.1), pinned by digest. */
export const SEMGREP_VERSION = '1.190.0';
const SEMGREP_IMAGE = `semgrep/semgrep:${SEMGREP_VERSION}@sha256:7addb2e70ff1a67e571b3b5ace219c6148b3cb0ba533008a6e1cf5d6ef164402`;
/** node:22-bookworm-slim, pinned by digest: the CodeQL bundle brings its own Java, but needs a Node.js to read TypeScript. */
const NODE_IMAGE = 'node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e';
const CODEQL_SUITE = 'codeql/javascript-queries:codeql-suites/javascript-security-extended.qls';

/** Where the sources, a tool's own files and its output are in the container. */
export const CONTAINER_SRC = '/src';
export const CONTAINER_OUT = '/out';
const CONTAINER_RULES = '/rules';
const CONTAINER_CODEQL = '/opt/codeql';

export interface Places {
  readonly repoRoot: string;
  /** Written by `writeSources`. */
  readonly sources: string;
  /** Raw tool output. It quotes rule texts, so it is never published. */
  readonly raw: string;
  /** Holds a folder per commit of the Semgrep rules. */
  readonly rules: string;
  readonly codeqlBundle: string;
  readonly codeql: string;
}

/** Tells the CLI it runs in its container. */
export const IN_CONTAINER = 'BENCH_COMPARE_CONTAINER';
const CONTAINER_CLI = posix.join(CONTAINER_REPO, 'bench', 'src', 'compare', 'cli.ts');

/** `lint` and `score` run this repository's code over fetched text, so they share the replay's container. */
export function ownContainerArgs(places: Places, sources: string, out: string, command: readonly string[]): string[] {
  return offlineContainerArgs({
    image: BUN_IMAGE,
    marker: IN_CONTAINER,
    user: hostUser(),
    repoRoot: places.repoRoot,
    sources: { source: sources, target: CONTAINER_SRC },
    out: { source: out, target: CONTAINER_OUT },
    tmpMegabytes: 64,
    command: ['bun', CONTAINER_CLI, ...command],
  });
}

export function semgrepArgs(places: Places, inputs: CompareInputs): string[] {
  return isolatedContainerArgs({
    image: SEMGREP_IMAGE,
    user: hostUser(),
    memory: '3g',
    processes: 256,
    tmpMegabytes: 512,
    env: { SEMGREP_SEND_METRICS: 'off', SEMGREP_ENABLE_VERSION_CHECK: '0' },
    readOnly: [
      { source: places.sources, target: CONTAINER_SRC },
      { source: semgrepRulesPath(places.rules, inputs), target: CONTAINER_RULES },
    ],
    out: { source: places.raw, target: CONTAINER_OUT },
    workdir: CONTAINER_SRC,
    command: [
      'semgrep', 'scan', '--config', CONTAINER_RULES, '--metrics=off', '--disable-version-check', '--no-git-ignore', '--disable-nosem',
      '--max-target-bytes=0', '--timeout=30', '--quiet',
      // Findings go to files only: printed, they would put the rules' messages into a public job log.
      '--sarif', `--output=${CONTAINER_OUT}/semgrep.sarif`, `--json-output=${CONTAINER_OUT}/semgrep.json`, '.',
    ],
  });
}

/** The two CodeQL steps. Only `open/` is mounted: CodeQL never sees code without an OSI-approved licence on record. */
export function codeqlArgs(places: Places): string[][] {
  const step = (command: readonly string[]): string[] => {
    const container: IsolatedContainer = {
      image: NODE_IMAGE,
      platform: 'linux/amd64',
      user: hostUser(),
      memory: '6g',
      processes: 1024,
      tmpMegabytes: 1024,
      env: {},
      readOnly: [
        { source: join(places.sources, 'open'), target: `${CONTAINER_SRC}/open` },
        { source: places.codeql, target: CONTAINER_CODEQL },
      ],
      out: { source: places.raw, target: CONTAINER_OUT },
      workdir: CONTAINER_SRC,
      command: [`${CONTAINER_CODEQL}/codeql`, 'database', ...command],
    };
    return isolatedContainerArgs(container);
  };
  const database = `${CONTAINER_OUT}/codeql-db`;
  return [
    step(['create', database, '--overwrite', '--language=javascript-typescript', '--build-mode=none', `--source-root=${CONTAINER_SRC}`, '--threads=0', '--ram=4096']),
    step([
      'analyze', database, CODEQL_SUITE, '--format=sarif-latest', `--output=${CONTAINER_OUT}/codeql.sarif`, '--no-sarif-add-snippets',
      '--threads=0', '--ram=4096',
    ]),
  ];
}

/** Downloads what a tool needs besides the sources; returns why it could not, or null. */
export async function fetchTool(tool: Tool, inputs: CompareInputs, places: Places): Promise<string | null> {
  if (tool === 'semgrep') return fetchSemgrepRules(inputs, places.rules);
  return tool === 'codeql' ? fetchCodeqlBundle(inputs, places.codeqlBundle) : null;
}

/** Unpacks the CodeQL bundle, which was checked against its pinned hash, with the system's tar. */
function unpackCodeql(places: Places): number {
  rmSync(places.codeql, { recursive: true, force: true });
  mkdirSync(places.codeql, { recursive: true });
  const result = spawnSync('tar', ['-xf', places.codeqlBundle, '-C', places.codeql, '--strip-components=1'], { stdio: 'inherit' });
  if (result.error !== undefined) console.error(`tar could not start: ${result.error.message}`);
  return result.status ?? 1;
}

/** Drops the mount point, which Semgrep puts before the folders and the id of a rule. */
export function semgrepRuleName(id: string): string {
  return id.replace(/^rules\./u, '');
}

/** Holds the files a tool says it read against the ones it was given: it may leave one out without a word. */
export function filesSeen(given: readonly string[], read: readonly string[], unparsed: readonly string[]): Pick<ToolResult, 'filesRead' | 'unread'> {
  const seen = new Set(read);
  const failed = new Set(unparsed);
  return { filesRead: given.filter((file) => seen.has(file)).length, unread: given.filter((file) => !seen.has(file) && !failed.has(file)) };
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

interface SemgrepJson {
  readonly paths?: { readonly scanned?: readonly string[] };
  readonly errors?: readonly SemgrepError[];
}

interface SemgrepError {
  /** `Timeout`, or a list that starts with the name, as in `["PartialParsing", [...]]`. */
  readonly type?: unknown;
  readonly path?: string;
}

/** Semgrep's name of a file, relative to the sources folder. */
function semgrepPath(path: string): string {
  return path.replace(/^\.\//u, '');
}

/** The files Semgrep names in an error, apart by whether it could not read them or stopped a rule on them (time, memory, a crash). */
export function semgrepErrors(errors: readonly SemgrepError[]): Pick<ToolResult, 'unparsed' | 'unfinished'> {
  const isParsing = ({ type }: SemgrepError): boolean => /syntax|lexical|parsing|AST builder/iu.test(String(Array.isArray(type) ? type[0] : type));
  const files = (list: readonly SemgrepError[]): string[] =>
    [...new Set(list.flatMap(({ path }) => (path === undefined ? [] : [semgrepPath(path)])))].sort();
  return { unparsed: files(errors.filter(isParsing)), unfinished: files(errors.filter((error) => !isParsing(error))) };
}

export function semgrepResult(places: Places, inputs: CompareInputs): ToolResult {
  const report = readJson<SemgrepJson>(join(places.raw, 'semgrep.json'));
  const { repo, commit } = inputs.semgrepRules;
  const errors = semgrepErrors(report.errors ?? []);
  return {
    column: 'semgrep',
    version: SEMGREP_VERSION,
    setup: `the JavaScript and TypeScript rules of ${repo} at ${commit.slice(0, 7)}`,
    ...readSarif(readJson<SarifInput>(join(places.raw, 'semgrep.sarif')), { root: CONTAINER_SRC, ruleName: semgrepRuleName }),
    ...filesSeen(sourceFiles(places.sources), (report.paths?.scanned ?? []).map(semgrepPath), errors.unparsed),
    ...errors,
  };
}

export function codeqlResult(places: Places, inputs: CompareInputs): ToolResult {
  const log = readJson<SarifInput>(join(places.raw, 'codeql.sarif'));
  const given = sourceFiles(places.sources).filter((file) => file.startsWith('open/'));
  const unparsed = notifiedFiles(log, 'js/diagnostics/extraction-errors', CONTAINER_SRC);
  return {
    column: 'codeql',
    version: inputs.codeql.version,
    setup: 'the security-extended query suite, one database over all files',
    ...readSarif(log, { root: CONTAINER_SRC }),
    ...filesSeen(given, notifiedFiles(log, 'js/diagnostics/successfully-extracted-files', CONTAINER_SRC), unparsed),
    unparsed,
    unfinished: [],
  };
}

/** A log that names no file as read cannot tell silence from a skipped file, so it counts as no run. */
export function ifItRead(result: ToolResult): ToolResult[] | null {
  if (result.filesRead > 0) return [result];
  console.error(`${result.column}: its output names none of the sources as read`);
  return null;
}

/** Runs one tool; returns its results, or null when it did not run to its end. */
export function runTool(tool: Tool, inputs: CompareInputs, places: Places): ToolResult[] | null {
  mkdirSync(places.raw, { recursive: true });
  // An earlier run's output must not be read as this one's.
  const outputs = tool === 'ours' || tool === 'community' ? [`${tool}.json`] : [`${tool}.sarif`, `${tool}.json`];
  for (const output of outputs) rmSync(join(places.raw, output), { force: true });
  if (tool === 'semgrep') return runDocker(semgrepArgs(places, inputs)) === 0 ? ifItRead(semgrepResult(places, inputs)) : null;
  if (tool === 'codeql') {
    if (unpackCodeql(places) !== 0) return null;
    return codeqlArgs(places).every((args) => runDocker(args) === 0) ? ifItRead(codeqlResult(places, inputs)) : null;
  }
  const status = runDocker(ownContainerArgs(places, places.sources, places.raw, ['lint', '--tools', tool]));
  const result = join(places.raw, `${tool}.json`);
  return status === 0 && existsSync(result) ? readJson<ToolResult[]>(result) : null;
}
