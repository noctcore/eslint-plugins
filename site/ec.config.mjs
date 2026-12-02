import { defineEcConfig } from '@astrojs/starlight/expressive-code';

import { codeConfig } from './src/styles/code-theme.mjs';

/**
 * The rule docs mark every example ` ```ts bad ` or ` ```ts good `, and
 * scripts/sync.ts carries that through as `verdict=bad|good` fence meta. This
 * plugin turns it into a class on the rendered block so components.css can give the
 * two a different frame, label colour and marker. Rendered identically, a reader
 * cannot tell which snippet is the one not to write.
 */
function pluginVerdict() {
  return {
    name: 'noctcore-verdict',
    hooks: {
      postprocessRenderedBlock: ({ codeBlock, renderData }) => {
        const verdict = codeBlock.metaOptions.getString('verdict');
        if (verdict !== 'bad' && verdict !== 'good' && verdict !== 'report') return;
        const props = renderData.blockAst.properties;
        const existing = Array.isArray(props.className) ? props.className : [];
        props.className = [...existing, `verdict-${verdict}`];
        props.dataVerdict = verdict;
      },
    },
  };
}

/** The first element under `node` (itself included) that `test` accepts. */
function findElement(node, test) {
  if (node.type === 'element' && test(node)) return node;
  for (const child of node.children ?? []) {
    const found = findElement(child, test);
    if (found) return found;
  }
  return null;
}

const span = (className, value, extra = {}) => ({
  type: 'element',
  tagName: 'span',
  properties: { className: [className], ...extra },
  children: [{ type: 'text', value }],
});

/**
 * Splits a verdict frame title (`Incorrect · src/a/b/File.tsx · 2 reports`) into
 * parts, so that on a phone the start of the path can shrink to an ellipsis
 * while the verdict, the last folder and file name, and the count stay whole
 * (components.css, "frame titles"). The text is unchanged, so screen readers and
 * copy still get the full path, and the title attribute shows it on hover.
 */
export function splitFrameTitle(title) {
  const parts = title.split(' · ');
  const [verdict, path, ...rest] = parts;
  if (!path || !path.includes('/')) return null;
  const segments = path.split('/');
  const tail = segments.slice(-2).join('/');
  const head = path.slice(0, path.length - tail.length);
  return { verdict, head, tail, rest };
}

/** Builds the base region label for a code block's `<pre>`. */
function regionLabelFor(title, verdict, language) {
  if (title) return verdict === 'report' ? title : `${title}, code`;
  const lang = typeof language === 'string' ? language.trim() : '';
  if (!lang || lang === 'text' || lang === 'plaintext') return 'Code';
  return `${lang} code`;
}

/**
 * Also hands every code frame its base label, as `data-region-label`.
 * Expressive Code makes a `<pre>` that scrolls sideways a focusable
 * `role="region"` in the browser, and takes the role away when the code fits.
 * A `<pre>` with no role may not carry `aria-label`, and the build cannot know
 * which frames will scroll, so the label waits in a data attribute and
 * src/lib/aria.ts deduplicates repeated labels on the page and turns them into
 * `aria-label` for as long as the role is there.
 */
export function pluginFrameTitle() {
  return {
    name: 'noctcore-frame-title',
    hooks: {
      // The frames plugin adds the title after the block hooks run, so this
      // works on the finished group.
      postprocessRenderedBlockGroup: ({ renderedGroupContents }) => {
        for (const { codeBlock, renderedBlockAst } of renderedGroupContents) {
          const verdict = codeBlock.metaOptions.getString('verdict');
          const text = codeBlock.props.title;
          const pre = findElement(renderedBlockAst, (n) => n.tagName === 'pre');
          if (pre) {
            const language = codeBlock.language ?? pre.properties?.dataLanguage;
            pre.properties.dataRegionLabel = regionLabelFor(text, verdict, language);
          }
          if (verdict !== 'bad' && verdict !== 'good') continue;
          if (!text) continue;
          const title = findElement(renderedBlockAst, (n) => (n.properties?.className ?? []).includes('title'));
          const split = splitFrameTitle(text);
          if (!title || !split) continue;
          title.properties.title = text;
          title.children = [
            span('t-verdict', `${split.verdict} · `),
            span('t-head', split.head),
            span('t-tail', split.tail),
            ...split.rest.map((part) => span('t-rest', ` · ${part}`)),
          ];
        }
      },
    },
  };
}

export default defineEcConfig({
  ...codeConfig(),
  plugins: [pluginVerdict(), pluginFrameTitle()],
});
