import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import plugin from '../../src/index';

// House policy: a preset rule is `error` or `off`, never `warn`. A warning is a
// rule nobody obeys, so this guards every preset the plugin exports.
function severityOf(entry: unknown): unknown {
  return Array.isArray(entry) ? entry[0] : entry;
}

// Rules the preset leaves out on purpose; `src/configs/recommended.ts` says why.
// A new rule must land in the preset or here, so leaving one out is a decision.
// Every rule that needs options (`meta.docs.requiresOptions`) must be here.
const OMITTED_FROM_PRESETS: readonly string[] = [
  'interface-prefix-i',
  'no-template-trim-empty-ternary',
  'no-message-only-throw-assertion',
  'no-sleep-in-unit-tests',
  'no-real-clock-in-unit-tests',
  'typed-mock-over-double-cast',
  'no-dynamic-import-of-static-specifier',
  'no-double-assertion',
  'no-todo-comment',
  'prefer-web-first-page-assertions',
];

type Preset = { name?: string; rules: Record<string, unknown> };
type RuleMeta = { meta?: { docs?: { requiresOptions?: boolean } } };

// The house rules only `strict` turns on; `src/configs/strict.ts` says why.
const STRICT_ONLY: readonly string[] = [
  'noctcore-code-quality/no-bare-date-now',
  'noctcore-code-quality/no-narration-comments',
  'noctcore-code-quality/no-process-exit',
  'noctcore-code-quality/no-vacuous-expect',
  'noctcore-code-quality/prefer-early-return',
];

describe('presets', () => {
  const presets = Object.entries(plugin.configs) as [string, Preset][];
  const recommended = plugin.configs.recommended as Preset;
  const strict = plugin.configs.strict as Preset;

  it('exports at least one preset', () => {
    expect(presets.length).toBeGreaterThan(0);
  });

  it.each(presets)('%s is named after the plugin and the preset', (name, preset) => {
    expect(preset.name).toBe(`noctcore-code-quality/${name}`);
  });

  it.each(presets)('%s ships only error or off', (_name, preset) => {
    const offenders = Object.entries(preset.rules).filter(([, entry]) => {
      const severity = severityOf(entry);
      return severity !== 'error' && severity !== 'off' && severity !== 2 && severity !== 0;
    });
    expect(offenders).toEqual([]);
  });

  it('strict configures or deliberately omits every rule', () => {
    const configured = Object.keys(strict.rules).map((id) => id.slice(id.indexOf('/') + 1));
    const accounted = [...configured, ...OMITTED_FROM_PRESETS].sort();
    expect(accounted).toEqual(Object.keys(plugin.rules).sort());
  });

  it('strict keeps every recommended entry at the same severity', () => {
    expect(strict.rules).toMatchObject(recommended.rules);
  });

  it('recommended leaves out the house rules strict adds', () => {
    expect(Object.keys(recommended.rules).filter((id) => STRICT_ONLY.includes(id))).toEqual([]);
    expect(Object.keys(strict.rules).filter((id) => !(id in recommended.rules)).sort()).toEqual(STRICT_ONLY);
  });

  it('leaves out every rule that needs options', () => {
    const needsOptions = Object.entries(plugin.rules as Record<string, RuleMeta>)
      .filter(([, rule]) => rule.meta?.docs?.requiresOptions === true)
      .map(([id]) => id);
    expect(OMITTED_FROM_PRESETS).toEqual(expect.arrayContaining(needsOptions));
  });
});

describe('tests preset', () => {
  type ScopedPreset = Preset & { files?: string[] };
  const recommended = plugin.configs.recommended as Preset;
  const tests = plugin.configs.tests as ScopedPreset;

  it('is scoped to test files', () => {
    expect(tests.files).toEqual([
      '**/*.{test,spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}',
      '**/__tests__/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}',
    ]);
  });

  it('holds only recommended rules, at the recommended severity', () => {
    expect(recommended.rules).toMatchObject(tests.rules);
  });

  it('holds every test-runner rule recommended turns on, and no comment or process rule', () => {
    expect(Object.keys(tests.rules).sort()).toEqual(
      [
        'noctcore-code-quality/fake-timers-must-be-restored',
        'noctcore-code-quality/no-conditional-expect',
        'noctcore-code-quality/no-focused-tests',
        'noctcore-code-quality/no-real-network-in-unit-tests',
        'noctcore-code-quality/no-swallowed-assertion',
        'noctcore-code-quality/skipped-tests-need-tracking',
      ].sort(),
    );
  });

  it('applies to test files and not to source files when spread as-is', async () => {
    const eslint = new ESLint({ overrideConfigFile: true, overrideConfig: [tests as never] });
    const onTest = (await eslint.calculateConfigForFile('src/clock.test.ts')) as { rules?: object } | undefined;
    const onNested = (await eslint.calculateConfigForFile('src/__tests__/clock.ts')) as { rules?: object } | undefined;
    const onSource = (await eslint.calculateConfigForFile('src/clock.ts')) as { rules?: object } | undefined;
    expect(Object.keys(onTest?.rules ?? {})).toContain('noctcore-code-quality/no-focused-tests');
    expect(Object.keys(onNested?.rules ?? {})).toContain('noctcore-code-quality/no-focused-tests');
    expect(onSource?.rules ?? {}).not.toHaveProperty('noctcore-code-quality/no-focused-tests');
  });
});
