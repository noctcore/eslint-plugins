import { spawnSync } from 'node:child_process';

import { symlinkSync } from 'node:fs';
import { join } from 'node:path';

import type { IMetaCtx } from '@noctcore/harness';
import { describe, expect, test } from 'bun:test';

import { createDocsCitedPathsExistRule } from '../../src/rules/docs-cited-paths-exist';
import { citedPaths, pathFromSpan } from '../../src/rules/docs-cited-paths-exist';
import { createFixture } from '../test-utils/diskFixture';

const PAGE = 'docs/guide/ci.md';

/** The disk ctx with a real `exec`, so `git check-ignore` runs against the fixture. */
function realExec(ctx: IMetaCtx): IMetaCtx {
  return {
    ...ctx,
    exec(cmd) {
      const result = spawnSync(cmd, { cwd: ctx.root, shell: true, encoding: 'utf8' });
      return { code: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
    },
  };
}

function repo(page: string, extra: Record<string, string> = {}) {
  const fixture = createFixture({
    'apps/api/src/main.ts': 'export {};\n',
    'tools/cli/index.ts': 'export {};\n',
    [PAGE]: page,
    ...extra,
  });
  return fixture;
}

const rule = createDocsCitedPathsExistRule({ docGlobs: ['docs/**/*.md', 'runbooks/*.md'] });
const run = (fixture: ReturnType<typeof repo>) => rule.run?.(realExec(fixture.context())) ?? [];

describe('docs-cited-paths-exist', () => {
  test('reports a cited path that is gone, with its line and the text it cited', () => {
    const violations = run(repo('# CI\n\nRun it through `tools/cli/main.ts`.\n'));
    expect(violations).toHaveLength(1);
    expect(violations[0]?.rule).toBe('docs-cited-paths-exist');
    expect(violations[0]?.file).toBe(PAGE);
    expect(violations[0]?.message).toMatch(/^Line 3: `tools\/cli\/main\.ts` does not exist/u);
  });

  test('reports a moved directory and reads every configured glob', () => {
    const fixture = repo('See `apps/api/src/modules/auth/`.\n', { 'runbooks/rotate.md': 'Edit `apps/api/src/gone.ts:12`.\n' });
    expect(run(fixture).map((v) => v.file).sort()).toEqual([PAGE, 'runbooks/rotate.md']);
  });

  test('passes a path that exists, with a line suffix, a fragment or a trailing slash', () => {
    const page = 'See `apps/api/src/main.ts:42`, `apps/api/src/main.ts#boot` and `apps/api/src/`.\n';
    expect(run(repo(page))).toEqual([]);
  });

  test('skips a line carrying the history marker, in markdown and in MDX form', () => {
    const page = 'Moved from `apps/api/old.ts` <!-- history -->\n\nAnd from `apps/api/older.ts` {/* history */}\n';
    expect(run(repo(page))).toEqual([]);
  });

  test('the marker word is an option', () => {
    const custom = createDocsCitedPathsExistRule({ docGlobs: ['docs/**/*.md'], historyMarker: 'removed' });
    const fixture = repo('Was `apps/api/old.ts` <!-- removed -->\n\nWas `apps/api/older.ts` <!-- history -->\n');
    const violations = custom.run?.(realExec(fixture.context())) ?? [];
    expect(violations).toHaveLength(1);
    expect(violations[0]?.message).toContain('older.ts');
  });

  test('skips globs, placeholders, fences, relative paths and tokens that are not repo paths', () => {
    const page = [
      '`apps/*/README.md` `docs/<name>.md` `apps/{a,b}/x.ts` `apps/web/...` `$ROOT/apps/x.ts`',
      '`src/main/index.ts` `./apps/gone.ts` `pnpm --filter pkg test` `apps/gone.ts and more`',
      '`@scope/pkg` `apps` `https://example.com/apps/gone.ts`',
      '',
      '```text',
      'apps/api/src/gone.ts',
      '`apps/api/src/gone.ts`',
      '```',
      '',
    ].join('\n');
    expect(run(repo(page))).toEqual([]);
  });

  test('skips a path git ignores, directory patterns included, and reports one it does not', () => {
    const fixture = repo('Output: `apps/web/dist`, `apps/api/coverage/`, and `apps/api/lost.txt`.\n', {
      '.gitignore': 'dist/\ncoverage/\n',
    });
    spawnSync('git', ['init', '--quiet'], { cwd: fixture.root });
    const violations = run(fixture);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.message).toContain('`apps/api/lost.txt` does not exist');
  });

  test('asks git in batches of 25 paths, not once per citation', () => {
    const fixture = repo(`${Array.from({ length: 30 }, (_, i) => `\`apps/web/dist/f${String(i)}.js\``).join(' ')} and \`apps/api/lost.txt\`\n`, {
      '.gitignore': 'dist/\n',
    });
    spawnSync('git', ['init', '--quiet'], { cwd: fixture.root });
    const calls: string[] = [];
    const real = realExec(fixture.context());
    const counting: IMetaCtx = { ...real, exec: (cmd) => { calls.push(cmd); return real.exec(cmd); } };
    const violations = rule.run?.(counting) ?? [];
    expect(violations).toHaveLength(1);
    // 31 distinct missing paths, 25 to a call: two calls, not 31.
    expect(calls.filter((cmd) => cmd.startsWith('git check-ignore'))).toHaveLength(2);
  });

  test('one path git refuses (beyond a symlink) does not hide the build outputs beside it', () => {
    const fixture = repo('`apps/web/dist/a.js` `apps/link/dist/b.js` `apps/web/build/c.js` `apps/api/lost.txt`\n', { '.gitignore': 'dist/\nbuild/\n', 'apps/real/keep.txt': 'x' });
    spawnSync('git', ['init', '--quiet'], { cwd: fixture.root });
    symlinkSync(join(fixture.root, 'apps/real'), join(fixture.root, 'apps/link'));
    const violations = run(fixture);
    expect(violations.map((v) => v.message.match(/`([^`]+)`/u)?.[1]).sort()).toEqual(['apps/api/lost.txt', 'apps/link/dist/b.js']);
  });

  test('outside a work tree it asks git once and skips check-ignore, reporting every missing path', () => {
    const fixture = repo('`apps/web/dist/a.js` and `apps/api/lost.txt`\n');
    const calls: string[] = [];
    const real = realExec(fixture.context());
    const violations = rule.run?.({ ...real, exec: (cmd) => { calls.push(cmd); return real.exec(cmd); } }) ?? [];
    expect(violations).toHaveLength(2);
    expect(calls).toEqual(['git rev-parse --is-inside-work-tree']);
  });

  test('drops a token with a .. segment', () => {
    expect(run(repo('See `docs/../../etc/passwd` and `apps/../gone.ts`.\n'))).toEqual([]);
  });

  test('the top-level directories are an option, and others are not judged', () => {
    const custom = createDocsCitedPathsExistRule({ docGlobs: ['docs/**/*.md'], roots: ['services'] });
    const fixture = repo('`services/api/main.ts` and `apps/gone.ts`\n');
    const violations = custom.run?.(realExec(fixture.context())) ?? [];
    expect(violations).toHaveLength(1);
    expect(violations[0]?.message).toContain('services/api/main.ts');
  });

  test('reads nothing outside the configured globs', () => {
    const fixture = repo('', { 'archive/2026-01-01.md': '`apps/api/gone.ts`\n' });
    expect(run(fixture)).toEqual([]);
  });
});

describe('cited path reading', () => {
  const roots = ['apps', 'docs', '.github'];

  test('takes one concrete repo path from a code span', () => {
    expect(pathFromSpan(' apps/api/src/main.ts:10-20 ', roots)).toBe('apps/api/src/main.ts');
    expect(pathFromSpan('docs/runbooks/', roots)).toBe('docs/runbooks');
    expect(pathFromSpan('.github/workflows/ci.yml', roots)).toBe('.github/workflows/ci.yml');
    expect(pathFromSpan('apps', roots)).toBeNull();
    expect(pathFromSpan('apps/api/*.ts', roots)).toBeNull();
    expect(pathFromSpan('lib/utils.ts', roots)).toBeNull();
  });

  test('numbers the line a citation sits on', () => {
    expect(citedPaths('one\n\ntwo `apps/api/a.ts` and `docs/b.md`\n', roots, 'history').map(({ line, path }) => [line, path])).toEqual([
      [3, 'apps/api/a.ts'],
      [3, 'docs/b.md'],
    ]);
  });
});
