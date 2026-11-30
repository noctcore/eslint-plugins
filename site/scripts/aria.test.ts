/**
 * The ARIA a rule page gets in the browser (src/lib/aria.ts) and the label
 * ec.config.mjs leaves for it. A `<pre>` with no role may not carry
 * `aria-label`, so the build writes none and the label follows the role; a
 * restacked options table keeps its rows, cells and headers by explicit role.
 */
import { describe, expect, test } from 'bun:test';

import { pluginFrameTitle } from '../ec.config.mjs';
import { REGION_LABEL_ATTRIBUTE, restoreTableRoles, syncRegionLabel } from '../src/lib/aria';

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

  function render(meta: Record<string, string>, title: string | undefined): { pre: Hast; titleNode: Hast } {
    const pre = node('pre', { dataLanguage: 'ts' }, [node('code')]);
    const titleNode = node('span', { className: ['title'] }, [{ type: 'text', value: title ?? '' }]);
    const renderedBlockAst = node('figure', {}, [node('figcaption', { className: ['header'] }, [titleNode]), pre]);
    const codeBlock = { metaOptions: { getString: (key: string) => meta[key] }, props: { title } };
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

  test('touches nothing on a frame with no verdict or no title', () => {
    expect(render({}, 'eslint.config.js').pre.properties).toEqual({ dataLanguage: 'ts' });
    expect(render({ verdict: 'report' }, 'What ESLint prints').pre.properties).toEqual({ dataLanguage: 'ts' });
    expect(render({ verdict: 'bad' }, undefined).pre.properties).toEqual({ dataLanguage: 'ts' });
  });
});
