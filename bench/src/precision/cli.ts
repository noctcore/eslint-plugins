/**
 * `bun run bench:precision` lints pinned open-source projects with every
 * plugin's `recommended` preset, and holds what each rule reports there to the
 * committed record.
 *
 *   bun run bench:precision              fetch, lint in a container, report, compare with the record
 *   bun run bench:precision --check      also exit 1 on a regression or a stale record (the nightly job)
 *   bun run bench:precision --update     rewrite bench/precision/baseline.json and findings.json
 *   bun run bench:precision --update --allow-regressions   record a regression on purpose
 *   bun run bench:precision fetch        only fetch the pinned projects into the cache
 *   bun run bench:precision sample       how many findings of each rule are still to be judged
 *   bun run bench:precision sample --rule contracts/no-error-stringify [--limit 10] [--context 20] [--json]
 *                                        print the next ones, with the lines around them
 *
 * The lint step runs in a container with no network, a read-only root, the
 * repository and the fetched sources mounted read-only, and one writable
 * output directory. `lint` is that container's entry point and refuses to run
 * anywhere else. Nothing fetched is installed, imported or run.
 *
 * Run `bun run build` first: every plugin is imported from its dist/.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { BUN_IMAGE, CONTAINER_REPO, hostUser, offlineContainerArgs, runDocker } from '../container';
import { benchRuleId } from '../score';
import { buildRecord, locations, serialize, type PrecisionBaseline, type PrecisionRecord, type RecordedFindings } from './baseline';
import { fetchedFile, fetchProjects, type ProjectFailure } from './fetch';
import { pathClass } from './files';
import { lintProject, type ProjectResult } from './lint';
import { PrecisionManifestError, readPrecisionManifest, type PrecisionProject } from './manifest';
import { comparePrecision, judgePrecision } from './ratchet';
import { renderPrecisionMarkdown } from './report';
import { loadPrecisionRules } from './rules';
import { excerpt, projectAsRecorded, sampleRule } from './sample';
import { readTriage, TriageError } from './triage';

const BENCH_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const REPO_ROOT = resolve(BENCH_DIR, '..');
const DATA = join(BENCH_DIR, 'precision');
const MANIFEST = join(DATA, 'manifest.json');
const TRIAGE = join(DATA, 'triage.json');
const BASELINE = join(DATA, 'baseline.json');
const FINDINGS = join(DATA, 'findings.json');
const CACHE = join(BENCH_DIR, 'out', 'precision-cache');
const OUT = join(BENCH_DIR, 'out', 'precision');
const RESULTS = 'results.json';

const IN_CONTAINER = 'BENCH_PRECISION_CONTAINER';
const CONTAINER_CLI = posix.join(CONTAINER_REPO, 'bench', 'src', 'precision', 'cli.ts');
const CONTAINER_SOURCES = '/precision/sources';
const CONTAINER_OUT = '/precision/out';
/** One project at a time is unpacked there under its real names. */
const CONTAINER_SCRATCH = '/tmp/precision';
const TMP_MEGABYTES = 256;

/** What the container hands back. */
interface LintOutput {
  readonly results: readonly ProjectResult[];
  readonly rules: readonly string[];
  readonly notMeasured: readonly string[];
  readonly milliseconds: Readonly<Record<string, number>>;
}

const COMMANDS = ['fetch', 'lint', 'sample'] as const;

/** A mistake in how the command was called, told in one line. */
class UsageError extends Error {}

interface Flags {
  readonly command: 'run' | (typeof COMMANDS)[number];
  readonly switches: ReadonlySet<string>;
  readonly values: ReadonlyMap<string, string>;
}

const SWITCHES: Readonly<Record<Flags['command'], readonly string[]>> = {
  run: ['--check', '--update', '--allow-regressions'],
  fetch: [],
  lint: [],
  sample: ['--json'],
};
const SAMPLE_VALUES: readonly string[] = ['--rule', '--limit', '--context'];

