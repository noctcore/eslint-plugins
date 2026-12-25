/**
 * `bun run bench:precision` lints pinned open-source projects with every
 * plugin's `recommended` preset, and holds what each rule reports there to the
 * committed record.
 *
 *   bun run bench:precision              fetch, lint in a container, report, compare with the record
 *   bun run bench:precision --check      also exit 1 on a regression or a stale record (nightly and on pull requests)
 *   bun run bench:precision --check --base <folder>   also report what came and went since the findings.json there,
 *                                        and the verdicts of its triage.json that did not stay the same (the pull
 *                                        request job passes both files of the branch it merges into)
 *   bun run bench:precision --update     rewrite bench/precision/baseline.json and findings.json
 *   bun run bench:precision --update --allow-regressions   record a regression on purpose
 *   bun run bench:precision fetch        only fetch the pinned projects into the cache
 *   bun run bench:precision sample       how many findings of each rule are still to be judged
 *   bun run bench:precision sample --rule contracts/no-error-stringify [--limit 10] [--context 20] [--json]
 *                                        print the next ones, with the lines around them
 *   bun run bench:precision rule contracts/no-error-stringify[,...]   the fast check, without Docker: the rules on
 *                                        the files where they have a known finding
 *   bun run bench:precision rule contracts/no-error-stringify --all [--options '[{...}]']   on every file
 *
 * The lint step runs in a container with no network, a read-only root, the
 * repository and the fetched sources mounted read-only, and one writable
 * output directory. `lint` is that container's entry point and refuses to run
 * anywhere else. `rule` lints on this machine and writes no record; it starts
 * itself again as `rule-part` to share the files between processes. Nothing
 * fetched is installed, imported or run.
 *
 * Run `bun run build` first: every plugin is imported from its dist/.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { basename, dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { BUN_IMAGE, CONTAINER_REPO, hostUser, offlineContainerArgs, runDocker } from '../container';
import { benchRuleId } from '../score';
import { buildRecord, locations, serialize, type Location, type PrecisionBaseline, type PrecisionRecord, type RecordedFindings } from './baseline';
import { changedRules, changedVerdicts, verdictsByKey } from './changes';
import { fetchedFile, fetchedLine, fetchProjects, readIndex, type ProjectFailure, type ProjectIndex } from './fetch';
import { pathClass } from './files';
import { lintProject, materialize, type FilesResult, type ProjectResult } from './lint';
import { PrecisionManifestError, readPrecisionManifest, type PrecisionProject } from './manifest';
import { comparePrecision, judgePrecision } from './ratchet';
import { renderPrecisionMarkdown } from './report';
import {
  canSample, checkCoverage, dealFiles, findingsOfResults, knownFindings, lintTasks, processesFor, renderProblems, renderRuleCheck, type FileTask, type ProjectFiles, type RuleCheckRun,
} from './rule-check';
import { loadPrecisionRules, loadSelectedRules, RuleSelectionError, type PrecisionRules, type RuleSelection } from './rules';
import { excerpt, projectAsRecorded, sampleRule } from './sample';
import { readTriage, TriageError, type TriageEntry } from './triage';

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
/** What the last `rule` command found. */
const RULE_CHECK = join(OUT, 'rule.json');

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

const COMMANDS = ['fetch', 'lint', 'sample', 'rule', 'rule-part'] as const;

/** A mistake in how the command was called, told in one line. */
class UsageError extends Error {}

interface Flags {
  readonly command: 'run' | (typeof COMMANDS)[number];
  readonly switches: ReadonlySet<string>;
  readonly values: ReadonlyMap<string, string>;
  /** Arguments without a flag, for the commands that take them. */
  readonly operands: readonly string[];
}

const SWITCHES: Readonly<Record<Flags['command'], readonly string[]>> = {
  run: ['--check', '--update', '--allow-regressions'],
  fetch: [],
  lint: [],
  sample: ['--json'],
  rule: ['--all'],
  'rule-part': [],
};
const VALUES: Readonly<Record<Flags['command'], readonly string[]>> = {
  run: ['--base'],
  fetch: [],
  lint: [],
  sample: ['--rule', '--limit', '--context'],
  rule: ['--options'],
  'rule-part': [],
};
const OPERANDS: Readonly<Partial<Record<Flags['command'], number>>> = { rule: 1, 'rule-part': 2 };

