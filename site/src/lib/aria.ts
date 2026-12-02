/**
 * ARIA the static HTML cannot carry, set in the browser by Footer.astro.
 *
 * Two things on a rule page depend on what the browser does with the markup:
 * whether a code frame scrolls sideways, and what a restacked table still is
 * to assistive technology. Both functions take the smallest slice of the DOM
 * they need, so scripts/aria.test.ts runs them without a browser.
 */

/** The attribute ec.config.mjs leaves on a code frame's `<pre>`. */
export const REGION_LABEL_ATTRIBUTE = 'data-region-label';

interface AttributeHolder {
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

/** Fallback base label for a `<pre>` that carries no `data-region-label`. */
function fallbackRegionLabel(pre: AttributeHolder): string {
  const language = pre.getAttribute('data-language')?.trim();
  if (!language || language === 'text' || language === 'plaintext') return 'Code';
  return `${language} code`;
}

/**
 * Ensures every code frame on a page has a unique `data-region-label`.
 * Frames without one get a fallback from `data-language`, and any label
 * shared by more than one frame is numbered in document order so scrolling
 * regions never collide under axe's `landmark-unique` rule.
 */
export function prepareRegionLabels(frames: Iterable<AttributeHolder>): void {
  const list = [...frames];
  const bases = list.map((pre) => pre.getAttribute(REGION_LABEL_ATTRIBUTE)?.trim() || fallbackRegionLabel(pre));

  const totals = new Map<string, number>();
  for (const base of bases) totals.set(base, (totals.get(base) ?? 0) + 1);

  const seen = new Map<string, number>();
  const used = new Set<string>();
  for (let i = 0; i < list.length; i++) {
    const pre = list[i]!;
    const base = bases[i]!;
    let label = base;
    if ((totals.get(base) ?? 0) > 1 || used.has(label)) {
      let count = (seen.get(base) ?? 0) + 1;
      label = `${base} (${count})`;
      while (used.has(label)) {
        count++;
        label = `${base} (${count})`;
      }
      seen.set(base, count);
    }
    used.add(label);
    if (pre.getAttribute(REGION_LABEL_ATTRIBUTE) !== label) {
      pre.setAttribute(REGION_LABEL_ATTRIBUTE, label);
    }
  }
}

/**
 * Gives a code frame its `aria-label` while it is a region, and takes it away
 * when it is not. Expressive Code adds `role="region"` to a `<pre>` that
 * scrolls sideways and removes it when the code fits; a `<pre>` with no role
 * may not be named.
 */
export function syncRegionLabel(pre: AttributeHolder): void {
  const label = pre.getAttribute(REGION_LABEL_ATTRIBUTE);
  if (label && pre.getAttribute('role') === 'region') {
    if (pre.getAttribute('aria-label') !== label) pre.setAttribute('aria-label', label);
  } else if (pre.getAttribute('aria-label') !== null) {
    pre.removeAttribute('aria-label');
  }
}

interface TableLike extends AttributeHolder {
  querySelectorAll(selector: string): Iterable<AttributeHolder>;
}

/** The role each table element has by default, by selector. */
const TABLE_ROLES: readonly (readonly [selector: string, role: string])[] = [
  ['thead, tbody, tfoot', 'rowgroup'],
  ['tr', 'row'],
  ['th', 'columnheader'],
  ['td', 'cell'],
];

/**
 * Writes a table's own roles out as attributes. On a phone the options table
 * is restacked with `display: block` and `display: flex`, and a browser that
 * derives table semantics from the layout then stops exposing rows, cells and
 * their headers. An explicit role holds whatever the layout is, and repeats
 * what the element already is when the layout is a table.
 */
export function restoreTableRoles(table: TableLike): void {
  table.setAttribute('role', 'table');
  for (const [selector, role] of TABLE_ROLES) {
    for (const element of table.querySelectorAll(selector)) element.setAttribute('role', role);
  }
}
