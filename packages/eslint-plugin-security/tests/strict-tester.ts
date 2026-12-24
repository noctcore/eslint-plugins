import { ruleTester } from '@noctcore/eslint-test-utils';

import type { noUserControlledFetchUrlRule } from '../src/rules/no-user-controlled-fetch-url';
import type { noUserControlledRedirectRule } from '../src/rules/no-user-controlled-redirect';

type UrlRule = typeof noUserControlledFetchUrlRule | typeof noUserControlledRedirectRule;
interface Case {
  readonly code: string;
  readonly filename?: string;
  readonly options?: readonly [object];
}

/**
 * Runs the cases of a URL rule with `strict` on, so they pin what the rule can
 * prove fixed. `rules/request-urls-default.test.ts` pins the default level.
 */
export const strictTester = {
  run(name: string, rule: UrlRule, cases: { readonly valid: readonly (string | Case)[]; readonly invalid: readonly Case[] }): void {
    const strict = (test: string | Case): Case => {
      const known = typeof test === 'string' ? { code: test } : test;
      return { ...known, options: [{ strict: true, ...known.options?.[0] }] };
    };
    ruleTester.run(`${name} (strict)`, rule as never, {
      valid: cases.valid.map(strict) as never,
      invalid: cases.invalid.map(strict) as never,
    });
  },
};