function parseFlags(argv: readonly string[]): Flags {
  const command = COMMANDS.find((c) => c === argv[0]) ?? 'run';
  const args = command === 'run' ? argv : argv.slice(1);
  const switches = new Set<string>();
  const values = new Map<string, string>();
  const operands: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? '';
    const value = args[i + 1];
    if (SWITCHES[command].includes(arg)) switches.add(arg);
    else if (VALUES[command].includes(arg) && value !== undefined) {
      values.set(arg, value);
      i++;
    } else if (!arg.startsWith('-') && operands.length < (OPERANDS[command] ?? 0)) operands.push(arg);
    else throw new UsageError(`unknown or incomplete argument: ${arg}`);
  }
  return { command, switches, values, operands };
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

/** The findings and verdicts in the folder `--base` names, or null without it. */
function readBase(flags: Flags): { readonly findings: RecordedFindings; readonly triage: readonly TriageEntry[] } | null {
  const folder = flags.values.get('--base');
  if (folder === undefined) return null;
  const [findings, triage] = [FINDINGS, TRIAGE].map((path) => join(folder, basename(path))) as [string, string];
  for (const path of [findings, triage]) if (!existsSync(path)) throw new UsageError(`--base: there is no file ${path}`);
  return { findings: JSON.parse(readFileSync(findings, 'utf8')) as RecordedFindings, triage: readTriage(triage) };
}

async function run(flags: Flags): Promise<number> {
  const projects = readPrecisionManifest(MANIFEST);
  // Read before the long part, so a broken verdict file fails at once.
  const triage = readTriage(TRIAGE);
  const base = readBase(flags);
  const unfetched = await fetchAll(projects);
  const status = lintInContainer();
  if (status !== 0) return status;

  const { results, rules, notMeasured, milliseconds } = JSON.parse(readFileSync(join(OUT, RESULTS), 'utf8')) as LintOutput;
  const committed = readRecord();
  const current = buildRecord({ projects, results, rules, notMeasured, triage, committed });
  const comparison = comparePrecision({ projects, results, unfetched, triage, committed, current });
  const changes = base === null ? null : changedRules(base.findings, current.findings);
  const verdictChanges = changedVerdicts(base?.triage ?? [], triage);
  const markdown = renderPrecisionMarkdown({ baseline: current.baseline, projects, results, milliseconds, triage, comparison, changes, verdictChanges });
  writeFileSync(join(OUT, 'report.md'), markdown);
  writeFileSync(join(OUT, 'report.json'), `${JSON.stringify({ baseline: current.baseline, milliseconds, unfetched, comparison, changes: changes?.map(({ rule, gone, fresh }) => ({ rule, gone, fresh })), verdictChanges, results }, null, 2)}\n`);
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

/** The last check of a rule on every file with its default options, or null. */
function readRuleCheck(rule: string): RuleCheckRun | null {
  if (!existsSync(RULE_CHECK)) return null;
  const run = JSON.parse(readFileSync(RULE_CHECK, 'utf8')) as RuleCheckRun;
  return canSample(run, rule) ? run : null;
}

/** What one process of the fast check is told. */
interface RulePart {
  readonly selection: RuleSelection;
  readonly tasks: readonly FileTask[];
}

/** Lints one process's share of the files. Started by `rule`. */
async function rulePart(flags: Flags): Promise<number> {
  const [input, output] = flags.operands;
  if (input === undefined || output === undefined) throw new UsageError('`rule-part` is started by `rule`; run `bun run bench:precision rule <plugin>/<rule>` instead');
  const { selection, tasks } = JSON.parse(readFileSync(input, 'utf8')) as RulePart;
  writeFileSync(output, JSON.stringify(lintTasks(tasks, await loadSelectedRules(REPO_ROOT, selection))));
  return 0;
}

/** Runs {@link rulePart} in a process of its own, listed in `children`, and returns what it found. */
function lintElsewhere(part: RulePart, folder: string, name: number, children: ChildProcess[]): Promise<FilesResult[]> {
  const input = join(folder, `part-${name}.json`);
  const output = join(folder, `found-${name}.json`);
  writeFileSync(input, JSON.stringify(part));
  return new Promise((done, failed) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'rule-part', input, output], { stdio: ['ignore', 'inherit', 'inherit'] });
    children.push(child);
    child.on('error', failed);
    child.on('exit', (code) => {
      if (code === 0) done(JSON.parse(readFileSync(output, 'utf8')) as FilesResult[]);
      else failed(new Error(`a lint process ended with exit code ${code}`));
    });
  });
}

