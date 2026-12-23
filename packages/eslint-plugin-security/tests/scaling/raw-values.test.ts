import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
import { Linter, type SourceCode } from 'eslint';
import { describe, expect, it } from 'vitest';

import { noUserControlledRedirectRule } from '../../src/rules/no-user-controlled-redirect';

/*
 * A raw request value checked and handed on many times before one redirect. The hand-offs are listed
 * once per binding, and a check above the last of them is refused without reading the references
 * again. Each sample lints a parsed file, so it times the rule and not the parser.
 */
describe('no-user-controlled-redirect: many hand-offs of one checked name', () => {
  const linter = new Linter({ configType: 'flat' });
  const config = [
    {
      plugins: { s: { rules: { redirect: noUserControlledRedirectRule } } },
      rules: { 's/redirect': 'error' },
    },
  ];
  const parsed = (count: number): SourceCode => {
    const step = String.raw`if (busy) { logger.info(x); return; } if (!/^\/[a-z]+$/.test(x)) return; mutate(x);`;
    const steps = Array.from({ length: count }, () => step);
    const code = `app.get('/', (req, res) => { const x = req.query.next; ${steps.join('\n')} res.redirect(x); });`;
    expect(linter.verify(code, config as never)).toHaveLength(1);
    return linter.getSourceCode();
  };

  it('stays near-linear in checks times hand-offs', () => {
    expectLinearScaling(parsed(250), parsed(2000), (sourceCode) => {
      expect(linter.verify(sourceCode, config as never)).toHaveLength(1);
    });
  }, 60_000);
});
