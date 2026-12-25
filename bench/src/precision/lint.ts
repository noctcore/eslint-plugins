/**
 * Lints one fetched project, or some of its files, with the given rules.
 *
 * The files are copied under their real names into a scratch folder first (in
 * the container, an in-memory one): some rules look past the linted file, at a
 * helper it imports or at the nearest `package.json`, and would report
 * differently if those were missing. Everything fetched is read as text;
 * nothing is installed, imported or run.
 *
 * Findings are identified by {@link findingKeys}, never by their text: no
 * source line leaves this module.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { Linter } from 'eslint';

import { benchRuleId } from '../score';
import { fetchedFile, pathInside, projectFolder, readIndex, type ProjectIndex, type SkipCounts } from './fetch';
import { pathClass, printable, sourceLines } from './files';
import type { PrecisionProject } from './manifest';
import type { PrecisionRules } from './rules';

export interface Finding {
  readonly key: string;
  readonly rule: string;
  readonly path: string;
  readonly line: number;
  readonly message: string;
}

export interface FileProblem {
  readonly path: string;
  readonly message: string;
}

export interface RuleCrash extends FileProblem {
  readonly rule: string;
}

export interface ProjectResult {
  readonly repo: string;
  readonly commit: string;
  readonly files: number;
  /** Lines of the files that parse: the ones a rule had a chance to report. */
  readonly lines: number;
  /** Those outside tests, scripts, stories and tool configuration. */
  readonly productionLines: number;
  readonly skipped: SkipCounts;
  readonly parseFailures: readonly FileProblem[];
  readonly crashes: readonly RuleCrash[];
  readonly findings: readonly Finding[];
}

/** Where a rule reported: ESLint's line and column, both from 1. */
export interface ReportPlace {
  readonly rule: string;
  readonly line: number;
  readonly column: number;
}

/**
 * The key of a finding: project, rule, path, the trimmed text of the reported
 * line, which of the file's equal lines it is and of how many, and the column
 * within that text. The line number is not part of it, so code moving down a
 * file keeps its verdicts, and an edit to the line ends them.
 *
 * Everything in it is read from the file, not from the rule's other reports:
 * otherwise a rule that stops reporting one of two equal lines would hand that
 * line's verdict to the other. The number of equal lines is there because one
 * more or one less in a later commit would shift them in the same way.
 */
export function findingKeys(repo: string, path: string, lines: readonly string[], reports: readonly ReportPlace[]): string[] {
  const texts = lines.map((text) => text.trim());
  const equal = new Map<string, number>();
  const positions = texts.map((text) => {
    const position = equal.get(text) ?? 0;
    equal.set(text, position + 1);
    return position;
  });
  const seen = new Map<string, number>();
  return reports.map(({ rule, line, column }) => {
    const text = texts[line - 1] ?? '';
    const indent = (lines[line - 1] ?? '').indexOf(text);
    const identity = JSON.stringify([repo, rule, path, text, positions[line - 1] ?? 0, equal.get(text) ?? 0, column - 1 - indent]);
    // Only reports of one rule at the very same place are left to be told apart by their order.
    const repeat = seen.get(identity) ?? 0;
    seen.set(identity, repeat + 1);
    return createHash('sha256').update(`${identity}#${repeat}`).digest('hex').slice(0, 16);
  });
}

/** How ESLint words the one message without a rule id that says nothing is wrong: a config comment it ignored. */
const IGNORED_COMMENT = /has no effect because you have 'noInlineConfig' setting/u;

/** Writes a fetched project under its real names below `scratch`, with a `.git` folder that marks its root for the rules that look for one. Returns its folder. */
export function materialize(project: PrecisionProject, cacheRoot: string, scratch: string, index: ProjectIndex): string {
  const target = join(scratch, projectFolder(project.repo));
  mkdirSync(join(target, '.git'), { recursive: true });
  for (const path of [...index.sources, ...index.manifests]) {
    const file = pathInside(target, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, readFileSync(fetchedFile(cacheRoot, project, path)));
  }
  return target;
}

/** What linting some files of a project says. */
export type FilesResult = Pick<ProjectResult, 'repo' | 'files' | 'lines' | 'productionLines' | 'parseFailures' | 'crashes' | 'findings'>;

/** Lints files of a project that {@link materialize} wrote to `cwd`. */
export function lintFiles(repo: string, cwd: string, paths: readonly string[], rules: PrecisionRules): FilesResult {
  const parseFailures: FileProblem[] = [];
  const crashes: RuleCrash[] = [];
  const findings: Finding[] = [];
  let lineCount = 0;
  let productionLines = 0;
  const linter = new Linter({ cwd });
  for (const path of paths) {
    const filename = pathInside(cwd, path);
    const source = readFileSync(filename, 'utf8');
    const lines = sourceLines(source);
    rules.monitor.start();
    const messages = linter.verify(source, rules.config, { filename });
    // Only a fatal message is a parse failure: with inline config off, ESLint also
    // sends a message without a rule id for every config comment it ignored.
    const fatal = messages.find((m) => m.fatal === true);
    if (fatal !== undefined) {
      parseFailures.push({ path, message: printable(`${fatal.line}: ${fatal.message}`) });
      continue;
    }
    // Any other message without a rule id, such as "No matching configuration found", means that no rule ran.
    const unlinted = messages.find((m) => m.ruleId === null && !IGNORED_COMMENT.test(m.message));
    if (unlinted !== undefined) throw new Error(`${repo}/${path} was not linted: ${printable(unlinted.message)}`);
    const count = lines.at(-1) === '' ? lines.length - 1 : lines.length;
    lineCount += count;
    if (pathClass(path) === 'production') productionLines += count;
    const crashed = rules.monitor.crashes();
    for (const [rule, message] of crashed) crashes.push({ rule, path, message: printable(message) });
    const reports = messages.flatMap((m) => (m.ruleId === null ? [] : [{ rule: benchRuleId(m.ruleId), line: m.line, column: m.column, message: m.message }]))
      // What a rule reported before it threw is not its verdict on the file.
      .filter((report) => !crashed.has(report.rule));
    const keys = findingKeys(repo, path, lines, reports);
    for (const [i, report] of reports.entries()) findings.push({ key: keys[i] ?? '', rule: report.rule, path, line: report.line, message: report.message });
  }
  return { repo, files: paths.length, lines: lineCount, productionLines, parseFailures, crashes, findings };
}

/** Lints one project from the cache, or returns null when it was not fetched. `scratch` is emptied of the project afterwards. */
export function lintProject(project: PrecisionProject, cacheRoot: string, scratch: string, rules: PrecisionRules): ProjectResult | null {
  const index = readIndex(cacheRoot, project);
  if (index === null) return null;
  try {
    const cwd = materialize(project, cacheRoot, scratch, index);
    return { ...lintFiles(project.repo, cwd, index.sources, rules), commit: project.commit, skipped: index.skipped };
  } finally {
    rmSync(join(scratch, projectFolder(project.repo)), { recursive: true, force: true });
  }
}
