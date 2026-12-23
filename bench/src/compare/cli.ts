/**
 * `bun run bench:compare` runs our security rules, eslint-plugin-security,
 * Semgrep and CodeQL over the same cases and writes the scores side by side,
 * with a list of the cases they answer differently. It is a signal, never a
 * gate: it fails only when a tool did not run or an input set is empty.
 *
 *   bun run bench:compare                        fetch, run ours, community and semgrep, report
 *   bun run bench:compare --tools ours,codeql    the same with the named tools
 *   bun run bench:compare fetch                  only download the inputs
 *   bun run bench:compare scan [--tools ...]     only run the tools, with what each one needs (one nightly job each)
 *   bun run bench:compare report [--tools ...]   only report on the results in bench/out/compare/tools
 *
 * CodeQL is a 136 MB download and needs 6 GB of memory and an x64 Linux
 * container, so it runs only when named.
 *
 * Downloads happen here; every step that parses fetched code runs in a
 * container with no network, read-only mounts and one writable output
 * directory. `lint` and `score` are such steps and refuse to run anywhere else.
 * Nothing fetched as an input is installed, imported or run.
 *
 * Run `bun run build` first: our plugin is imported from its dist/.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { runDocker } from '../container';
import { fetchManifest } from '../replay/fetch';
import { readManifest } from '../replay/manifest';
import { allCases, SETS } from './cases';
import { cacheDigest, fetchBenchmarks, readInputs, sourcesDigest, writeSources, type SourcePlaces } from './inputs';
import { communitySetups, lintSources, ourSetups } from './lint';
import { buildReport, renderMarkdown, type ComparisonReport } from './report';
import { parseTriage } from './score';
import { COLUMNS, CONTAINER_OUT, CONTAINER_SRC, fetchTool, IN_CONTAINER, ownContainerArgs, runTool, TOOLS, type Places, type StoredResult, type Tool } from './tools';

const BENCH_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const REPO_ROOT = resolve(BENCH_DIR, '..');
const INPUTS = join(BENCH_DIR, 'compare', 'inputs.json');
const TRIAGE = join(BENCH_DIR, 'compare', 'triage.json');
const MANIFEST = join(BENCH_DIR, 'advisories', 'manifest.json');

const BENCH_OUT = join(BENCH_DIR, 'out');
const COMPARE_CACHE = 'compare-cache';
const OUT = join(BENCH_OUT, 'compare');
/** One small file per tool: rule ids and places, no text of anyone's rules. The nightly jobs hand these on. */
const RESULTS = join(OUT, 'tools');
const PLACES: Places = {
  repoRoot: REPO_ROOT,
  sources: join(OUT, 'src'),
  raw: join(OUT, 'raw'),
  rules: join(BENCH_OUT, 'semgrep-rules'),
  codeqlBundle: join(BENCH_OUT, 'codeql-bundle', 'bundle.tar.zst'),
  codeql: join(OUT, 'codeql'),
};

/** The input folders, with `bench/out` where the host or a container has it. */
function sourcePlaces(benchOut: string): SourcePlaces {
  return { corpus: join(BENCH_DIR, 'corpus'), replayCache: join(benchOut, 'replay-cache'), compareCache: join(benchOut, COMPARE_CACHE) };
}

const COMMANDS = ['fetch', 'scan', 'report', 'lint', 'score'] as const;

interface Flags {
  readonly command: 'run' | (typeof COMMANDS)[number];
  readonly tools: readonly Tool[];
}

function parseFlags(argv: readonly string[]): Flags {
  const command = COMMANDS.find((c) => c === argv[0]) ?? 'run';
  const [flag, list = '', ...rest] = command === 'run' ? argv : argv.slice(1);
  if (flag === undefined) return { command, tools: ['ours', 'community', 'semgrep'] };
  const names = new Set(list.split(','));
  const tools = TOOLS.filter((tool) => names.has(tool));
  if (command === 'fetch' || flag !== '--tools' || rest.length > 0 || tools.length !== names.size) {
    throw new Error(`usage: bench:compare [fetch | [scan|report] [--tools ${TOOLS.join(',')}]]`);
  }
  return { command, tools };
}

function env(name: string): string | undefined {
  // eslint-disable-next-line noctcore-contracts/no-direct-process-env -- a CLI reads its switches directly
  return process.env[name];
}

/**
 * Downloads the inputs. One that fails is told and left out of the report, so it
 * is no failure here. The workflow names its cache after `digest`, the hash of
 * the files that are there now.
 */
async function fetchSources(): Promise<void> {
  const inputs = readInputs(INPUTS);
  const places = sourcePlaces(BENCH_OUT);
  const advisories = await fetchManifest(readManifest(MANIFEST), places.replayCache);
  for (const f of advisories) console.error(`  not fetched: ${f.id} ${f.side} ${f.path}: ${f.reason}`);
  const benchmarks = await fetchBenchmarks(inputs, places.compareCache);
  for (const f of benchmarks) console.error(`  not fetched: ${f.input}: ${f.reason}`);
  const failed = advisories.length + benchmarks.length;
  console.log(`Fetched the inputs; ${failed} file(s) failed.`);
  const output = env('GITHUB_OUTPUT');
  if (output !== undefined && output !== '') writeFileSync(output, `digest=${cacheDigest(places)}\n`, { flag: 'a' });
}

