/**
 * Proves the doc-example checks reject what they claim to reject. Each case
 * feeds a small doc to a toy rule and asserts the exact problem, so a check
 * that quietly stops firing fails here rather than letting every doc pass.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path, { basename, dirname, join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import {
  collectDocProblems,
  compareRulesToDocs,
  docLinterVersion,
  eslintVersion,
  expectedEslintMajor,
  fixtureNameProblem,
  isStrictlyInside,
  parseDocExamples,
  realPathOfDeepestExisting,
  resolveFixtureDir,
  resolveFixtureFile,
} from '../src';

/** Reports every `debugger`, except in files under `scripts/` or when `allow` is set. */
const noDebugger = {
  meta: {
    type: 'problem',
    schema: [{ type: 'object', properties: { allow: { type: 'boolean' } }, additionalProperties: false }],
    messages: { debugger: 'no debugger' },
  },
  create(context: {
    filename: string;
    options: readonly { allow?: boolean }[];
    report(descriptor: { node: unknown; messageId: string }): void;
  }) {
    if (context.filename.includes('scripts/') || context.options[0]?.allow === true) return {};
    return {
      DebuggerStatement(node: unknown): void {
        context.report({ node, messageId: 'debugger' });
      },
    };
  },
};

const plugin = { rules: { 'no-debugger': noDebugger } };

const fence = (info: string, code: string): string => `\`\`\`${info}\n${code}\n\`\`\``;
const doc = (...blocks: string[]): string => `# rule\n\n${blocks.join('\n\n')}\n`;
const problems = (markdown: string): string[] => collectDocProblems(plugin, 'no-debugger', markdown);

const BAD = fence('ts bad', 'debugger;');
const GOOD = fence('ts good', 'const x = 1;');

describe('doc example runtime', () => {
  it(`lints with ESLint ${expectedEslintMajor}, the same copy RuleTester runs`, () => {
    expect(docLinterVersion.split('.')[0]).toBe(expectedEslintMajor);
    expect(docLinterVersion).toBe(eslintVersion);
  });
});

