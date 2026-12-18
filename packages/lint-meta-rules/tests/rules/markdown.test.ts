import { describe, expect, test } from 'bun:test';

import { markdownLines } from '../../src/rules/markdown';

const fences = (source: string) => markdownLines(source).map(({ text, fence }) => [text, fence]);

describe('markdownLines', () => {
  test('drops closed frontmatter', () => {
    expect(markdownLines('---\ntitle: x\n---\nbody\n').map((l) => l.text)).toEqual(['body', '']);
  });

  test('an unclosed leading --- does not swallow the file', () => {
    const lines = markdownLines('---\nprose `apps/a.ts`\nmore\n');
    expect(lines.map((l) => l.text)).toEqual(['---', 'prose `apps/a.ts`', 'more', '']);
    expect(lines.every((l) => l.fence === null)).toBe(true);
  });

  test('a leading --- that is not YAML stays a thematic break even when a later --- closes it', () => {
    const lines = markdownLines('---\nSee `apps/a.ts` for the details.\n---\nmore\n');
    expect(lines.map((l) => l.text)).toEqual(['---', 'See `apps/a.ts` for the details.', '---', 'more', '']);
    const yaml = markdownLines('---\ntitle: A page\ntags:\n  - a\n# note\n---\nbody\n');
    expect(yaml.map((l) => l.text)).toEqual(['body', '']);
  });

  test('frontmatter keys with colons, dollar signs, complex keys and multi-line quoted scalars are YAML', () => {
    const block = [
      '---',
      'og:image: /a.png',
      '"a: b": value',
      '$schema: ./s.json',
      '? complex key',
      ': complex value',
      'summary: "first line',
      'second line without colon',
      'third": end',
      'tail:',
      '---',
      'body',
      '',
    ].join('\n');
    expect(markdownLines(block).map((l) => l.text)).toEqual(['body', '']);
  });

  test('thematic breaks do not open a list item', () => {
    for (const rule of ['* * *', '- - -', '___', '---', '***']) {
      const lines = markdownLines(`para\n\n${rule}\n\n    code\n`);
      expect(lines.find((l) => l.text === '    code')?.fence).toBe('indented');
    }
  });

  test('an indented block after a blank line is code, and a list continuation is not', () => {
    expect(fences('text\n\n    code\n    more\n\nafter\n')).toEqual([
      ['text', null],
      ['', null],
      ['    code', 'indented'],
      ['    more', 'indented'],
      ['', null],
      ['after', null],
      ['', null],
    ]);
    const list = markdownLines('- item\n\n    continued\n');
    expect(list.find((l) => l.text === '    continued')?.fence).toBeNull();
    expect(markdownLines('para\n    lazy continuation\n')[1]?.fence).toBeNull();
  });

  test('a fence line with an info string does not close an open fence', () => {
    const lines = markdownLines('```\ninside\n```js\nstill inside\n```\noutside\n');
    expect(lines.map((l) => [l.text, l.fence])).toEqual([
      ['inside', ''],
      ['```js', ''],
      ['still inside', ''],
      ['outside', null],
      ['', null],
    ]);
  });

  test('a longer or tilde fence is closed only by its own family and length', () => {
    const lines = markdownLines('````\n```\nx\n````\ny\n');
    expect(lines.map((l) => l.fence)).toEqual(['', '', null, null]);
  });
});
