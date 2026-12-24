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
  'cas-where-must-pin-observed-state',
  'create-after-find-needs-unique-mapping',
  'findmany-requires-bound',
  'mutation-entry-must-reach-audit',
  'no-external-io-in-transaction',
  'no-query-in-iteration',
  'no-raw-sql-outside-allowlist',
  'prisma-contains-requires-escaped-input',
  'prisma-write-in-transaction',
  'read-before-lock-in-transaction',
  'restrict-model-writes',
  'soft-deletable-tables-require-deleted-at',
  'tenant-scoped-tables-require-where',
  'tenant-write-must-carry-tenant-id',
];

type Preset = { name?: string; rules: Record<string, unknown> };
type RuleMeta = { meta?: { docs?: { requiresOptions?: boolean } } };

describe('presets', () => {
  const presets = Object.entries(plugin.configs) as [string, Preset][];

  it('exports at least one preset', () => {
    expect(presets.length).toBeGreaterThan(0);
  });

  it.each(presets)('%s is named after the plugin and the preset', (name, preset) => {
    expect(preset.name).toBe(`noctcore-prisma/${name}`);
  });

  it.each(presets)('%s ships only error or off', (_name, preset) => {
    const offenders = Object.entries(preset.rules).filter(([, entry]) => {
      const severity = severityOf(entry);
      return severity !== 'error' && severity !== 'off' && severity !== 2 && severity !== 0;
    });
    expect(offenders).toEqual([]);
  });

  it.each(presets)('%s configures or deliberately omits every rule', (_name, preset) => {
    const configured = Object.keys(preset.rules).map((id) => id.slice(id.indexOf('/') + 1));
    const accounted = [...configured, ...OMITTED_FROM_PRESETS].sort();
    expect(accounted).toEqual(Object.keys(plugin.rules).sort());
  });

  it('leaves out every rule that needs options', () => {
    const needsOptions = Object.entries(plugin.rules as Record<string, RuleMeta>)
      .filter(([, rule]) => rule.meta?.docs?.requiresOptions === true)
      .map(([id]) => id);
    expect(OMITTED_FROM_PRESETS).toEqual(expect.arrayContaining(needsOptions));
  });
});