describe('collectDocProblems', () => {
  it('accepts a bad example the rule reports and a good one it does not', () => {
    expect(problems(doc(BAD, GOOD))).toEqual([]);
  });

  it('rejects a doc with no good example', () => {
    expect(problems(doc(BAD))).toEqual([
      'needs at least one bad and one good example (has 1 bad, 0 good), or a prose example with a reason',
    ]);
  });

  it('rejects a doc with no bad example', () => {
    expect(problems(doc(GOOD))).toEqual([
      'needs at least one bad and one good example (has 0 bad, 1 good), or a prose example with a reason',
    ]);
  });

  it('rejects a ts fence with no label', () => {
    expect(problems(doc(BAD, GOOD, fence('ts', 'debugger;')))).toEqual([
      'line 11: `ts` fence has no bad / good / prose label',
    ]);
  });

  it('leaves an unlabelled config fence alone', () => {
    expect(problems(doc(BAD, GOOD, fence('js', "'no-debugger': 'error'")))).toEqual([]);
  });

  it('accepts a prose example that states a reason, and rejects one that does not', () => {
    expect(problems(doc(fence('ts prose reason="needs two files on disk"', 'debugger;')))).toEqual([]);
    expect(problems(doc(fence('ts prose', 'debugger;')))).toEqual([
      'line 3: a prose example must state why it is not executed (reason="...")',
      'needs at least one bad and one good example (has 0 bad, 0 good), or a prose example with a reason',
    ]);
  });

  it('accepts a prose example in any language, but runs bad and good ones only as code', () => {
    expect(problems(doc(fence('text prose reason="a file tree"', 'src/\n  a.ts')))).toEqual([]);
    expect(problems(doc(BAD, GOOD, fence('text good', 'src/')))).toEqual([
      'line 11: a good example must be ts, tsx, js or jsx, not `text`',
    ]);
  });

  it('rejects a bad example the rule does not report', () => {
    expect(problems(doc(fence('ts bad', 'const x = 1;'), GOOD))).toEqual([
      'line 3 (bad, src/example.ts): bad example drew no report from no-debugger',
    ]);
  });

  it('rejects a bad example that only fails to parse', () => {
    const [problem] = problems(doc(fence('ts bad', 'const = ;'), GOOD));
    expect(problem).toMatch(/^line 3 \(bad, src\/example\.ts\): bad example does not parse:/);
  });

  it('rejects a good example the rule reports', () => {
    expect(problems(doc(BAD, fence('ts good', 'debugger;')))).toEqual([
      'line 7 (good, src/example.ts): good example drew 1 message(s):\n  1: doc/no-debugger: no debugger',
    ]);
  });

  it('rejects a good example that does not parse', () => {
    const [problem] = problems(doc(BAD, fence('ts good', 'const = ;')));
    expect(problem).toMatch(/^line 7 \(good, src\/example\.ts\): good example drew 1 message\(s\):\n {2}\d+: fatal:/);
  });

  it('holds a bad example to its pinned report count', () => {
    expect(problems(doc(fence('ts bad reports=2', 'debugger;\ndebugger;'), GOOD))).toEqual([]);
    expect(problems(doc(fence('ts bad reports=3', 'debugger;\ndebugger;'), GOOD))).toEqual([
      'line 3 (bad, src/example.ts): bad example claims 3 report(s) but drew 2:\n  1: doc/no-debugger: no debugger\n  2: doc/no-debugger: no debugger',
    ]);
  });

  it('rejects a good example that escapes the rule by moving file, unless marked relocation', () => {
    const moved = fence('ts good filename=scripts/debug.ts', 'debugger;');
    expect(problems(doc(BAD, moved))).toEqual([
      'line 7: good example runs as scripts/debug.ts, which no bad example uses; a different file only counts as the fix when marked `relocation`',
    ]);
    expect(problems(doc(BAD, fence('ts good filename=scripts/debug.ts relocation', 'debugger;')))).toEqual([]);
  });

  it('rejects a stale relocation marker', () => {
    expect(problems(doc(BAD, fence('ts good relocation', 'const x = 1;')))).toEqual([
      'line 7: marked `relocation` but runs as the same file as a bad example',
    ]);
  });

  it('rejects a good example that escapes the rule by changing options, unless marked reconfigured', () => {
    expect(problems(doc(BAD, fence('ts good options={"allow":true}', 'debugger;')))).toEqual([
      'line 7: good example uses options no bad example uses; different options only count as the fix when marked `reconfigured`',
    ]);
    expect(problems(doc(BAD, fence('ts good options={"allow":true} reconfigured', 'debugger;')))).toEqual([]);
  });

  it('passes options to the rule', () => {
    expect(problems(doc(fence('ts bad options={"allow":true}', 'debugger;'), GOOD))).toContain(
      'line 3 (bad, src/example.ts): bad example drew no report from no-debugger',
    );
  });

  it('rejects unknown attributes and misplaced ones', () => {
    expect(problems(doc(fence('ts bad colour=red relocation', 'debugger;'), GOOD))).toEqual([
      'line 3: unknown fence attribute `colour=red`',
      'line 3: relocation only belongs on a good example',
    ]);
  });

  it('rejects options the rule schema does not allow', () => {
    const bad = fence('ts bad options={"allowed":true}', 'debugger;');
    const good = fence('ts good options={"allowed":true}', 'const x = 1;');
    expect(problems(doc(bad, good))).toEqual([
      expect.stringMatching(/^line 3 \(bad, src\/example\.ts\): ESLint rejected the example: .*doc\/no-debugger/s),
      expect.stringMatching(/^line 7 \(good, src\/example\.ts\): ESLint rejected the example: .*doc\/no-debugger/s),
    ]);
  });

  it('rejects options that are not JSON', () => {
    expect(problems(doc(fence('ts bad options={allow:true}', 'debugger;'), GOOD))[0]).toMatch(
      /^line 3: options is not valid JSON \(\{allow:true\}\)/,
    );
  });
});