function layOutSources(): void {
  writeSources(readInputs(INPUTS), readManifest(MANIFEST), sourcePlaces(BENCH_OUT), PLACES.sources);
}

/** Runs the tools one after the other and keeps each one's reduced result; an empty one says that the tool did not run. */
async function scan(tools: readonly Tool[]): Promise<boolean> {
  layOutSources();
  const inputs = readInputs(INPUTS);
  const sources = sourcesDigest(PLACES.sources);
  mkdirSync(RESULTS, { recursive: true });
  let ok = true;
  for (const tool of tools) {
    const reason = await fetchTool(tool, inputs, PLACES);
    if (reason !== null) console.error(`${tool}: its files were not fetched: ${reason}`);
    const results = reason === null ? (runTool(tool, inputs, PLACES)?.map((result): StoredResult => ({ ...result, sources })) ?? null) : null;
    writeFileSync(join(RESULTS, `${tool}.json`), `${JSON.stringify(results ?? [])}\n`);
    ok &&= results !== null;
    for (const r of results ?? []) console.log(`${r.column}: ${r.rules} rules, ${r.findings.length} findings in the compared classes, ${r.filesRead} files read, ${r.unread.length} left out`);
    if (results === null) console.error(`${tool}: did not run`);
  }
  return ok;
}

/** Scores the results in a container, prints the report, and says whether every named tool and every input set is in it. */
function report(tools: readonly Tool[]): boolean {
  layOutSources();
  if (runDocker(ownContainerArgs(PLACES, BENCH_OUT, OUT, ['score'])) !== 0) return false;
  const markdown = readFileSync(join(OUT, 'report.md'), 'utf8');
  console.log(markdown);
  const stepSummary = env('GITHUB_STEP_SUMMARY');
  if (stepSummary !== undefined && stepSummary !== '') writeFileSync(stepSummary, markdown, { flag: 'a' });
  const { absent, refused, cases } = JSON.parse(readFileSync(join(OUT, 'report.json'), 'utf8')) as ComparisonReport;
  const problems = [
    ...COLUMNS.filter((column) => tools.includes(column.tool) && absent.includes(column.id)).map((column) => `${column.title} did not run`),
    ...COLUMNS.filter((column) => tools.includes(column.tool) && refused.includes(column.id)).map((column) => `${column.title} ran on other sources than this report's: scan again`),
    ...SETS.filter((set) => cases[set.id] === undefined).map((set) => `no case in "${set.title}"`),
  ];
  for (const problem of problems) console.error(problem);
  return problems.length === 0;
}

/** Container only: lints the sources with the ESLint tools. */
async function lint(tools: readonly Tool[]): Promise<void> {
  for (const tool of tools) {
    const setups = tool === 'ours' ? await ourSetups(REPO_ROOT) : await communitySetups(REPO_ROOT);
    writeFileSync(join(CONTAINER_OUT, `${tool}.json`), `${JSON.stringify(setups.map((setup) => lintSources(setup, CONTAINER_SRC)))}\n`);
  }
}

/** Container only, with `bench/out` mounted as the sources: reads the answers and the results, and writes both reports. */
function score(): void {
  const inputs = readInputs(INPUTS);
  const compared = join(CONTAINER_SRC, 'compare');
  const sources = join(compared, 'src');
  const { cases, missing } = allCases(inputs, readManifest(MANIFEST), sourcePlaces(CONTAINER_SRC), sources);
  const results = TOOLS.map((tool) => join(compared, 'tools', `${tool}.json`))
    .filter((path) => existsSync(path))
    .flatMap((path) => JSON.parse(readFileSync(path, 'utf8')) as StoredResult[]);
  const built = buildReport(cases, missing, results, sourcesDigest(sources), parseTriage(JSON.parse(readFileSync(TRIAGE, 'utf8'))));
  writeFileSync(join(CONTAINER_OUT, 'report.json'), `${JSON.stringify(built, null, 2)}\n`);
  writeFileSync(join(CONTAINER_OUT, 'report.md'), renderMarkdown(built, inputs));
}

async function main(): Promise<boolean> {
  const { command, tools } = parseFlags(process.argv.slice(2));
  if (command === 'lint' || command === 'score') {
    if (env(IN_CONTAINER) !== '1') {
      console.error(`\`${command}\` is a container entry point; run \`bun run bench:compare\` instead.`);
      return false;
    }
    if (command === 'lint') await lint(tools);
    else score();
    return true;
  }
  if (command === 'fetch') {
    await fetchSources();
    return true;
  }
  if (command === 'scan') return scan(tools);
  if (command === 'report') return report(tools);
  await fetchSources();
  const ran = await scan(tools);
  return report(tools) && ran;
}

try {
  process.exitCode = (await main()) ? 0 : 1;
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
