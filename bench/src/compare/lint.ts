/**
 * Runs the two ESLint plugins over the sources: ours and the community
 * `eslint-plugin-security`. Both get the same parser and the same treatment:
 * rules at their default options, inline config comments ignored. Their reports
 * go through the SARIF formatter our plugin ships, so a finding is matched by
 * the CWE a consumer's SARIF log would carry.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import formatSarif from '@noctcore/eslint-plugin-security/sarif';
import { Linter, type ESLint } from 'eslint';

import { LANGUAGE, loadPlugin } from '../score';
import { readSarif, type SarifInput } from './sarif';
import { CONTAINER_SRC, SOURCE_FILE, type ColumnId, type ToolResult } from './tools';

interface LintSetup {
  readonly column: ColumnId;
  readonly version: string;
  readonly setup: string;
  readonly namespace: string;
  readonly plugin: ESLint.Plugin;
  /** Rule names without their namespace. */
  readonly rules: readonly string[];
}

function versionOf(packageJson: string): string {
  return (JSON.parse(readFileSync(packageJson, 'utf8')) as { version: string }).version;
}

export async function ourSetups(repoRoot: string): Promise<LintSetup[]> {
  const loaded = await loadPlugin('security');
  const base = {
    version: versionOf(join(repoRoot, 'packages', 'eslint-plugin-security', 'package.json')),
    namespace: loaded.namespace,
    plugin: loaded.plugin as unknown as ESLint.Plugin,
  };
  return [
    { ...base, column: 'ours-recommended', setup: 'the recommended preset', rules: [...loaded.recommended].sort() },
    { ...base, column: 'ours', setup: 'every rule, default options', rules: Object.keys(loaded.plugin.rules).sort() },
  ];
}

export async function communitySetups(repoRoot: string): Promise<LintSetup[]> {
  const { default: plugin } = (await import('eslint-plugin-security')) as unknown as { default: ESLint.Plugin };
  return [
    {
      column: 'community',
      version: versionOf(join(repoRoot, 'bench', 'node_modules', 'eslint-plugin-security', 'package.json')),
      setup: 'every rule, default options (all are in its recommended preset)',
      namespace: 'security',
      plugin,
      rules: Object.keys(plugin.rules ?? {}).sort(),
    },
  ];
}

/** Every file ESLint is given, relative to `root` and with `/`. Declarations hold no code to report. */
export function lintedFiles(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && SOURCE_FILE.test(entry.name) && !entry.name.endsWith('.d.ts'))
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort();
}

export function lintSources(setup: LintSetup, root: string): ToolResult {
  const linter = new Linter({ cwd: root });
  const id = (rule: string): string => `${setup.namespace}/${rule}`;
  const config: Linter.Config[] = [
    LANGUAGE,
    {
      files: LANGUAGE.files,
      plugins: { [setup.namespace]: setup.plugin },
      rules: Object.fromEntries(setup.rules.map((rule) => [id(rule), 'error'])),
      linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: 'off' },
    },
  ];
  const files = lintedFiles(root);
  const unparsed: string[] = [];
  const results = files.map((file): ESLint.LintResult => {
    const filePath = join(root, file);
    const messages = linter.verify(readFileSync(filePath, 'utf8'), config, { filename: filePath });
    if (messages.some((message) => message.fatal === true)) unparsed.push(file);
    if (messages.some((message) => message.message.startsWith('No matching configuration'))) throw new Error(`${file} was not linted`);
    // Without a rule id: a parse error, listed above, or a note about an ignored config comment.
    return {
      filePath,
      messages: messages.filter((message) => message.ruleId !== null),
      suppressedMessages: [],
      errorCount: 0,
      fatalErrorCount: 0,
      warningCount: 0,
      fixableErrorCount: 0,
      fixableWarningCount: 0,
      usedDeprecatedRules: [],
    };
  });
  const metas = Object.fromEntries(setup.rules.map((rule) => [id(rule), (setup.plugin.rules?.[rule] as { meta?: { docs?: { cwe?: readonly string[] } } }).meta ?? {}]));
  const log = JSON.parse(formatSarif(results, { cwd: root, rulesMeta: metas } as unknown as ESLint.LintResultData)) as SarifInput;
  return {
    column: setup.column,
    version: setup.version,
    setup: setup.setup,
    // The formatter describes only rules that reported, so the others are named here.
    ...readSarif(log, { root: CONTAINER_SRC, rulesRun: Object.entries(metas).map(([rule, meta]) => ({ id: rule, properties: { tags: meta.docs?.cwe ?? [] } })) }),
    filesRead: files.length,
    unparsed,
  };
}