describe('parseDocExamples', () => {
  it('reads filename, options with spaces, flags and a quoted reason', () => {
    const { blocks, problems: found } = parseDocExamples(
      doc(
        fence('tsx good filename=src/ui/Button.tsx options={"allow": [ "a b" ]} relocation reconfigured', '<a />'),
        fence('ts prose reason="it reads \\"package.json\\""', 'x'),
      ),
    );
    expect(found).toEqual([]);
    expect(blocks.map(({ kind, lang, filename, options, relocation, reconfigured, reason, line }) => ({
      kind, lang, filename, options, relocation, reconfigured, reason, line,
    }))).toEqual([
      {
        kind: 'good',
        lang: 'tsx',
        filename: 'src/ui/Button.tsx',
        options: [{ allow: ['a b'] }],
        relocation: true,
        reconfigured: true,
        reason: undefined,
        line: 3,
      },
      {
        kind: 'prose',
        lang: 'ts',
        filename: 'src/example.ts',
        options: [],
        relocation: false,
        reconfigured: false,
        reason: 'it reads "package.json"',
        line: 7,
      },
    ]);
  });
});

describe('compareRulesToDocs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'noctcore-docs-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('names a rule with no doc and a doc with no rule', () => {
    writeFileSync(join(dir, 'no-debugger.md'), '# doc');
    writeFileSync(join(dir, 'retired-rule.md'), '# doc');
    writeFileSync(join(dir, 'notes.txt'), 'not a doc');
    const withExtra = { rules: { ...plugin.rules, 'new-rule': noDebugger } };
    expect(compareRulesToDocs(withExtra, dir)).toEqual({
      undocumented: ['new-rule'],
      orphaned: ['retired-rule'],
    });
  });
});

/**
 * Reports `debugger` as `debugger` with a `remove` suggestion, and reports a
 * file whose folder has no `README.md` on disk as `noReadme`.
 */
const withMessages = {
  meta: {
    type: 'problem',
    hasSuggestions: true,
    schema: [],
    messages: { debugger: 'no debugger', remove: 'remove it', noReadme: 'folder {{folder}} has no README.md' },
  },
  create(context: {
    filename: string;
    report(descriptor: { node: unknown; messageId: string; data?: object; suggest?: object[] }): void;
  }) {
    return {
      DebuggerStatement(node: unknown): void {
        context.report({ node, messageId: 'debugger', suggest: [{ messageId: 'remove', fix: (fixer: { remove(n: unknown): unknown }) => fixer.remove(node) }] });
      },
      Program(node: unknown): void {
        const folder = dirname(context.filename);
        if (folder.includes('fixture-root') && !existsSync(join(folder, 'README.md'))) {
          context.report({ node, messageId: 'noReadme', data: { folder: basename(folder) } });
        }
      },
    };
  },
};
const messagesPlugin = { rules: { 'with-messages': withMessages } };
const LIST = [
  '<!-- begin generated messages -->',
  '- `debugger`: no debugger',
  '- `remove` (suggestion): remove it',
  '<!-- end generated messages -->',
].join('\n');

