/**
 * Every plugin's `recommended` preset as one flat config, with each rule
 * wrapped so the run sees what ESLint alone does not say: how long a rule
 * took, and which rule threw.
 *
 * ESLint gives up on a file when a rule throws. Here the rule that threw goes
 * quiet for the rest of that file and the others carry on, so one crash costs
 * one rule on one file and is recorded with both names.
 */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import tsParser from '@typescript-eslint/parser';
import type { Linter, Rule } from 'eslint';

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

/** Builds the config from loaded plugins. Inline config comments in the linted code are ignored. */
export function precisionRules(plugins: readonly LoadedPlugin[]): PrecisionRules {
  const monitor = new RuleMonitor();
  const rules = plugins.flatMap((p) => [...p.recommended].map((name) => `${p.short}/${name}`)).sort();
  const monitored = Object.fromEntries(
    plugins.map((p) => [
      p.namespace,
      {
        rules: Object.fromEntries(
          [...p.recommended].map((name) => [name, monitorRule(`${p.short}/${name}`, p.plugin.rules[name] as unknown as Rule.RuleModule, monitor)]),
        ),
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
      rules: Object.fromEntries(rules.map((rule) => [eslintRuleId(rule), 'error'])),
    },
  ];
  return { config, monitor, rules, notMeasured: plugins.filter((p) => p.recommended.size === 0).map((p) => p.short) };
}

export async function loadPrecisionRules(repoRoot: string): Promise<PrecisionRules> {
  return precisionRules(await Promise.all(pluginNames(repoRoot).map(loadPlugin)));
}

