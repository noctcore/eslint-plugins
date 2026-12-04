import { ruleTester } from '@noctcore/eslint-test-utils';

import { queryClientExplicitRetryRule } from '../../src/rules/query-client-explicit-retry';

const FILE = 'src/lib/queryClient.ts';
const IMPORT = "import { QueryClient } from '@tanstack/react-query';\n";
const NS = "import * as rq from '@tanstack/react-query';\n";

ruleTester.run('query-client-explicit-retry', queryClientExplicitRetryRule, {
  valid: [
    {
      code: IMPORT + 'const client = new QueryClient({ defaultOptions: { queries: { retry: shouldRetryQuery } } });',
      filename: FILE,
    },
    {
      code: IMPORT + 'const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 5000 } } });',
      filename: FILE,
    },
    // Retry given as a function or a number.
    {
      code: IMPORT + 'const client = new QueryClient({ defaultOptions: { queries: { retry: (n, e) => n < 2 } } });',
      filename: FILE,
    },
    // Opaque config: not claimed.
    { code: IMPORT + 'const client = new QueryClient(config);', filename: FILE },
    { code: IMPORT + 'const client = new QueryClient(makeConfig());', filename: FILE },
    { code: IMPORT + 'const client = new QueryClient({ ...base });', filename: FILE },
    { code: IMPORT + 'const client = new QueryClient({ defaultOptions: base });', filename: FILE },
    { code: IMPORT + 'const client = new QueryClient({ defaultOptions: { ...base } });', filename: FILE },
    { code: IMPORT + 'const client = new QueryClient({ defaultOptions: { queries: base } });', filename: FILE },
    {
      code: IMPORT + 'const client = new QueryClient({ defaultOptions: { queries: { ...base } } });',
      filename: FILE,
    },
    // Computed key that cannot be read.
    {
      code: IMPORT + 'const client = new QueryClient({ defaultOptions: { queries: { [key]: 1 } } });',
      filename: FILE,
    },
    // A string-literal key counts.
    {
      code: IMPORT + "const client = new QueryClient({ defaultOptions: { queries: { 'retry': 1 } } });",
      filename: FILE,
    },
    // A member-expression namespace import.
    {
      code: NS + 'const client = new rq.QueryClient({ defaultOptions: { queries: { retry: 0 } } });',
      filename: FILE,
    },
    // Other constructors.
    { code: 'const cache = new QueryCache();', filename: FILE },
    // Wrapped config that still sets retry.
    {
      code: IMPORT + 'const client = new QueryClient({ defaultOptions: { queries: { retry: 1 } } } satisfies QueryClientConfig);',
      filename: FILE,
    },
    // Renamed import.
    {
      code: "import { QueryClient as QC } from 'react-query';\nconst c = new QC({ defaultOptions: { queries: { retry: 1 } } });",
      filename: FILE,
    },
    // A local class or another module is not a TanStack client.
    { code: 'class QueryClient {}\nconst c = new QueryClient();', filename: FILE },
    { code: "import { QueryClient } from './my-client';\nconst c = new QueryClient();", filename: FILE },
    { code: 'const c = new QueryClient();', filename: FILE },
    // A shadowing parameter or local is not the imported class.
    {
      code: IMPORT + 'function f(QueryClient) { return new QueryClient(); }',
      filename: FILE,
    },
    {
      code: IMPORT + 'function f() { class QueryClient {} return new QueryClient(); }',
      filename: FILE,
    },
    // require() of another module.
    {
      code: "const { QueryClient } = require('./my-client');\nconst c = new QueryClient();",
      filename: FILE,
    },
    // require() with a retry set.
    {
      code: "const { QueryClient } = require('@tanstack/react-query');\nconst c = new QueryClient({ defaultOptions: { queries: { retry: 0 } } });",
      filename: FILE,
    },
  ],
  invalid: [
    {
      code: "import { QueryClient } from '@tanstack/angular-query-experimental';\nconst c = new QueryClient();",
      filename: FILE,
      errors: [{ messageId: 'missingRetry' }],
    },
    {
      code: "const { QueryClient } = require('@tanstack/react-query');\nconst c = new QueryClient();",
      filename: FILE,
      errors: [{ messageId: 'missingRetry' }],
    },
    {
      code: "const rq = require('@tanstack/query-core');\nconst c = new rq.QueryClient();",
      filename: FILE,
      errors: [{ messageId: 'missingRetry' }],
    },
    // The import still counts inside a function that does not shadow it.
    {
      code: IMPORT + 'function make() { return new QueryClient(); }',
      filename: FILE,
      errors: [{ messageId: 'missingRetry' }],
    },
    // Renamed import, core package, vue flavour.
    {
      code: "import { QueryClient as QC } from '@tanstack/query-core';\nconst c = new QC();",
      filename: FILE,
      errors: [{ messageId: 'missingRetry' }],
    },
    {
      code: "import { QueryClient } from '@tanstack/vue-query';\nconst c = new QueryClient();",
      filename: FILE,
      errors: [{ messageId: 'missingRetry' }],
    },
    // undefined is no config.
    {
      code: IMPORT + 'const c = new QueryClient(undefined);',
      filename: FILE,
      errors: [{ messageId: 'missingRetry' }],
    },
    {
      code: IMPORT + 'const c = new QueryClient({ defaultOptions: undefined });',
      filename: FILE,
      errors: [{ messageId: 'missingRetry' }],
    },
    {
      code: IMPORT + 'const c = new QueryClient({ defaultOptions: { queries: { retry: undefined } } });',
      filename: FILE,
      errors: [{ messageId: 'missingRetry' }],
    },
    {
      code: IMPORT + 'const client = new QueryClient();',
      filename: FILE,
      errors: [{ messageId: 'missingRetry', line: 2, column: 16 }],
    },
    {
      code: IMPORT + 'const client = new QueryClient({});',
      filename: FILE,
      errors: [{ messageId: 'missingRetry' }],
    },
    {
      code: IMPORT + 'const client = new QueryClient({ defaultOptions: { queries: { staleTime: 0 } } });',
      filename: FILE,
      errors: [{ messageId: 'missingRetry' }],
    },
    {
      code: IMPORT + 'const client = new QueryClient({ defaultOptions: {} });',
      filename: FILE,
      errors: [{ messageId: 'missingRetry' }],
    },
    // Only mutations.retry is set; it defaults to 0 and does not matter.
    {
      code: IMPORT + 'const client = new QueryClient({ defaultOptions: { mutations: { retry: 2 } } });',
      filename: FILE,
      errors: [{ messageId: 'missingRetry' }],
    },
    {
      code: NS + 'const client = new rq.QueryClient();',
      filename: FILE,
      errors: [{ messageId: 'missingRetry' }],
    },
    {
      code: IMPORT + 'const client = new QueryClient({ defaultOptions: { queries: { staleTime: 0 } } } as QueryClientConfig);',
      filename: FILE,
      errors: [{ messageId: 'missingRetry' }],
    },
  ],
});