/** {@link ProjectFiles} with the index they were chosen from. */
interface CachedFiles extends ProjectFiles {
  readonly index: ProjectIndex;
}

/** The files of each cached project a check lints: the wanted ones (`<repo>/<path>`), or all of them. */
function chooseFiles(projects: readonly PrecisionProject[], wanted: ReadonlySet<string> | null): CachedFiles[] {
  return projects.map((project) => {
    const index = readIndex(CACHE, project);
    if (index === null) throw new Error(`${project.repo} is not in the cache`);
    return { project, index, paths: wanted === null ? index.sources : index.sources.filter((path) => wanted.has(`${project.repo}/${path}`)) };
  });
}

/** What stops a command from outside: Ctrl-C, `kill` or a timeout, and a closed terminal. */
const STOPPED_BY = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/** Unpacks the projects into a temporary folder outside the repository, lints them, and removes it again. */
async function lintHere(chosen: readonly CachedFiles[], selection: RuleSelection, rules: PrecisionRules): Promise<FilesResult[]> {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'noctcore-rule-check-')));
  const clean = (): void => rmSync(scratch, { recursive: true, force: true });
  const children: ChildProcess[] = [];
  const stopped = (signal: NodeJS.Signals): void => {
    for (const child of children) child.kill(signal);
    clean();
    // The listener is gone by now, so this ends the process the way the signal does.
    process.kill(process.pid, signal);
  };
  for (const signal of STOPPED_BY) process.once(signal, stopped);
  try {
    const tasks = chosen.map(({ project, index, paths }): FileTask => ({ repo: project.repo, cwd: materialize(project, CACHE, scratch, index), paths }));
    const files = tasks.reduce((total, task) => total + task.paths.length, 0);
    const parts = dealFiles(tasks, processesFor(files, availableParallelism()));
    if (parts.length === 1) return lintTasks(parts[0] ?? [], rules);
    // Every process ends before the folder they read is removed.
    const settled = await Promise.allSettled(parts.map((part, i) => lintElsewhere({ selection, tasks: part }, scratch, i, children)));
    return settled.flatMap((result) => {
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    });
  } finally {
    for (const signal of STOPPED_BY) process.off(signal, stopped);
    clean();
  }
}

function ruleOptions(flags: Flags): readonly unknown[] {
  const text = flags.values.get('--options');
  if (text === undefined) return [];
  let options: unknown;
  try {
    options = JSON.parse(text);
  } catch {
    options = null;
  }
  if (!Array.isArray(options)) throw new UsageError(`--options must be a JSON array of what follows the severity in a config, such as '[{"allowIn":["scripts/**"]}]'`);
  return options;
}

/** The fast check: what a few rules report on the pinned projects, next to the record and the verdicts. Writes no record. */
async function checkRules(flags: Flags): Promise<number> {
  const names = [...new Set((flags.operands[0] ?? '').split(',').filter((name) => name !== '').map(benchRuleId))];
  if (names.length === 0) throw new UsageError('name a rule: bun run bench:precision rule <plugin>/<rule>[,...] [--all] [--options <json>]');
  const options = ruleOptions(flags);
  if (options.length > 0 && names.length > 1) throw new UsageError('--options are those of one rule; check the rules one at a time');
  const selection: RuleSelection = { rules: names, options };
  const rules = await loadSelectedRules(REPO_ROOT, selection);
  const manifest = readPrecisionManifest(MANIFEST);
  const triage = readTriage(TRIAGE);
  const record = readRecord();
  const known = knownFindings(names, manifest, record, triage);
  const full = flags.switches.has('--all') || known.unknown.length > 0;
  if (full && !flags.switches.has('--all')) console.log(`Neither the record nor a verdict names a finding of ${known.unknown.join(', ')}, so every file is linted.`);
  const wanted = full ? null : new Set(known.places.map((l) => `${l.project}/${l.path}`));
  const projects = full ? manifest : manifest.filter((p) => known.places.some((l) => l.project === p.repo));
  if ((await fetchAll(projects)).length > 0) {
    console.error('A project that is not there would look like one where the rules went quiet; run the check again.');
    return 1;
  }
  const chosen = chooseFiles(projects, wanted);
  const results = await lintHere(chosen, selection, rules);
  const { linted, knownUnparsed, problems } = checkCoverage({ results, chosen, full, before: known.before, record });
  const run: RuleCheckRun = {
    rules: names,
    options,
    complete: full && problems.length === 0,
    projects: Object.fromEntries(projects.map((p) => [p.repo, { commit: p.commit }])),
    findings: findingsOfResults(results),
  };
  mkdirSync(OUT, { recursive: true });
  writeFileSync(RULE_CHECK, `${JSON.stringify(run, null, 2)}\n`);

  const textOf = (l: Location): string => {
    const project = manifest.find((p) => p.repo === l.project);
    return project === undefined ? '' : fetchedLine(CACHE, project, l);
  };
  if (knownUnparsed > 0) console.log(`Files that do not parse, as the record says: ${knownUnparsed}.`);
  console.log(`Linted ${linted} files${full ? '' : ' where a finding is known; --all lints every file and shows new findings elsewhere'}.`);
  console.log(renderRuleCheck({ run, recorded: new Set(Object.keys(record?.baseline.rules ?? {})), before: known.before, verdicts: verdictsByKey(triage), textOf }).join('\n'));
  console.log(`\nEvery finding is in ${join('bench', 'out', 'precision', 'rule.json')}.`);
  if (problems.length > 0) console.error(renderProblems(problems).join('\n'));
  return problems.length === 0 ? 0 : 1;
}

