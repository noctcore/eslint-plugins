import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
import { Linter, type SourceCode } from 'eslint';
import { describe, expect, it } from 'vitest';

import { requirePathContainmentRule } from '../../src/rules/require-path-containment';

/*
 * Every read of a module-level binding (`cfg`) that reaches a path call asks what the binding was
 * filled from, and that used to filter all of the binding's references each time. With many
 * handlers reading one binding the file cost grew with the square of its reads. Parsing is linear
 * and, at sizes a test can afford, large enough to hide that, so each sample lints a file that is
 * already parsed: the samples time the rule, not the parser.
 *
 * Reusing a parsed file also reuses its scope manager, so a cache keyed by binding is warm after the
 * first run and the timed samples measure warm runs. The test therefore guards that the work is
 * cached per binding (it fails with the cache removed), not that one cold lint is linear: a cache
 * keyed per read would pass it. Parsing inside each sample instead does not catch the uncached
 * code either, because parsing hides the quadratic term at these sizes.
 *
 * The module-scope name lookups (`findVariable`) on the same path are guarded at the unit level in
 * `@noctcore/eslint-utils` (tests/scope.test.ts): at sizes a rule-level test can afford, the rule's
 * own linear work hides their quadratic term.
 */
describe('require-path-containment: a shared module-level binding stays linear', () => {
  const linter = new Linter({ configType: 'flat' });
  const config = [
    {
      plugins: { s: { rules: { 'require-path-containment': requirePathContainmentRule } } },
      rules: { 's/require-path-containment': 'error' },
    },
  ];
  const reads = Array.from({ length: 30 }, (_, key) => `cfg.k${String(key)}`).join(', ');

  /** A module of `count` handlers that all read one opaque module-level `cfg`, parsed once. */
  const parsed = (count: number): SourceCode => {
    const handlers: string[] = [];
    for (let index = 0; index < count; index += 1) {
      handlers.push(
        `export function h${String(index)}(req) { const full = path.resolve(cfg.root, req.query.f); const tmp = path.join(${reads}); const rel = path.relative(cfg.root, full); if (rel.startsWith('..') || path.isAbsolute(rel)) return; fs.readFileSync(full); }`,
      );
    }
    const code = `import fs from 'node:fs';\nimport path from 'node:path';\nconst cfg = loadConfig();\n${handlers.join('\n')}`;
    expect(linter.verify(code, config as never)).toHaveLength(0);
    return linter.getSourceCode();
  };

  it('scales near-linearly when many handlers share an opaque module-level binding', () => {
    expectLinearScaling(parsed(200), parsed(1600), (sourceCode) => {
      expect(linter.verify(sourceCode, config as never)).toHaveLength(0);
    });
  }, 60_000);
});