function parseFlags(argv: readonly string[]): Flags {
  const command = COMMANDS.find((c) => c === argv[0]) ?? 'run';
  const args = command === 'run' ? argv : argv.slice(1);
  const switches = new Set<string>();
  const values = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? '';
    const value = args[i + 1];
    if (SWITCHES[command].includes(arg)) switches.add(arg);
    else if (command === 'sample' && SAMPLE_VALUES.includes(arg) && value !== undefined) {
      values.set(arg, value);
      i++;
    } else throw new UsageError(`unknown or incomplete argument: ${arg}`);
  }
  return { command, switches, values };
}

function env(name: string): string | undefined {
  // eslint-disable-next-line noctcore-contracts/no-direct-process-env -- a CLI reads its switches directly
  return process.env[name];
}

/** Lints every fetched project and writes the raw results. Container only. */
async function lint(): Promise<number> {
  if (env(IN_CONTAINER) !== '1') {
    console.error('`lint` is the precision container entry point; run `bun run bench:precision` instead.');
    return 1;
  }
  const rules = await loadPrecisionRules(REPO_ROOT);
  const results: ProjectResult[] = [];
  for (const project of readPrecisionManifest(MANIFEST)) {
    const result = lintProject(project, CONTAINER_SOURCES, CONTAINER_SCRATCH, rules);
    console.log(result === null ? `${project.repo}: not fetched` : `${project.repo}: ${result.files} files, ${result.findings.length} findings`);
    if (result !== null) results.push(result);
  }
  const output: LintOutput = {
    results,
    rules: rules.rules,
    notMeasured: rules.notMeasured,
    milliseconds: Object.fromEntries(rules.monitor.milliseconds),
  };
  writeFileSync(join(CONTAINER_OUT, RESULTS), `${JSON.stringify(output, null, 2)}\n`);
  return 0;
}

function lintInContainer(): number {
  mkdirSync(OUT, { recursive: true });
  // An earlier run's results must not be read as this one's.
  rmSync(join(OUT, RESULTS), { force: true });
  return runDocker(
    offlineContainerArgs({
      image: BUN_IMAGE,
      marker: IN_CONTAINER,
      user: hostUser(),
      repoRoot: REPO_ROOT,
      sources: { source: CACHE, target: CONTAINER_SOURCES },
      out: { source: OUT, target: CONTAINER_OUT },
      tmpMegabytes: TMP_MEGABYTES,
      command: ['bun', CONTAINER_CLI, 'lint'],
    }),
  );
}

/** Fetches every project into the cache, and lists what could not be fetched. */
async function fetchAll(projects: readonly PrecisionProject[]): Promise<ProjectFailure[]> {
  mkdirSync(CACHE, { recursive: true });
  const failures = await fetchProjects(projects, CACHE);
  for (const f of failures) console.error(`  not fetched: ${f.repo}: ${f.reason}`);
  console.log(`Fetched ${projects.length - failures.length} of ${projects.length} projects into ${join('bench', 'out', 'precision-cache')}.`);
  return failures;
}

function readRecord(): PrecisionRecord | null {
  if (!existsSync(BASELINE) || !existsSync(FINDINGS)) return null;
  return {
    baseline: JSON.parse(readFileSync(BASELINE, 'utf8')) as PrecisionBaseline,
    findings: JSON.parse(readFileSync(FINDINGS, 'utf8')) as RecordedFindings,
  };
}

async function run(flags: Flags): Promise<number> {
  const projects = readPrecisionManifest(MANIFEST);
  // Read before the long part, so a broken verdict file fails at once.
  const triage = readTriage(TRIAGE);
  const unfetched = await fetchAll(projects);
  const status = lintInContainer();
  if (status !== 0) return status;

  const { results, rules, notMeasured, milliseconds } = JSON.parse(readFileSync(join(OUT, RESULTS), 'utf8')) as LintOutput;
  const committed = readRecord();
  const current = buildRecord({ projects, results, rules, notMeasured, triage, committed });
  const comparison = comparePrecision({ projects, results, unfetched, triage, committed, current });
  const markdown = renderPrecisionMarkdown({ baseline: current.baseline, projects, results, milliseconds, triage, comparison });
  writeFileSync(join(OUT, 'report.md'), markdown);
  writeFileSync(join(OUT, 'report.json'), `${JSON.stringify({ baseline: current.baseline, milliseconds, unfetched, comparison, results }, null, 2)}\n`);
  console.log(markdown);
  console.log(`Wrote ${join('bench', 'out', 'precision', 'report.md')} and report.json.`);
  const stepSummary = env('GITHUB_STEP_SUMMARY');
  if (stepSummary !== undefined && stepSummary !== '') writeFileSync(stepSummary, markdown, { flag: 'a' });

  const verdict = judgePrecision(comparison, {
    check: flags.switches.has('--check'),
    update: flags.switches.has('--update'),
    allowRegressions: flags.switches.has('--allow-regressions'),
  });
  if (verdict.lines.length > 0) (verdict.ok ? console.log : console.error)(verdict.lines.join('\n'));
  if (verdict.write) {
    writeFileSync(BASELINE, serialize(current.baseline));
    writeFileSync(FINDINGS, serialize(current.findings));
    console.log(`Updated ${join('bench', 'precision', 'baseline.json')} and findings.json.`);
  }
  return verdict.ok ? 0 : 1;
}

