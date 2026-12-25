/**
 * Every plugin's `recommended` preset, or a few named rules, as one flat
 * config, with each rule wrapped so the run sees what ESLint alone does not say: how long a rule
 * took, and which rule threw.
 *
 * ESLint gives up on a file when a rule throws. Here the rule that threw goes
 * quiet for the rest of that file and the others carry on, so one crash costs
 * one rule on one file and is recorded with both names.
 */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import tsParser from '@typescript-eslint/parser';
import { Linter, type Rule } from 'eslint';

import { eslintRuleId, loadPlugin, type LoadedPlugin } from '../score';
import { isSourceName } from './files';

const PLUGIN_PREFIX = 'eslint-plugin-';
const MESSAGE_LIMIT = 200;

/** Records time and crashes per rule (bench ids, `security/no-shell-interpolation`). */
export class RuleMonitor {
  readonly milliseconds = new Map<string, number>();
  private crashed = new Map<string, string>();

  /** Starts a file, with every rule on again. */
  start(): void {
    this.crashed = new Map();
  }

  /** The rules that threw since {@link start}, with the first line of each error. */
  crashes(): ReadonlyMap<string, string> {
    return this.crashed;
  }

  /** Runs one call into a rule; undefined when the rule threw, now or earlier in this file. */
  run<T>(rule: string, call: () => T): T | undefined {
    if (this.crashed.has(rule)) return undefined;
    const start = performance.now();
    try {
      return call();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.crashed.set(rule, (message.split('\n')[0] ?? '').slice(0, MESSAGE_LIMIT));
      return undefined;
    } finally {
      this.milliseconds.set(rule, (this.milliseconds.get(rule) ?? 0) + performance.now() - start);
    }
  }
}

/** The same rule, with `create` and every visitor it returns run through the monitor. */
export function monitorRule(id: string, rule: Rule.RuleModule, monitor: RuleMonitor): Rule.RuleModule {
  return {
    ...rule,
    create(context) {
      const listeners = monitor.run(id, () => rule.create(context)) ?? {};
      return Object.fromEntries(
        Object.entries(listeners).map(([selector, listener]) => [
          selector,
          (...args: unknown[]): void => {
            monitor.run(id, () => (listener as (...a: unknown[]) => void)(...args));
          },
        ]),
      );
    },
  };
}

export interface PrecisionRules {
  readonly config: Linter.Config[];
  readonly monitor: RuleMonitor;
  /** The measured rules: every one a `recommended` preset turns on, sorted. */
  readonly rules: readonly string[];
  /** Plugins whose `recommended` preset turns nothing on, so the run says nothing about them. */
  readonly notMeasured: readonly string[];
}

/** The short names of the workspace's plugins. */
export function pluginNames(repoRoot: string): string[] {
  return readdirSync(join(repoRoot, 'packages'))
    .filter((name) => name.startsWith(PLUGIN_PREFIX))
    .map((name) => name.slice(PLUGIN_PREFIX.length))
    .sort();
}

/** Rules to lint with instead of the presets, in a preset or not. */
export interface RuleSelection {
  /** Bench ids. */
  readonly rules: readonly string[];
  /** What follows the severity in a config, the same for each of the rules. */
  readonly options: readonly unknown[];
}

/** Builds the config from loaded plugins: their presets, or only the selected rules. Inline config comments in the linted code are ignored. */
export function precisionRules(plugins: readonly LoadedPlugin[], selection: RuleSelection | null = null): PrecisionRules {
  const monitor = new RuleMonitor();
  const names = (p: LoadedPlugin): string[] =>
    selection === null ? [...p.recommended] : selection.rules.filter((rule) => rule.startsWith(`${p.short}/`)).map((rule) => rule.slice(p.short.length + 1));
  const rules = plugins.flatMap((p) => names(p).map((name) => `${p.short}/${name}`)).sort();
  const monitored = Object.fromEntries(
    plugins.map((p) => [
      p.namespace,
      {
        rules: Object.fromEntries(names(p).map((name) => [name, monitorRule(`${p.short}/${name}`, p.plugin.rules[name] as unknown as Rule.RuleModule, monitor)])),
      },
    ]),
  );
  const config: Linter.Config[] = [
    {
      // ESLint takes a predicate here, which its types leave out. A glob would miss `run.JS`.
      files: [isSourceName as unknown as string],
      languageOptions: {
        parser: tsParser,
        ecmaVersion: 'latest',
        sourceType: 'module',
        parserOptions: { ecmaFeatures: { jsx: true } },
      },
      linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: 'off' },
      plugins: monitored,
      rules: Object.fromEntries(rules.map((rule) => [eslintRuleId(rule), ['error', ...(selection?.options ?? [])]])),
    },
  ];
  return { config, monitor, rules, notMeasured: plugins.filter((p) => names(p).length === 0).map((p) => p.short) };
}

export async function loadPrecisionRules(repoRoot: string): Promise<PrecisionRules> {
  return precisionRules(await Promise.all(pluginNames(repoRoot).map(loadPlugin)));
}

/** A rule or its options that cannot be linted with, told in one line. */
export class RuleSelectionError extends Error {}

/** The config of a few rules. Checks their names and options first, so a mistake is told before thousands of files are linted. */
export async function loadSelectedRules(repoRoot: string, selection: RuleSelection): Promise<PrecisionRules> {
  const known = pluginNames(repoRoot);
  const shorts = [...new Set(selection.rules.map((rule) => rule.split('/')[0] ?? ''))];
  const unknown = shorts.filter((short) => !known.includes(short));
  if (unknown.length > 0) throw new RuleSelectionError(`no plugin called ${unknown.join(', ')}; rules are named <plugin>/<rule>, with a plugin of ${known.join(', ')}`);
  const plugins = await Promise.all(shorts.map(loadPlugin));
  const missing = selection.rules.filter((rule) => !plugins.some((p) => rule.startsWith(`${p.short}/`) && Object.hasOwn(p.plugin.rules, rule.slice(p.short.length + 1))));
  if (missing.length > 0) throw new RuleSelectionError(`no rule called ${missing.join(', ')} in the built plugins; run \`bun run build\` after adding one`);
  const rules = precisionRules(plugins, selection);
  try {
    new Linter().verify('', rules.config, { filename: 'options.ts' });
  } catch (error) {
    throw new RuleSelectionError(error instanceof Error ? error.message : String(error), { cause: error });
  }
  return rules;
}
