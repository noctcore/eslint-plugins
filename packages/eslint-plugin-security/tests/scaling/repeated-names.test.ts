import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
import type { TSESLint } from '@typescript-eslint/utils';
import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

import { noShellInterpolationRule } from '../../src/rules/no-shell-interpolation';
import { noUnescapedHtmlResponseRule } from '../../src/rules/no-unescaped-html-response';
import { noUserControlledFetchUrlRule } from '../../src/rules/no-user-controlled-fetch-url';
import { noUserControlledRedirectRule } from '../../src/rules/no-user-controlled-redirect';

/*
 * A template that reads the previous one many times stands for (reads per level) to the power of
 * (levels) pieces of text, in a file that only grows with the reads. The rules read a fixed number
 * of pieces and take the rest as unknown, so a value they did not read to its end still reports.
 */
const RULES = {
  fetch: noUserControlledFetchUrlRule,
  redirect: noUserControlledRedirectRule,
  shell: noShellInterpolationRule,
  html: noUnescapedHtmlResponseRule,
};
type RuleName = keyof typeof RULES;

const SINKS: Record<RuleName, (value: string) => string> = {
  fetch: (value) => `fetch(${value});`,
  redirect: (value) => `res.redirect(${value});`,
  shell: (value) => `exec(${value});`,
  html: (value) => `res.send(\`<p>\${${value}}</p>\`);`,
};

const linter = new Linter({ configType: 'flat' });
const reports = (rule: RuleName, code: string): number => {
  const plugin = { rules: RULES as unknown as Record<string, TSESLint.AnyRuleModule> };
  const messages = linter.verify(code, [{ plugins: { s: plugin }, rules: { [`s/${rule}`]: 'error' } }] as never);
  expect(messages.filter((message) => message.fatal === true)).toEqual([]);
  return messages.length;
};

const wrap = (body: string): string =>
  `import { exec, spawn } from 'node:child_process';\nexport async function h(req, res) {\n${body}\n}`;
const template = (name: string, reads: number): string =>
  `\`${Array.from({ length: reads }, () => `\${${name}}`).join(' ')}\``;

/** `const r1 = `${r0} ${r0} ...`` and so on, the last name in the sink. */
const throughConsts = (rule: RuleName, start: string, reads: number, levels: number): string => {
  const lines = [`const r0 = ${start};`];
  for (let level = 1; level <= levels; level += 1) {
    lines.push(`const r${String(level)} = ${template(`r${String(level - 1)}`, reads)};`);
  }
  return wrap([...lines, SINKS[rule](`r${String(levels)}`)].join('\n'));
};

/** The same text handed from one callback to the next. */
const throughCallbacks = (rule: RuleName, start: string, reads: number, levels: number): string => {
  let body = SINKS[rule](`r${String(levels)}`);
  for (let level = levels; level >= 0; level -= 1) {
    const value = level === 0 ? start : template(`r${String(level - 1)}`, reads);
    body = `Promise.resolve(${value}).then((r${String(level)}) => { ${body} });`;
  }
  return wrap(body);
};

const SHAPES = { 'const names': throughConsts, callbacks: throughCallbacks };
const REQUEST = 'String(req.body.url)';

describe.each(Object.keys(RULES) as RuleName[])('%s: text that repeats a name which repeats a name', (rule) => {
  describe.each(Object.entries(SHAPES))('through %s', (_name, build) => {
    it('reports text too long to read to its end', () => {
      expect(reports(rule, build(rule, REQUEST, 40, 4))).toBe(1);
    });

    it('stays near-linear in the reads per level', () => {
      // Few enough reads that expansion without a limit fails here in seconds instead of hanging.
      const [small, large] = rule === 'shell' ? [12, 24] : [20, 80];
      const scale = large / small;
      expectLinearScaling(build(rule, REQUEST, small, 3), build(rule, REQUEST, large, 3), (code) => {
        reports(rule, code);
      }, { scale });
    }, 60_000);
  });
});

/** The names next to each other. */
const glue = (name: string, reads: number): string => `\`${`\${${name}}`.repeat(reads)}\``;

