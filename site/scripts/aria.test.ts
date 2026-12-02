/**
 * The ARIA a rule page gets in the browser (src/lib/aria.ts) and the label
 * ec.config.mjs leaves for it. A `<pre>` with no role may not carry
 * `aria-label`, so the build writes none and the label follows the role; a
 * restacked options table keeps its rows, cells and headers by explicit role.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { pluginFrameTitle } from '../ec.config.mjs';
import { prepareRegionLabels, REGION_LABEL_ATTRIBUTE, restoreTableRoles, syncRegionLabel } from '../src/lib/aria';

/** The slice of an element the helpers use, with `querySelectorAll` by tag name. */
class FakeElement {
  readonly attributes = new Map<string, string>();
  constructor(
    readonly tag: string,
    readonly children: FakeElement[] = [],
  ) {}
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
  querySelectorAll(selector: string): FakeElement[] {
    const tags = selector.split(',').map((tag) => tag.trim());
    return this.children.flatMap((child) => [...(tags.includes(child.tag) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
}

const el = (tag: string, ...children: FakeElement[]) => new FakeElement(tag, children);

describe('syncRegionLabel', () => {
  const frame = (): FakeElement => {
    const pre = el('pre');
    pre.setAttribute(REGION_LABEL_ATTRIBUTE, 'Incorrect · src/a.ts, code');
    return pre;
  };

  test('a frame with no role gets no aria-label', () => {
    const pre = frame();
    syncRegionLabel(pre);
    expect(pre.getAttribute('aria-label')).toBeNull();
  });

  test('the label arrives with role="region" and leaves with it', () => {
    const pre = frame();
    pre.setAttribute('role', 'region');
    syncRegionLabel(pre);
    expect(pre.getAttribute('aria-label')).toBe('Incorrect · src/a.ts, code');
    pre.removeAttribute('role');
    syncRegionLabel(pre);
    expect(pre.getAttribute('aria-label')).toBeNull();
  });

  test('another role is not a reason to name the frame', () => {
    const pre = frame();
    pre.setAttribute('role', 'presentation');
    syncRegionLabel(pre);
    expect(pre.getAttribute('aria-label')).toBeNull();
  });

  test('a region with no label to give is left unnamed', () => {
    const pre = el('pre');
    pre.setAttribute('role', 'region');
    syncRegionLabel(pre);
    expect(pre.getAttribute('aria-label')).toBeNull();
  });
});

describe('prepareRegionLabels', () => {
  const preWith = (attrs: Record<string, string>): FakeElement => {
    const pre = el('pre');
    for (const [k, v] of Object.entries(attrs)) pre.setAttribute(k, v);
    return pre;
  };

  test('numbers repeated labels in document order and leaves unique labels alone', () => {
    const first = preWith({ [REGION_LABEL_ATTRIBUTE]: 'Correct · src/a.ts, code' });
    const unique = preWith({ [REGION_LABEL_ATTRIBUTE]: 'Incorrect · src/a.ts · 2 reports, code' });
    const second = preWith({ [REGION_LABEL_ATTRIBUTE]: 'Correct · src/a.ts, code' });

    prepareRegionLabels([first, unique, second]);

    expect(first.getAttribute(REGION_LABEL_ATTRIBUTE)).toBe('Correct · src/a.ts, code (1)');
    expect(unique.getAttribute(REGION_LABEL_ATTRIBUTE)).toBe('Incorrect · src/a.ts · 2 reports, code');
    expect(second.getAttribute(REGION_LABEL_ATTRIBUTE)).toBe('Correct · src/a.ts, code (2)');

    for (const pre of [first, unique, second]) {
      pre.setAttribute('role', 'region');
      syncRegionLabel(pre);
    }
    const labels = [first, unique, second].map((pre) => pre.getAttribute('aria-label'));
    expect(new Set(labels).size).toBe(3);
  });

  test('gives unlabeled frames a fallback label from data-language and numbers repeats', () => {
    const jsOne = preWith({ 'data-language': 'js' });
    const jsTwo = preWith({ 'data-language': 'js' });
    const textOne = preWith({ 'data-language': 'text' });
    const textTwo = preWith({ 'data-language': 'plaintext' });
    const bare = el('pre');

    prepareRegionLabels([jsOne, jsTwo, textOne, textTwo, bare]);

    expect(jsOne.getAttribute(REGION_LABEL_ATTRIBUTE)).toBe('js code (1)');
    expect(jsTwo.getAttribute(REGION_LABEL_ATTRIBUTE)).toBe('js code (2)');
    expect(textOne.getAttribute(REGION_LABEL_ATTRIBUTE)).toBe('Code (1)');
    expect(textTwo.getAttribute(REGION_LABEL_ATTRIBUTE)).toBe('Code (2)');
    expect(bare.getAttribute(REGION_LABEL_ATTRIBUTE)).toBe('Code (3)');
  });
});

describe('restoreTableRoles', () => {
  test('writes the role of the table, its row groups, rows, headers and cells', () => {
    const headers = [el('th'), el('th')];
    const cells = [el('td'), el('td')];
    const head = el('thead', el('tr', ...headers));
    const body = el('tbody', el('tr', ...cells), el('tr', el('td'), el('td')));
    const table = el('table', head, body);
    restoreTableRoles(table);
    expect(table.getAttribute('role')).toBe('table');
    expect([head, body].map((group) => group.getAttribute('role'))).toEqual(['rowgroup', 'rowgroup']);
    expect(table.querySelectorAll('tr').map((row) => row.getAttribute('role'))).toEqual(['row', 'row', 'row']);
    expect(headers.map((header) => header.getAttribute('role'))).toEqual(['columnheader', 'columnheader']);
    expect(table.querySelectorAll('td').map((cell) => cell.getAttribute('role'))).toEqual(['cell', 'cell', 'cell', 'cell']);
  });
});

describe('the frame title plugin', () => {
  type Hast = { type: 'element'; tagName: string; properties: Record<string, unknown>; children: (Hast | { type: 'text'; value: string })[] };
  const node = (tagName: string, properties: Record<string, unknown> = {}, children: Hast['children'] = []): Hast => ({
    type: 'element',
    tagName,
    properties,
    children,
  });

  function render(meta: Record<string, string>, title: string | undefined, language = 'ts'): { pre: Hast; titleNode: Hast } {
    const pre = node('pre', { dataLanguage: language }, [node('code')]);
    const titleNode = node('span', { className: ['title'] }, [{ type: 'text', value: title ?? '' }]);
    const renderedBlockAst = node('figure', {}, [node('figcaption', { className: ['header'] }, [titleNode]), pre]);
    const codeBlock = { language, metaOptions: { getString: (key: string) => meta[key] }, props: { title } };
    const hook = pluginFrameTitle().hooks.postprocessRenderedBlockGroup as (context: unknown) => void;
    hook({ renderedGroupContents: [{ codeBlock, renderedBlockAst }] });
    return { pre, titleNode };
  }

  test('leaves the label in a data attribute and writes no aria-label on the pre', () => {
    for (const verdict of ['bad', 'good']) {
      const { pre } = render({ verdict }, 'Incorrect · src/components/board/Board.tsx');
      expect(pre.properties.dataRegionLabel).toBe('Incorrect · src/components/board/Board.tsx, code');
      expect(pre.properties).not.toHaveProperty('ariaLabel');
      expect(pre.properties).not.toHaveProperty('aria-label');
      expect(pre.properties).not.toHaveProperty('role');
    }
  });

  test('still splits the title so the file name stays whole', () => {
    const { titleNode } = render({ verdict: 'bad' }, 'Incorrect · src/components/board/Board.tsx · 2 reports');
    expect(titleNode.properties.title).toBe('Incorrect · src/components/board/Board.tsx · 2 reports');
    expect(titleNode.children.map((child) => ('children' in child ? (child.children[0] as { value: string }).value : ''))).toEqual([
      'Incorrect · ',
      'src/components/',
      'board/Board.tsx',
      ' · 2 reports',
    ]);
  });

  test('labels non-verdict and untitled frames without splitting their titles', () => {
    const config = render({}, 'eslint.config.js', 'js');
    expect(config.pre.properties).toEqual({ dataLanguage: 'js', dataRegionLabel: 'eslint.config.js, code' });
    expect(config.titleNode.properties.title).toBeUndefined();

    const report = render({ verdict: 'report' }, 'What ESLint prints', 'text');
    expect(report.pre.properties).toEqual({ dataLanguage: 'text', dataRegionLabel: 'What ESLint prints' });

    const untitledTs = render({ verdict: 'bad' }, undefined, 'ts');
    expect(untitledTs.pre.properties).toEqual({ dataLanguage: 'ts', dataRegionLabel: 'ts code' });

    const untitledText = render({}, undefined, 'text');
    expect(untitledText.pre.properties).toEqual({ dataLanguage: 'text', dataRegionLabel: 'Code' });
  });
});

describe('search trigger button accessible name', () => {
  test('uses its visible label without an aria-label override and keeps it accessible on mobile', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const searchSource = readFileSync(join(dir, '../src/components/Search.astro'), 'utf8');
    const button = /<button\b[\s\S]*?class="top-search"[\s\S]*?<\/button>/.exec(searchSource)?.[0];
    expect(button).toBeDefined();
    expect(button!).not.toMatch(/\baria-label=/);
    expect(button!).toMatch(/<span class="lbl">Search \{total\} rules<\/span>/);
    expect(button!).toMatch(/<kbd\b[^>]*data-search-kbd[^>]*aria-hidden="true"/);

    const layoutCss = readFileSync(join(dir, '../src/styles/layout.css'), 'utf8');
    const lblRule = /\.top-search\s+\.lbl\s*\{([^}]*)\}/.exec(layoutCss)?.[1];
    expect(lblRule).toBeDefined();
    expect(lblRule!).not.toMatch(/\bdisplay:\s*none\b/);
    expect(lblRule!).toMatch(/\bclip-path:\s*inset\(50%\)/);
  });
});