describe('message ids, report fences and fixtures', () => {
  const root = mkdtempSync(join(tmpdir(), 'fixture-root-'));
  mkdirSync(join(root, 'bad', 'src'), { recursive: true });
  mkdirSync(join(root, 'good', 'src'), { recursive: true });
  writeFileSync(join(root, 'good', 'src', 'README.md'), '# here');
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const check = (markdown: string): string[] =>
    collectDocProblems(messagesPlugin, 'with-messages', markdown, { fixturesDir: root });

  it('accepts a bad example whose message= names what it draws', () => {
    expect(check(doc(fence('ts bad message=debugger,remove', 'debugger;'), GOOD))).toEqual([]);
  });

  it('rejects a report message= does not name, and a named message never drawn', () => {
    expect(check(doc(fence('ts bad message=remove', 'debugger;'), GOOD))[0]).toMatch(
      /does not name \(debugger\)/,
    );
    expect(check(doc(fence('ts bad message=debugger,other', 'debugger;'), GOOD))).toEqual([
      'line 3 (bad, src/example.ts): bad example names message(s) it never draws: other',
    ]);
  });

  it('holds a report fence to what ESLint prints', () => {
    const report = fence('text report', 'no debugger\n\nno debugger');
    expect(check(doc(fence('ts bad', 'debugger;\ndebugger;'), report, GOOD))).toEqual([]);
    const wrong = fence('text report', 'no debugger');
    expect(check(doc(fence('ts bad', 'debugger;\ndebugger;'), wrong, GOOD))[0]).toMatch(/does not match what ESLint prints/);
    expect(check(doc(GOOD, report, fence('ts bad', 'debugger;')))).toContain(
      'line 7: a report fence must come right after the bad example it reports',
    );
  });

  it('lints a fixture example inside the fixture folder, pairing on the written filename', () => {
    const bad = fence('ts bad fixture=bad message=noReadme', 'export {};');
    const good = fence('ts good fixture=good', 'export {};');
    expect(check(doc(bad, good))).toEqual([]);
    expect(check(doc(fence('ts bad fixture=missing', 'export {};'), good))[0]).toMatch(/fixture folder .* does not exist/);
  });

  it('rejects an empty message=, which would switch the message check off', () => {
    expect(check(doc(fence('ts bad message=', 'debugger;'), GOOD))).toEqual([
      'line 3: message= names no message id, or an empty one (`message=`)',
    ]);
    expect(check(doc(fence('ts bad message=,', 'debugger;'), GOOD))).toEqual([
      'line 3: message= names no message id, or an empty one (`message=,`)',
    ]);
    // One real id beside an empty one is still a problem, and the real id is still checked.
    expect(check(doc(fence('ts bad message=other,', 'debugger;'), GOOD))).toEqual([
      'line 3: message= names no message id, or an empty one (`message=other,`)',
      expect.stringMatching(/does not name \(debugger\)/),
    ]);
    // On a rule page an empty list does not count as naming the message ids.
    expect(check(`${LIST}\n\n${doc(fence('ts bad message=', 'debugger;'), GOOD)}`)).toContain(
      'line 8: message= names no message id, or an empty one (`message=`)',
    );
  });

  it('rejects an empty fixture=, which would lint at the root of the fixtures', () => {
    const problems = check(doc(fence('ts bad fixture= message=noReadme', 'export {};'), fence('ts good fixture=good', 'export {};')));
    expect(problems[0]).toBe('line 3: fixture= names no folder');
    expect(parseDocExamples(fence('ts bad fixture=', 'export {};')).blocks).toEqual([]);
  });

  it.each([
    ['..', 'climbs out with `..`'],
    ['../..', 'climbs out with `..`'],
    ['../../../../..', 'climbs out with `..`'],
    ['good/../..', 'climbs out with `..`'],
    ['good/..', 'climbs out with `..`'],
    ['..\\..', 'climbs out with `..`'],
    ['good\\..\\..\\..', 'climbs out with `..`'],
    ['good/..\\..', 'climbs out with `..`'],
    ['/etc', 'is an absolute path'],
    ['\\etc', 'is an absolute path'],
    ['\\\\server\\share', 'is an absolute path'],
    ['C:\\Windows', 'is an absolute path'],
    ['C:/Windows', 'is an absolute path'],
    ['c:relative', 'is an absolute path'],
    ['.', 'has an empty or `.` segment'],
    ['./good', 'has an empty or `.` segment'],
    ['good/', 'has an empty or `.` segment'],
    ['good//src', 'has an empty or `.` segment'],
  ])('rejects fixture=%s: it %s', (fixture, why) => {
    expect(fixtureNameProblem(fixture)).toBe(
      `fixture=${fixture} ${why}; a fixture is a folder below the package's tests/fixtures`,
    );
    // The doc gets the problem, and the example is not linted anywhere.
    const parsed = parseDocExamples(fence(`ts bad fixture=${fixture}`, 'export {};'));
    expect(parsed.problems).toEqual([`line 1: ${fixtureNameProblem(fixture)}`]);
    expect(parsed.blocks).toEqual([]);
    // Called directly, the resolver refuses as well.
    expect(() => resolveFixtureDir(root, fixture)).toThrow(why);
  });

  it('accepts a plain folder name, nested or with dots in a name', () => {
    expect(fixtureNameProblem('good')).toBeUndefined();
    expect(fixtureNameProblem('docs/component-folder/missing')).toBeUndefined();
    expect(fixtureNameProblem('..hidden/v1.2')).toBeUndefined();
    expect(resolveFixtureDir(root, 'good/src')).toBe(join(root, 'good', 'src'));
  });

  it('rejects a fixture that is a file, and a link that leads out of the fixtures', () => {
    expect(() => resolveFixtureDir(root, 'good/src/README.md')).toThrow(/is not a folder/);
    const outside = mkdtempSync(join(tmpdir(), 'fixture-outside-'));
    try {
      mkdirSync(join(outside, 'src'));
      // `junction` lets Windows create the link without extra rights; other systems ignore it.
      symlinkSync(outside, join(root, 'escape'), 'junction');
      symlinkSync(join(root, 'good'), join(root, 'alias'), 'junction');
      mkdirSync(join(root, 'nested'));
      symlinkSync(outside, join(root, 'nested', 'deep'), 'junction');
      symlinkSync(root, join(root, 'loop'), 'junction');

      expect(() => resolveFixtureDir(root, 'escape')).toThrow(/resolves outside/);
      expect(() => resolveFixtureDir(root, 'escape/src')).toThrow(/resolves outside/);
      expect(() => resolveFixtureDir(root, 'nested/deep')).toThrow(/resolves outside/);
      // A link back to the fixtures root is the root, not a fixture.
      expect(() => resolveFixtureDir(root, 'loop')).toThrow(/resolves outside/);
      // A link that stays inside is a fixture like any other.
      expect(resolveFixtureDir(root, 'alias')).toBe(join(root, 'alias'));
      expect(resolveFixtureDir(root, 'loop/good')).toBe(join(root, 'loop', 'good'));

      const viaLink = check(doc(fence('ts bad fixture=escape message=noReadme', 'export {};'), fence('ts good fixture=good', 'export {};')));
      expect(viaLink).toEqual([expect.stringMatching(/ESLint rejected the example: fixture folder .* resolves outside/)]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('keeps the linted file inside its fixture folder', () => {
    const good = fence('ts good fixture=good', 'export {};');
    for (const filename of ['../good/src/a.ts', '../../a.ts', 'src/../../a.ts', '/etc/a.ts', 'C:\\a.ts', '..\\a.ts']) {
      const problems = check(doc(fence(`ts bad fixture=bad filename=${filename}`, 'export {};'), good));
      expect(problems, filename).toContainEqual(expect.stringMatching(/is outside the fixture folder/));
    }
  });

  it('keeps the linted file inside its fixture by real path, through a link in the filename', () => {
    const outside = mkdtempSync(join(tmpdir(), 'fixture-outside-'));
    const fixture = join(root, 'linked');
    try {
      mkdirSync(join(outside, 'deep', 'er'), { recursive: true });
      writeFileSync(join(outside, 'secret.ts'), 'export {};');
      mkdirSync(join(fixture, 'a', 'b'), { recursive: true });
      mkdirSync(join(fixture, 'real', 'src'), { recursive: true });
      // `junction` lets Windows link a folder without extra rights; other systems ignore it.
      symlinkSync(outside, join(fixture, 'sub'), 'junction');
      symlinkSync(outside, join(fixture, 'a', 'b', 'out'), 'junction');
      symlinkSync(join(fixture, 'real'), join(fixture, 'alias'), 'junction');
      symlinkSync(join(outside, 'gone'), join(fixture, 'dangling'), 'junction');

      const refused = [
        // A folder link, with a leaf that does not exist behind it.
        'sub/x.ts',
        // The same link, to a file and to a folder that do exist behind it.
        'sub/secret.ts',
        'sub/deep/er/x.ts',
        // A leaf several folders below a link that does not exist behind it.
        'sub/not/there/yet/x.ts',
        // A link several segments down the name.
        'a/b/out/x.ts',
        'a/b/out/deep/x.ts',
        // A link with no target says nothing about where it leads.
        'dangling/x.ts',
      ];
      // A link to a file needs a right Windows does not always grant; the folder links cover that system.
      try {
        symlinkSync(join(outside, 'secret.ts'), join(fixture, 'real', 'linked.ts'), 'file');
        refused.push('real/linked.ts');
      } catch (error) {
        expect((error as NodeJS.ErrnoException).code).toBe('EPERM');
      }
      for (const filename of refused) {
        expect(() => resolveFixtureFile(fixture, filename), filename).toThrow(/is outside the fixture folder/);
        const problems = check(doc(fence(`ts bad fixture=linked filename=${filename}`, 'export {};'), fence('ts good fixture=good', 'export {};')));
        expect(problems, filename).toContainEqual(expect.stringMatching(/ESLint rejected the example: filename=.* is outside the fixture folder/));
      }

      // Inside by real path: a plain file, a missing file in a missing folder, and a link that stays in the fixture.
      for (const filename of ['x.ts', 'real/src/x.ts', 'new/folder/x.ts', 'alias/src/x.ts', 'a/b/x.ts']) {
        expect(resolveFixtureFile(fixture, filename), filename).toBe(join(fixture, filename));
      }
      // The fixture folder itself is not a file inside it, through a link either.
      symlinkSync(fixture, join(fixture, 'self'), 'junction');
      expect(() => resolveFixtureFile(fixture, 'self')).toThrow(/is outside the fixture folder/);
      expect(resolveFixtureFile(fixture, 'self/x.ts')).toBe(join(fixture, 'self', 'x.ts'));

      expect(realPathOfDeepestExisting(join(fixture, 'sub', 'not', 'there.ts'))).toBe(
        join(realPathOfDeepestExisting(outside), 'not', 'there.ts'),
      );
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('decides containment the same way for both separators', () => {
    for (const [flavour, root, inside, sibling, parent, elsewhere] of [
      [path.posix, '/repo/tests/fixtures', '/repo/tests/fixtures/docs/a', '/repo/tests/fixtures-other/a', '/repo/tests', '/etc'],
      [path.win32, 'C:\\repo\\tests\\fixtures', 'C:\\repo\\tests\\fixtures\\docs\\a', 'C:\\repo\\tests\\fixtures-other\\a', 'C:\\repo\\tests', 'D:\\repo\\tests\\fixtures\\docs'],
    ] as const) {
      expect(isStrictlyInside(root, inside, flavour)).toBe(true);
      // A folder whose name only starts with `..` is a folder, not a way up.
      expect(isStrictlyInside(root, flavour.join(root, '..hidden'), flavour)).toBe(true);
      expect(isStrictlyInside(root, root, flavour)).toBe(false);
      expect(isStrictlyInside(root, sibling, flavour)).toBe(false);
      expect(isStrictlyInside(root, parent, flavour)).toBe(false);
      expect(isStrictlyInside(root, elsewhere, flavour)).toBe(false);
      expect(isStrictlyInside(root, flavour.join(root, 'docs', '..', '..', 'x'), flavour)).toBe(false);
    }
    // Windows compares drive letters and names without case, and takes either separator.
    expect(isStrictlyInside('C:\\Repo\\Fixtures', 'c:/repo/fixtures/docs', path.win32)).toBe(true);
    expect(isStrictlyInside('C:\\repo\\fixtures', 'C:\\repo\\fixtures\\a\\..\\..\\..\\x', path.win32)).toBe(false);
    expect(isStrictlyInside('\\\\server\\share\\fixtures', '\\\\server\\other\\fixtures\\a', path.win32)).toBe(false);
  });

  it('on a rule page, needs message= on every bad example and every listed message drawn as its kind', () => {
    expect(check(`${LIST}\n\n${doc(fence('ts bad message=debugger,remove', 'debugger;'), GOOD)}`)).toEqual([]);
    expect(check(`${LIST}\n\n${doc(fence('ts bad', 'debugger;'), GOOD)}`)).toContainEqual(
      expect.stringMatching(/: a bad example on a rule page names its message ids with message=$/),
    );
    const asReport = LIST.replace(' (suggestion)', '');
    expect(check(`${asReport}\n\n${doc(fence('ts bad message=debugger', 'debugger;'), GOOD)}`)).toEqual([
      'message `remove` is listed as a report, but no bad example draws it as one',
    ]);
  });
});
