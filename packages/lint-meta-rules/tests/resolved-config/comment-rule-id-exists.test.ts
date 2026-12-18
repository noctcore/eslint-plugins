import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, test } from 'bun:test';

import { createCommentRuleIdExistsRule } from '../../src/resolved-config';
import { createFixture } from '../test-utils/diskFixture';

/** A flat config registering `plugins` (prefix to rule names) the way a real config does. */
function configSource(plugins: Record<string, string[]>): string {
  const entries = Object.entries(plugins)
    .map(([prefix, rules]) => `${JSON.stringify(prefix)}: { rules: { ${rules.map((r) => `${JSON.stringify(r)}: {}`).join(', ')} } }`)
    .join(', ');
  return `export default [{ plugins: { ${entries} } }];\n`;
}

const CONFIG = configSource({ quality: ['no-bare-date-now'], repo: ['route-requires-head'] });

async function violationsFor(files: Record<string, string>, options = {}) {
  const fixture = createFixture({ 'eslint.config.mjs': CONFIG, ...files });
  const rule = createCommentRuleIdExistsRule({ configGlobs: ['eslint.config.mjs'], sourceGlobs: ['src/**/*.ts', 'src/**/*.tsx'], ...options });
  return (await rule.runAsync?.(fixture.context())) ?? [];
}

