/**
 * Lints one fetched project with every plugin's `recommended` preset.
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
import { fetchedFile, pathInside, projectFolder, readIndex, type SkipCounts } from './fetch';
import { pathClass, sourceLines } from './files';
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

/**
 * The key of a finding: project, rule, path and the trimmed text of the
 * reported line, plus which of the equal ones it is. The line number is not
 * part of it, so code moving down a file keeps its verdicts, and an edit to the
 * line ends them.
 */
export function findingKeys(repo: string, path: string, lines: readonly string[], reports: readonly { readonly rule: string; readonly line: number }[]): string[] {
  const seen = new Map<string, number>();
  return reports.map(({ rule, line }) => {
    const identity = JSON.stringify([repo, rule, path, (lines[line - 1] ?? '').trim()]);
    const occurrence = seen.get(identity) ?? 0;
    seen.set(identity, occurrence + 1);
    return createHash('sha256').update(`${identity}#${occurrence}`).digest('hex').slice(0, 16);
  });
}

/** Writes the project under its real names, with a `.git` folder that marks its root for the rules that look for one. */
function materialize(project: PrecisionProject, cacheRoot: string, target: string, files: readonly string[]): void {
  mkdirSync(join(target, '.git'), { recursive: true });
  for (const path of files) {
    const file = pathInside(target, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, readFileSync(fetchedFile(cacheRoot, project, path)));
  }
}

/** Lints one project from the cache, or returns null when it was not fetched. `scratch` is emptied of the project afterwards. */
export function lintProject(project: PrecisionProject, cacheRoot: string, scratch: string, rules: PrecisionRules): ProjectResult | null {
  const index = readIndex(cacheRoot, project);
  if (index === null) return null;
  const cwd = join(scratch, projectFolder(project.repo));
  const parseFailures: FileProblem[] = [];
  const crashes: RuleCrash[] = [];
  const findings: Finding[] = [];
  let lineCount = 0;
  let productionLines = 0;
  try {
    materialize(project, cacheRoot, cwd, [...index.sources, ...index.manifests]);
    const linter = new Linter({ cwd });
    for (const path of index.sources) {
      const filename = pathInside(cwd, path);
      const source = readFileSync(filename, 'utf8');
      const lines = sourceLines(source);
      rules.monitor.start();
      const messages = linter.verify(source, rules.config, { filename });
      // Only a fatal message is a parse failure: with inline config off, ESLint also
      // sends a message without a rule id for every config comment it ignored.
      const fatal = messages.find((m) => m.fatal === true);
      if (fatal !== undefined) {
        parseFailures.push({ path, message: `${fatal.line}: ${fatal.message}` });
        continue;
      }
      const count = lines.at(-1) === '' ? lines.length - 1 : lines.length;
      lineCount += count;
      if (pathClass(path) === 'production') productionLines += count;
      const crashed = rules.monitor.crashes();
      for (const [rule, message] of crashed) crashes.push({ rule, path, message });
      const reports = messages.flatMap((m) => (m.ruleId === null ? [] : [{ rule: benchRuleId(m.ruleId), line: m.line, message: m.message }]))
        // What a rule reported before it threw is not its verdict on the file.
        .filter((report) => !crashed.has(report.rule));
      const keys = findingKeys(project.repo, path, lines, reports);
      for (const [i, report] of reports.entries()) findings.push({ key: keys[i] ?? '', rule: report.rule, path, line: report.line, message: report.message });
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
  return {
    repo: project.repo,
    commit: project.commit,
    files: index.sources.length,
    lines: lineCount,
    productionLines,
    skipped: index.skipped,
    parseFailures,
    crashes,
    findings,
  };
}
