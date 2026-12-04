import { ruleTester } from '@noctcore/eslint-test-utils';

import { queryClientExplicitRetryRule } from '../../src/rules/query-client-explicit-retry';

const FILE = 'src/lib/queryClient.ts';

ruleTester.run('query-client-explicit-retry', queryClientExplicitRetryRule, {
  valid: [
    {
      code: 'const client = new QueryClient({ defaultOptions: { queries: { retry: shouldRetryQuery } } });',
      filename: FILE,
    },
    {
      code: 'const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 5000 } } });',
      filename: FILE,
    },
    // Retry given as a function or a number.
    {
      code: 'const client = new QueryClient({ defaultOptions: { queries: { retry: (n, e) => n < 2 } } });',
      filename: FILE,
    },
    // Opaque config: not claimed.
    { code: 'const client = new QueryClient(config);', filename: FILE },
    { code: 'const client = new QueryClient(makeConfig());', filename: FILE },
    { code: 'const client = new QueryClient({ ...base });', filename: FILE },
    { code: 'const client = new QueryClient({ defaultOptions: base });', filename: FILE },
    { code: 'const client = new QueryClient({ defaultOptions: { ...base } });', filename: FILE },
    { code: 'const client = new QueryClient({ defaultOptions: { queries: base } });', filename: FILE },
    {
      code: 'const client = new QueryClient({ defaultOptions: { queries: { ...base } } });',
      filename: FILE,
    },
    // Computed key that cannot be read.
    {
      code: 'const client = new QueryClient({ defaultOptions: { queries: { [key]: 1 } } });',
      filename: FILE,
    },
    // A string-literal key counts.
    {
      code: "const client = new QueryClient({ defaultOptions: { queries: { 'retry': 1 } } });",
      filename: FILE,
    },
    // A member-expression namespace import.
    {
      code: 'const client = new rq.QueryClient({ defaultOptions: { queries: { retry: 0 } } });',
      filename: FILE,
    },
    // Other constructors.
    { code: 'const cache = new QueryCache();', filename: FILE },
    // Wrapped config that still sets retry.
    {
      code: 'const client = new QueryClient({ defaultOptions: { queries: { retry: 1 } } } satisfies QueryClientConfig);',
      filename: FILE,
    },
  ],
  invalid: [
    {
      code: 'const client = new QueryClient();',
      filename: FILE,
      errors: [{ messageId: 'missingRetry', line: 1, column: 16 }],
    },
    {
      code: 'const client = new QueryClient({});',
      filename: FILE,
      errors: [{ messageId: 'missingRetry' }],
    },
    {
      code: 'const client = new QueryClient({ defaultOptions: { queries: { staleTime: 0 } } });',
      filename: FILE,
      errors: [{ messageId: 'missingRetry' }],
    },
    {
      code: 'const client = new QueryClient({ defaultOptions: {} });',
      filename: FILE,
      errors: [{ messageId: 'missingRetry' }],
    },
    // Only mutations.retry is set; it defaults to 0 and does not matter.
    {
      code: 'const client = new QueryClient({ defaultOptions: { mutations: { retry: 2 } } });',
      filename: FILE,
      errors: [{ messageId: 'missingRetry' }],
    },
    {
      code: 'const client = new rq.QueryClient();',
      filename: FILE,
      errors: [{ messageId: 'missingRetry' }],
    },
    {
      code: 'const client = new QueryClient({ defaultOptions: { queries: { staleTime: 0 } } } as QueryClientConfig);',
      filename: FILE,
      errors: [{ messageId: 'missingRetry' }],
    },
  ],
});