describe('comment-rule-id-exists', () => {
  test('reports a rule id in a comment that its plugin does not have, with the line', async () => {
    const violations = await violationsFor({
      'src/clock.ts': ['export const a = 1;', '// Enforced by the `repo/no-bare-date-now` rule.', 'export const b = 2;', ''].join('\n'),
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]?.rule).toBe('comment-rule-id-exists');
    expect(violations[0]?.file).toBe('src/clock.ts');
    expect(violations[0]?.message).toMatch(/^Line 2: .*`repo\/no-bare-date-now`/u);
  });

  test('reads block and JSDoc comment lines, and a rule nobody wrote', async () => {
    const violations = await violationsFor({
      'src/a.ts': '/**\n * deserves a `repo/restrict-seal-mint` rule\n */\nexport {};\n',
      'src/b.tsx': '/* see `quality/no-such-rule` */\nexport {};\n',
    });
    expect(violations).toHaveLength(2);
  });

  test('passes a rule that exists, and the same name in code', async () => {
    const violations = await violationsFor({
      'src/a.ts': ['// `quality/no-bare-date-now` bans it, and `repo/route-requires-head` too.', 'const text = `repo/no-bare-date-now`;', 'export { text };', ''].join('\n'),
    });
    expect(violations).toEqual([]);
  });

  test('does not judge a prefix that no config registers, such as a path', async () => {
    const violations = await violationsFor({ 'src/a.ts': '// See `apps/web` and `docs/rules` and `lodash/fp`.\nexport {};\n' });
    expect(violations).toEqual([]);
  });

  test('takes plugin rule names from the plugins option as well', async () => {
    const violations = await violationsFor(
      { 'src/a.ts': '// `extra/known` and `extra/unknown`\nexport {};\n' },
      { plugins: { extra: ['known'] } },
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]?.message).toContain('`extra/unknown`');
  });

  test('works with the plugins option alone, loading no config', async () => {
    const fixture = createFixture({ 'src/a.ts': '// `extra/nope`\nexport {};\n' });
    const rule = createCommentRuleIdExistsRule({ configGlobs: [], plugins: { extra: ['known'] }, sourceGlobs: ['src/**/*.ts'] });
    expect(await rule.runAsync?.(fixture.context())).toHaveLength(1);
  });

  test('matches the longest registered prefix, so a scoped plugin is judged', async () => {
    const files = { 'eslint.config.mjs': configSource({ '@next/next': ['no-img-element'], repo: ['a'] }) };
    const violations = await violationsFor({
      ...files,
      'src/a.ts': '// `@next/next/no-such-rule` and `@next/next/no-img-element` and `@next/foo/bar` and `repo/a/b`.\nexport {};\n',
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]?.message).toContain('`@next/next/no-such-rule`');
  });

  test('never imports a config under a skipped directory, and rejects globs that leave the repo', async () => {
    const fixture = createFixture({
      'eslint.config.mjs': CONFIG,
      'node_modules/pkg/eslint.config.mjs': "throw new Error('executed');\n",
      'src/a.ts': '// `repo/nope`\nexport {};\n',
    });
    const rule = createCommentRuleIdExistsRule({ configGlobs: ['**/eslint.config.mjs'], sourceGlobs: ['src/**/*.ts'] });
    const violations = (await rule.runAsync?.(fixture.context())) ?? [];
    expect(violations.map((v) => v.file)).toEqual(['src/a.ts']);

    expect(() => createCommentRuleIdExistsRule({ configGlobs: ['../outside/eslint.config.mjs'] })).toThrow(/\.\./u);
    expect(() => createCommentRuleIdExistsRule({ configGlobs: ['/etc/eslint.config.mjs'] })).toThrow(/relative/u);
    expect(() => createCommentRuleIdExistsRule({ sourceGlobs: ['a/../../b/*.ts'] })).toThrow(/\.\./u);
  });

  test('never imports a file outside the repo, by brace pattern or through a symlinked directory', async () => {
    const outside = mkdtempSync(path.join(tmpdir(), 'outside-'));
    afterAll(() => rmSync(outside, { recursive: true, force: true }));
    const marker = path.join(outside, 'executed.txt');
    writeFileSync(path.join(outside, 'eslint.config.mjs'), `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'x'); export default [];\n`);

    const fixture = createFixture({ 'eslint.config.mjs': CONFIG, 'src/a.ts': '// `repo/nope`\nexport {};\n' });
    symlinkSync(outside, path.join(fixture.root, 'linked'));
    const sibling = path.basename(outside);
    mkdirSync(path.join(fixture.root, 'x'), { recursive: true });

    for (const pattern of [`{..,nope}/${sibling}/eslint.config.mjs`, 'linked/eslint.config.mjs']) {
      const rule = createCommentRuleIdExistsRule({ configGlobs: ['eslint.config.mjs', pattern], sourceGlobs: ['src/**/*.ts', 'linked/*.mjs'] });
      const violations = (await rule.runAsync?.(fixture.context())) ?? [];
      expect(violations.map((v) => v.file)).toEqual(['src/a.ts']);
    }
    expect(await Bun.file(marker).exists()).toBe(false);
  });

  test('a file path under a registered prefix is not a rule id', async () => {
    const violations = await violationsFor(
      { 'src/a.ts': '// see `vitest/config.ts` and `vitest/config`.tsx and `vitest/nope`\nexport {};\n' },
      { plugins: { vitest: ['expect-expect'] } },
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]?.message).toContain('`vitest/nope`');
  });

  test('is inert with no configGlobs and no plugins', async () => {
    const fixture = createFixture({ 'src/a.ts': '// `extra/nope`\nexport {};\n' });
    expect(await createCommentRuleIdExistsRule().runAsync?.(fixture.context())).toEqual([]);
  });

  test('fails closed when no config registers a plugin, or one cannot be loaded', async () => {
    const empty = createFixture({ 'eslint.config.mjs': 'export default [];\n', 'src/a.ts': '// `repo/x`\nexport {};\n' });
    const rule = createCommentRuleIdExistsRule({ configGlobs: ['eslint.config.mjs'], sourceGlobs: ['src/**/*.ts'] });
    const none = (await rule.runAsync?.(empty.context())) ?? [];
    expect(none).toHaveLength(1);
    expect(none[0]?.message).toMatch(/No plugin is registered/u);

    const broken = createFixture({ 'eslint.config.mjs': 'export default [ ;\n' });
    const failed = (await rule.runAsync?.(broken.context())) ?? [];
    expect(failed).toHaveLength(1);
    expect(failed[0]?.message).toMatch(/Could not load the ESLint config/u);
  });
});