/**
 * Prints the findings that are sampled and have no verdict yet: of the
 * committed record, or for a rule it does not hold, of the last fast check.
 */
function sample(flags: Flags): number {
  const record = readRecord();
  if (record === null) {
    console.error('There is no record to sample from; run `bun run bench:precision --update` first.');
    return 1;
  }
  const judged = new Set(readTriage(TRIAGE).map((entry) => entry.key));
  const all = locations(record.findings);
  const pending = (rule: string, from: readonly Location[] = all): Location[] => sampleRule(from.filter((l) => l.rule === rule)).filter((l) => !judged.has(l.key));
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
  const recorded = record.baseline.rules[rule] !== undefined;
  const checked = recorded ? null : readRuleCheck(rule);
  if (!recorded && checked === null) throw new UsageError(`${rule} is not in the record; run \`bun run bench:precision rule ${rule} --all\` first`);
  const projects = readPrecisionManifest(MANIFEST);
  const context = wholeNumber(flags, '--context', 20);
  const left = pending(rule, checked?.findings);
  const items = left.slice(0, wholeNumber(flags, '--limit', Infinity)).map((l) => {
    const project = projectAsRecorded(l.project, projects, checked ?? record.baseline);
    if (project === null) {
      const again = checked === null ? '--update' : `rule ${rule} --all`;
      throw new UsageError(`the findings of ${l.project} are of another commit than the manifest pins; run \`bun run bench:precision ${again}\` first`);
    }
    const file = fetchedFile(CACHE, project, l.path);
    if (!existsSync(file)) throw new UsageError(`${l.project} is not in the cache; run \`bun run bench:precision fetch\` first`);
    const url = `https://github.com/${project.repo}/blob/${project.commit}/${l.path.split('/').map(encodeURIComponent).join('/')}#L${l.line}`;
    return { ...l, commit: project.commit, class: pathClass(l.path), url, excerpt: excerpt(readFileSync(file, 'utf8'), l.line, context) };
  });
  if (flags.switches.has('--json')) console.log(JSON.stringify(items, null, 2));
  else if (left.length === 0) console.log(`Nothing left to judge of ${rule} in ${recorded ? 'the record' : 'its last check on every file'}.`);
  else for (const i of items) console.log(`${i.key}  ${i.rule}  ${i.class}\n${i.project} ${i.path}:${i.line}\n${i.url}\n${i.excerpt}\n`);
  return 0;
}

async function main(): Promise<number> {
  const flags = parseFlags(process.argv.slice(2));
  if (flags.command === 'lint') return lint();
  if (flags.command === 'sample') return sample(flags);
  if (flags.command === 'rule') return checkRules(flags);
  if (flags.command === 'rule-part') return rulePart(flags);
  if (flags.command === 'fetch') return (await fetchAll(readPrecisionManifest(MANIFEST))).length === 0 ? 0 : 1;
  return run(flags);
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error([UsageError, PrecisionManifestError, RuleSelectionError, TriageError].some((known) => error instanceof known) ? (error as Error).message : error);
  process.exitCode = 1;
}
