import { ruleTester } from '@noctcore/eslint-test-utils';

import { noRealNetworkInUnitTestsRule } from '../../src/rules/no-real-network-in-unit-tests';

const unit = 'src/api/client.test.ts';

ruleTester.run('no-real-network-in-unit-tests', noRealNetworkInUnitTestsRule, {
  valid: [
    // Not a test file.
    { filename: 'src/api/client.ts', code: "await fetch('https://example.com');" },
    // Integration and e2e files may hit the network.
    { filename: 'src/api/client.integration.test.ts', code: "await fetch('https://example.com');" },
    { filename: 'test/app.e2e-spec.ts', code: "await fetch('http://localhost:3000');" },
    { filename: 'tests/integration/client.test.ts', code: "await axios.get('/x');" },
    // A local test double named `fetch` is not the network.
    {
      filename: unit,
      code: "const fetch = vi.fn(); await fetch('/x');",
    },
    // Globals swapped for doubles.
    { filename: unit, code: "vi.stubGlobal('fetch', vi.fn()); await fetch('/x');" },
    { filename: unit, code: "jest.spyOn(globalThis, 'fetch'); await fetch('/x');" },
    { filename: unit, code: "global.fetch = jest.fn(); await fetch('/x');" },
    // Mocked modules.
    { filename: unit, code: "import axios from 'axios'; vi.mock('axios'); await axios.get('/x');" },
    {
      filename: unit,
      code: "import fetch from 'node-fetch'; jest.mock('node-fetch'); await fetch('/x');",
    },
    // A method that merely shares a name.
    { filename: unit, code: "await repository.fetch(1); await store.get('k');" },
    // Configured: a custom integration marker.
    {
      filename: 'src/api/client.live.test.ts',
      code: "await fetch('https://example.com');",
      options: [{ integrationMarkers: ['.live.'] }],
    },
    // A file that imports from MSW runs against its mock server.
    {
      filename: unit,
      code: "import { http } from 'msw'; server.use(http.get(url, ok)); await fetch(url);",
    },
    {
      filename: unit,
      code: "import { setupServer } from 'msw/node'; await expect(fetch('http://127.0.0.1:4000/x')).rejects.toThrow();",
    },
    {
      filename: unit,
      code: "import { setupWorker } from 'msw/browser'; import axios from 'axios'; await axios.get('/x');",
    },
    // The file starts a server itself, and the request goes to it.
    ...[
      "const server = app.listen(0); await fetch(`http://127.0.0.1:${port}/me`);",
      "await server.listen({ port: 0 }); await fetch(url);",
      "server.listen(0, done); await fetch('http://localhost:3000/me');",
      "await app.listen(0); await fetch('http://[::1]:3000/me'); await fetch(`${base}/me`);",
      "import http from 'node:http'; const s = http.createServer(handler); await start(s); await fetch(url);",
      "import { createServer } from 'https'; await start(createServer(handler)); await fetch(`https://${host}/`);",
    ].map((code) => ({ filename: unit, code })),
  ],
  invalid: [
    // A server of its own does not answer for another host.
    ...[
      "app.listen(0); await fetch('https://api.example.com/me');",
      "app.listen(0); await fetch(`https://api.example.com/${id}`);",
      "app.listen(0); await fetch('//cdn.example.com/x');",
      "app.listen(0); await fetch('http://localhost.example.com/x');",
      "app.listen(0); await fetch('https://api.example.com/' + id);",
      "app.listen(0); await fetch(new URL('https://api.example.com/x'));",
      // These start no server: no port is written.
      "history.listen(onChange); await fetch(url);",
      "channel.listen(EVENT, onEvent); await fetch(url);",
      "listener.listen({ actionCreator, effect }); await fetch(url);",
      "import { server } from './server'; server.listen(); await fetch(url);",
      "emitter.listen('ready', onReady); await fetch(url);",
      "history.listen((location) => log(location)); await fetch(url);",
      "const server = createServer(); await fetch(url);",
      "import { createServer } from './mcp'; createServer(); await fetch(url);",
    ].map((code) => ({ filename: unit, code, errors: [{ messageId: 'realNetworkInUnitTest' as const }] })),
    { filename: unit, code: "import { type HttpHandler } from 'msw'; await fetch('/x');", errors: [{ messageId: 'realNetworkInUnitTest' }] },
    { filename: unit, code: "import { type HttpHandler, type RequestHandler } from 'msw'; await fetch('/x');", errors: [{ messageId: 'realNetworkInUnitTest' }] },
    // Loopback is not a mock, and mocks of other modules do not cover the network.
    {
      filename: unit,
      code: "vi.mock('./db'); vi.mock('./log'); await fetch('http://127.0.0.1:9229/json');",
      errors: [{ messageId: 'realNetworkInUnitTest' }],
    },
    // Only MSW itself: a local `http.get` and a module that merely starts with the same letters.
    {
      filename: unit,
      code: "import { http } from './http'; import x from 'mswjs-data'; http.get(url, ok); await fetch(url);",
      errors: [{ messageId: 'realNetworkInUnitTest' }],
    },
    // A type import loads no mock server.
    {
      filename: unit,
      code: "import type { RequestHandler } from 'msw'; await fetch('/x');",
      errors: [{ messageId: 'realNetworkInUnitTest' }],
    },
    // Configured: MSW imports are not trusted.
    {
      filename: unit,
      code: "import { http } from 'msw'; await fetch('/x');",
      options: [{ mockServerModules: [] }],
      errors: [{ messageId: 'realNetworkInUnitTest' }],
    },
    {
      filename: unit,
      code: "import { setupServer } from 'msw/node'; setupServer().listen({ onUnhandledRequest: 'bypass' }); await fetch(url);",
      options: [{ mockServerModules: [] }],
      errors: [{ messageId: 'realNetworkInUnitTest' }],
    },
    {
      filename: unit,
      code: "await fetch('https://example.com');",
      errors: [{ messageId: 'realNetworkInUnitTest', data: { callee: 'fetch' } }],
    },
    {
      filename: unit,
      code: "await globalThis.fetch('https://example.com');",
      errors: [{ messageId: 'realNetworkInUnitTest', data: { callee: 'fetch' } }],
    },
    {
      filename: unit,
      code: "import axios from 'axios'; await axios.post('/x', {}); await axios({ url: '/y' });",
      errors: [
        { messageId: 'realNetworkInUnitTest', data: { callee: 'axios.post' } },
        { messageId: 'realNetworkInUnitTest', data: { callee: 'axios' } },
      ],
    },
    // An imported real client is still the network.
    {
      filename: unit,
      code: "import fetch from 'node-fetch'; await fetch('/x');",
      errors: [{ messageId: 'realNetworkInUnitTest' }],
    },
    // Mocking an unrelated module does not help.
    {
      filename: unit,
      code: "vi.mock('./db'); await fetch('/x');",
      errors: [{ messageId: 'realNetworkInUnitTest' }],
    },
    // An outside host is read through a type wrapper, a `Request`, `.href` and a URL base.
    ...[
      "fetch('https://api.example.com/x' as string)",
      "fetch(new Request('https://api.example.com/x'))",
      "fetch(new URL('https://api.example.com/x').href)",
      "fetch(new URL('/x', 'https://api.example.com'))",
      "fetch(new URL(path, 'https://api.example.com'))",
    ].map((call) => ({
      filename: unit,
      code: `app.listen(0); await ${call};`,
      errors: [{ messageId: 'realNetworkInUnitTest' as const }],
    })),
    // Configured: extra network callee and client.
    {
      filename: 'src/web/page.spec.tsx',
      code: "import ky from 'ky'; await ky.get('/x'); await request('/y');",
      options: [{ networkCallees: ['request'], httpClients: ['ky'] }],
      errors: [
        { messageId: 'realNetworkInUnitTest', data: { callee: 'ky.get' } },
        { messageId: 'realNetworkInUnitTest', data: { callee: 'request' } },
      ],
    },
  ],
});