describe('text below the limit is read to its end', () => {
  const colour = (reads: number): string => `\`${'<td style="color:${c}">x</td>'.repeat(reads)}\``;
  // 4,900 reads, in one template or in two that multiply: the limit is 5,000.
  it.each<[RuleName, string]>([
    ['html', `const c = 'red'; const row = ${colour(4900)}; const page = \`<table>\${row}</table>\`; res.send(page);`],
    ['html', `const a = 'x'; const b = ${template('a', 70)}; const p = ${template('b', 70)}; res.send(\`<p>\${p}</p>\`);`],
    ['fetch', `const a = 'x'; const p = ${glue('a', 4900)}; fetch(new URL(p, 'https://api.example.com/'));`],
    ['fetch', `const a = 'x'; const b = ${glue('a', 70)}; const p = ${glue('b', 70)}; fetch(new URL(p, 'https://api.example.com/'));`],
    ['redirect', `const a = 'x'; const p = ${glue('a', 4900)}; res.redirect(new URL(p, 'https://api.example.com/'));`],
    ['redirect', `const a = 'x'; const b = ${glue('a', 70)}; const p = ${glue('b', 70)}; res.redirect(new URL(p, 'https://api.example.com/'));`],
    ['shell', `const a = 'x'; const b = ${template('a', 70)}; const p = ${template('b', 70)}; exec(\`echo \${p}\`);`],
    [
      'shell',
      `const v = req.query.v; if (!/^[a-z]+$/.test(v)) return; const b = ${template('v', 70)}; const p = ${template('b', 70)}; exec(\`echo \${p}\`);`,
    ],
  ])('%s: stays silent on 4,900 proven pieces', (rule, body) => {
    expect(reports(rule, wrap(body))).toBe(0);
  }, 60_000);
});

describe.each<RuleName>(['fetch', 'redirect'])('%s: a runtime value counts once per read, whatever holds it', (rule) => {
  it.each<[string, string, string]>([
    ['one const', 'const a = req.query.id;', 'a'],
    ['two consts', 'const a = req.query.id; const b = a;', 'b'],
    ['three consts', 'const a = String(req.query.id); const b = a; const c = b;', 'c'],
    [
      'six consts',
      'const a = req.query.id; const b = a; const c = b; const d = c; const e = d; const f = e;',
      'f',
    ],
    ['an object property', 'const o = { id: req.query.id }; const a = o.id;', 'a'],
    ['an `href` property', 'const o = { href: req.query.id }; const a = o.href;', 'a'],
    ['a helper', 'const id = (x) => x; const a = id(req.query.id); const b = a;', 'b'],
  ])('through %s', (_name, before, name) => {
    const sink = (url: string): string => wrap(`${before} ${SINKS[rule](url)}`);
    const path = (reads: number): string => `\`/items/${`\${${name}}`.repeat(reads)}\``;
    const inUrl = (reads: number): string => `new URL(${path(reads)}, 'https://api.example.com/')`;
    const bare = (reads: number): string => `\`myapp${`\${${name}}`.repeat(reads)}\``;
    expect(reports(rule, sink(path(4900)))).toBe(0);
    expect(reports(rule, sink(inUrl(4900)))).toBe(0);
    expect(reports(rule, sink(bare(4900)))).toBe(0);
    expect(reports(rule, sink(bare(5100)))).toBe(1);
  }, 60_000);
});

