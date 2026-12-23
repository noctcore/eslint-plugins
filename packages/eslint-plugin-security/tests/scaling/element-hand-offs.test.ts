import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

import { noUnescapedHtmlResponseRule } from '../../src/rules/no-unescaped-html-response';
import { requireSanitizedHtmlRule } from '../../src/rules/require-sanitized-html';

/*
 * Every element with a markup prop asks where the variable it is bound to goes, so many elements,
 * references, aliases and repeated declarations in one file must stay linear.
 */
describe('elements with markup that are kept in variables', () => {
  const linter = new Linter({ configType: 'flat' });
  const config = [
    {
      languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
      plugins: { s: { rules: { html: requireSanitizedHtmlRule, response: noUnescapedHtmlResponseRule } } },
    },
  ];
  const repeat = (count: number, line: (index: number) => string): string =>
    Array.from({ length: count }, (_, index) => line(index)).join('\n');
  const prop = `dangerouslySetInnerHTML={{ __html: '<b>x</b>' }}`;

  // Parsed in every sample: the answer is cached per element, so a parsed file would only time the cache.
  const lint = (code: string): void => {
    expect(linter.verify(code, [...config, { rules: { 's/html': 'error' } }] as never)).toHaveLength(0);
  };

  it('stays near-linear in elements, references and aliases', () => {
    const file = (count: number): string => `
      ${repeat(count, (i) => `const a${String(i)} = <p ${prop} />; console.log(a${String(i)}.props.id, a${String(i)});`)}
      const e0 = <p ${prop} />;
      ${repeat(count, (i) => `const e${String(i + 1)} = e${String(i)}; console.log(e0, e0.props.title);`)}`;
    expectLinearScaling(file(250), file(2000), lint);
  }, 60_000);

  // One variable with many elements, and one callee with many declarations.
  it.each([
    ['element', `var el = <p ${prop} />; console.log(el);`],
    ['callee', `var log = function () {}; log(e0);`],
  ])('stays near-linear when the %s is declared again and again', (_name, line) => {
    const file = (count: number): string => `const e0 = <p ${prop} />;\n${repeat(count, () => line)}`;
    expectLinearScaling(file(500), file(4000), lint);
  }, 60_000);

  // Each render call judges the element again: without the cache per element this is calls times references.
  it('reads the references of an element once for all the calls that render it', () => {
    const rules = [...config, { rules: { 's/response': 'error' } }] as never;
    const parsed = (count: number) => {
      const renders = Array.from({ length: count }, () => 'renderToString(el)').join(', ');
      const code = `import { renderToString } from 'react-dom/server'; app.get('/', (req, res) => { const el = <p ${prop} />; res.send(['<main>', ${renders}].join('')); });`;
      expect(linter.verify(code, rules)).toHaveLength(0);
      return linter.getSourceCode();
    };
    expectLinearScaling(parsed(500), parsed(4000), (sourceCode) => {
      expect(linter.verify(sourceCode, rules)).toHaveLength(0);
    });
  }, 60_000);
});