function wholeNumber(flags: Flags, name: string, fallback: number): number {
  const text = flags.values.get(name);
  if (text === undefined) return fallback;
  if (!/^\d{1,4}$/u.test(text)) throw new UsageError(`${name} must be a whole number`);
  return Number(text);
}

/** Prints the findings of the committed record that are sampled and have no verdict yet. */
function sample(flags: Flags): number {
  const record = readRecord();
  if (record === null) {
    console.error('There is no record to sample from; run `bun run bench:precision --update` first.');
    return 1;
  }
  const judged = new Set(readTriage(TRIAGE).map((entry) => entry.key));
  const all = locations(record.findings);
  const pending = (rule: string): ReturnType<typeof sampleRule> => sampleRule(all.filter((l) => l.rule === rule)).filter((l) => !judged.has(l.key));
  const wanted = flags.values.get('--rule');
  if (wanted === undefined) {
    const counts = Object.entries(record.baseline.rules)
      .filter(([, r]) => r.findings > 0)
      .map(([rule, r]) => ({ rule, findings: r.findings, pending: pending(rule).length }));
    if (flags.switches.has('--json')) console.log(JSON.stringify(counts, null, 2));
    else for (const c of counts) console.log(`${String(c.pending).padStart(4)} to judge of ${String(c.findings).padStart(5)} findings  ${c.rule}`);
    return 0;
  }
  const rule = benchRuleId(wanted);
  if (record.baseline.rules[rule] === undefined) throw new UsageError(`${rule} is not a measured rule; rules are named <plugin>/<rule>`);
  const projects = readPrecisionManifest(MANIFEST);
  const context = wholeNumber(flags, '--context', 20);
  const items = pending(rule).slice(0, wholeNumber(flags, '--limit', Infinity)).map((l) => {
    const project = projectAsRecorded(l.project, projects, record.baseline);
    if (project === null) throw new UsageError(`the record of ${l.project} is of another commit than the manifest pins; run \`bun run bench:precision --update\` first`);
    const file = fetchedFile(CACHE, project, l.path);
    if (!existsSync(file)) throw new UsageError(`${l.project} is not in the cache; run \`bun run bench:precision fetch\` first`);
    const url = `https://github.com/${project.repo}/blob/${project.commit}/${l.path.split('/').map(encodeURIComponent).join('/')}#L${l.line}`;
    return { ...l, commit: project.commit, class: pathClass(l.path), url, excerpt: excerpt(readFileSync(file, 'utf8'), l.line, context) };
  });
  if (flags.switches.has('--json')) console.log(JSON.stringify(items, null, 2));
  else for (const i of items) console.log(`${i.key}  ${i.rule}  ${i.class}\n${i.project} ${i.path}:${i.line}\n${i.url}\n${i.excerpt}\n`);
  return 0;
}

async function main(): Promise<number> {
  const flags = parseFlags(process.argv.slice(2));
  if (flags.command === 'lint') return lint();
  if (flags.command === 'sample') return sample(flags);
  if (flags.command === 'fetch') return (await fetchAll(readPrecisionManifest(MANIFEST))).length === 0 ? 0 : 1;
  return run(flags);
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error([UsageError, PrecisionManifestError, TriageError].some((known) => error instanceof known) ? (error as Error).message : error);
  process.exitCode = 1;
}