describe('text past the limit is unknown, not absent', () => {
  const many = (name: string): string => template(name, 6000);

  it('reads a flat template with more values than one call can take as arguments', () => {
    const wide = `const a = req.query.a; const b = ${template('a', 150_000)}; const url = \`\${b}\`;`;
    expect(reports('fetch', wrap(`${wide} fetch(url);`))).toBe(1);
  }, 60_000);

  it('keeps the report on a URL whose fixed text is followed by unread text', () => {
    const constant = `const a = 'x'; const b = ${many('a')};`;
    expect(reports('fetch', wrap(`${constant} fetch(\`https://\${b}\${req.query.host}/\`);`))).toBe(1);
    expect(reports('fetch', wrap(`${constant} fetch(\`https://api.example.com/\${b}\${req.query.id}\`);`))).toBe(0);
  });

  it.each<RuleName>(['fetch', 'redirect'])('%s: keeps the report when the unread text may finish a scheme name', (rule) => {
    const levels = `const r0 = 'x'; const r1 = ${glue('r0', 18)}; const r2 = ${glue('r1', 18)}; const r3 = ${glue('r2', 18)};`;
    expect(reports(rule, wrap(`${levels} ${SINKS[rule]('`${r3}://${req.query.host}/`')}`))).toBe(1);
    const empty = `const e = ''; const b = \`${'${e}'.repeat(6000)}\`;`;
    expect(reports(rule, wrap(`${empty} ${SINKS[rule]('`myapp${b}://${req.query.host}/x`')}`))).toBe(1);
    // A `/`, `?` or `#` before the unread text ends the scheme and the host.
    expect(reports(rule, wrap(`${empty} ${SINKS[rule]('`myapp/${b}${req.query.id}`')}`))).toBe(0);
    expect(reports(rule, wrap(`${empty} ${SINKS[rule]('`myapp?${b}${req.query.id}`')}`))).toBe(0);
  });

  it('keeps the report on an HTML body whose unread text may hold the tag or the value', () => {
    const constant = `const a = 'x'; const b = ${many('a')};`;
    expect(reports('html', wrap(`${constant} res.send(b + '<p>' + req.query.q + '</p>');`))).toBe(1);
    expect(reports('html', wrap(`${constant} const page = \`\${b}<p>\${req.query.q}</p>\`; res.send(page);`))).toBe(1);
  });

  it('keeps the report on a Koa body whose unread text may be the first tag', () => {
    const empty = `const e = ''; const b = \`${'${e}'.repeat(6000)}\`; const page = '<p>';`;
    expect(reports('html', wrap(`${empty} ctx.body = b + page + ' hello ' + req.query.q;`))).toBe(1);
  });

  it('keeps the report on placeholders filled in a constant text of over a million characters', () => {
    const levels = `const r0 = '{{n}}'; const r1 = ${template('r0', 60)}; const r2 = ${template('r1', 60)}; const r3 = ${template('r2', 60)};`;
    expect(reports('html', wrap(`${levels} res.send(('<p>' + r3).replaceAll('{{n}}', req.query.n));`))).toBeGreaterThan(0);
  });

  it('reads fixed command text whole, however many names it comes from', () => {
    const command = `const a = 'ls'; const b = ${many('a')};`;
    expect(reports('shell', wrap(`${command} exec(b);`))).toBe(0);
    const empty = `const e = ''; const p = \`sh${'${e}'.repeat(6000)}\`;`;
    expect(reports('shell', wrap(`${empty} spawn(p, ['-c', \`ls \${req.query.dir}\`]);`))).toBe(1);
  });

  it('knows the shell program and the words before it, however long their fixed text is', () => {
    const run = (path: string, list: string): string => `${path} spawn(${list}, \`ls \${req.query.dir}\`]);`;
    const levels = `const r0 = '/x'; const r1 = ${glue('r0', 28)}; const r2 = ${glue('r1', 28)}; const r3 = ${glue('r2', 28)};`;
    expect(reports('shell', wrap(run(levels, "`${r3}/sh`, ['-c'")))).toBe(1);
    expect(reports('shell', wrap(run(levels, "`${r3}/ls`, ['-c'")))).toBe(0);
    const line = `const line = '${'d'.repeat(20_000)}';`;
    expect(reports('shell', wrap(run(line, "`/${line}/${line}/bash`, ['-c'")))).toBe(1);
    expect(reports('shell', wrap(run(line, "'env', [`DATA=${line}${line}`, 'sh', '-c'")))).toBe(1);
    expect(reports('shell', wrap(run(line, "'env', [`/${line}/${line}/sh`, '-c'")))).toBe(1);
  });

  it('keeps the report on a command whose program is a `path.join` of very long text', () => {
    const line = `const line = '${'d'.repeat(20_000)}';`;
    const command = "exec(`${path.join(`${line}; sudo `, line)} ${req.query.dir}`);";
    expect(reports('shell', `import path from 'node:path';\n${wrap(`${line} ${command}`)}`)).toBe(1);
  });

  it('reads a long literal in a command without running out of arguments', () => {
    const script = `const script = '${'x'.repeat(300_000)}';`;
    expect(reports('shell', wrap(`${script} exec(\`echo \${script} \${req.query.dir}\`);`))).toBe(1);
    expect(reports('shell', wrap(`${script} exec(\`echo \${script}\`);`))).toBe(0);
  });

  it('matches a word with many adjacent values against `find` actions without trying every split', () => {
    const glued = '${v}'.repeat(400);
    expect(reports('shell', wrap(`const v = /^[a-z]+$/.test(req.query.v) ? req.query.v : ''; exec(\`find . -${glued}e x\`);`))).toBe(1);
  });
});
