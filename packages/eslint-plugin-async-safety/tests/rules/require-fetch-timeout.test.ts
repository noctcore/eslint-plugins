import { ruleTester } from '@noctcore/eslint-test-utils';

import { requireFetchTimeoutRule } from '../../src/rules/require-fetch-timeout';

// One wrapper list, declared once and passed to all three fetch rules.
const FETCH_CALLEES = ['fetch', 'http.fetchWithCsrfRetry'];

ruleTester.run('require-fetch-timeout', requireFetchTimeoutRule, {
  valid: [
    // A signal is present.
    { code: `fetch(url, { signal: controller.signal });` },
    { code: `fetch(url, { signal: AbortSignal.timeout(1000) });` },
    // Shorthand signal.
    { code: `fetch(url, { signal });` },
    // A `timeout` option counts for a configured wrapper.
    { code: `got(url, { timeout: 5000 });`, options: [{ callees: ['got'] }] },
    // A locally built options object that already carries a signal.
    {
      code: `const init = { method: 'POST', body, signal: AbortSignal.timeout(5000) }; await fetch(url, init);`,
    },
    // A spread inside the local object keeps the skip: the base may set a signal.
    { code: `const init = { ...base }; await fetch(url, init);` },
    { code: `const init = { method: 'POST', ...base }; await fetch(url, init);` },
    // Not a plain non-exported `const` object literal.
    { code: `let init = { method: 'POST' }; await fetch(url, init);` },
    { code: `function send(url, init) { return fetch(url, init); }` },
    { code: `const init = build(); await fetch(url, init);` },
    { code: `export const init = { method: 'POST' }; await fetch(url, init);` },
    { code: `const init = { method: 'POST' }; export { init }; await fetch(url, init);` },
    // Any other use of the binding keeps it opaque: written, aliased, or handed away.
    { code: `const init = { method: 'POST' }; init.signal = signal; await fetch(url, init);` },
    { code: `const init = { method: 'POST' }; init['signal'] = signal; await fetch(url, init);` },
    { code: `const init = { method: 'POST' }; delete init.method; await fetch(url, init);` },
    { code: `const init = { n: 0 }; init.n++; await fetch(url, init);` },
    { code: `const init = { method: 'POST' }; Object.assign(init, { signal }); await fetch(url, init);` },
    { code: `const init = { method: 'POST' }; attachSignal(init); await fetch(url, init);` },
    { code: `const init = { method: 'POST' }; Reflect.set(init, 'signal', signal); await fetch(url, init);` },
    { code: `const init = { method: 'POST' }; Object.defineProperty(init, 'signal', { value: signal }); await fetch(url, init);` },
    { code: `const init = { method: 'POST' }; const a = init; a.signal = signal; await fetch(url, init);` },
    { code: `const init = { method: 'POST' }; init!.signal = signal; await fetch(url, init);` },
    { code: `const init = { method: 'POST' }; (init as any).signal = signal; await fetch(url, init);` },
    { code: `const init = { method: 'POST' }; ({ a: init.signal } = other); await fetch(url, init);` },
    { code: `const init = { method: 'POST' }; [init.signal] = list; await fetch(url, init);` },
    { code: `const init = { method: 'POST' }; for (init.signal of list) {} await fetch(url, init);` },
    // A method call may mutate the object; an unreadable key or `__proto__` may carry a signal.
    { code: `const init = { setSignal(s) {} }; init.setSignal(s); await fetch(url, init);` },
    { code: `const K = 'signal'; const init = { [K]: ctrl.signal }; await fetch(url, init);` },
    { code: `const init = { __proto__: base }; await fetch(url, init);` },
    { code: `const init = { ['signal']: ctrl.signal }; await fetch(url, init);` },
    // The same unreadable keys in an inline literal are skipped too.
    { code: `fetch(url, { [K]: ctrl.signal });` },
    { code: `fetch(url, { __proto__: base });` },
    // A second fetch using the same binding also makes it a shared bag.
    { code: `const init = { method: 'POST' }; await fetch(a, init); await fetch(b, init);` },
    // A wrapper's arguments are never resolved: a local body or config bag is not an options slot.
    {
      code: `const body = { a: 1 }; axios.post(url, body, config);`,
      options: [{ fetchCallees: ['axios.post'] }],
    },
    {
      code: `const config = { url: '/x' }; got(config);`,
      options: [{ callees: ['got'] }],
    },
    {
      code: `const config = { timeout: 5000 }; got(url, config);`,
      options: [{ callees: ['got'] }],
    },
    // Opaque options bag (identifier) — may already set a signal → not our call to make.
    { code: `fetch(url, opts);` },
    // Spread argument — opaque.
    { code: `fetch(url, ...rest);` },
    // Spread inside the options object — opaque.
    { code: `fetch(url, { ...base });` },
    // A Request built in view may carry its own signal.
    { code: `fetch(new Request(url, { signal }));` },
    { code: `const request = new Request(url, { signal }); fetch(request);` },
    // A wrapper's lone identifier argument may be its config bag.
    { code: `got(url);`, options: [{ callees: ['got'] }] },
    // Not the global fetch.
    { code: `this.fetch('https://x');` },
    { code: `client.fetch('https://x');` },
    // A configured wrapper called with an opaque config identifier.
    { code: `axios(config);`, options: [{ callees: ['axios'] }] },
    { code: `undici.request('https://x', { signal });`, options: [{ callees: ['undici.request'] }] },
    // The standard option name, and the deprecated alias combined with it.
    { code: `got(url);`, options: [{ fetchCallees: ['got'] }] },
    {
      code: `undici.request('https://x', { signal }); got('https://y', { timeout: 1 });`,
      options: [{ fetchCallees: ['undici.request'], callees: ['got'] }],
    },
  ],
  invalid: [
    {
      // Shorthand and computed `__proto__` are ordinary own properties, not a prototype.
      code: `fetch(url, { __proto__ });`,
      errors: [{ messageId: 'missingTimeout', suggestions: [{ messageId: 'addTimeout', output: `fetch(url, { signal: AbortSignal.timeout(10000), __proto__ });` }] }],
    },
    {
      code: `fetch(url, { ['__proto__']: base });`,
      errors: [{ messageId: 'missingTimeout', suggestions: [{ messageId: 'addTimeout', output: `fetch(url, { signal: AbortSignal.timeout(10000), ['__proto__']: base });` }] }],
    },
    {
      // retry loop: one signal built at the declaration would be shared by every pass.
      code: `const init = { method: 'POST' }; for (let i = 0; i < 3; i++) { try { return await fetch(url, init); } catch {} }`,
      errors: [
        {
          messageId: 'missingTimeout',
          suggestions: [{ messageId: 'addTimeout', output: `const init = { method: 'POST' }; for (let i = 0; i < 3; i++) { try { return await fetch(url, { ...init, signal: AbortSignal.timeout(10000) }); } catch {} }` }],
        },
      ],
    },
    {
      // polling loop: one signal built at the declaration would be shared by every pass.
      code: `const init = { method: 'GET' }; while (!done) { await fetch(url, init); }`,
      errors: [
        {
          messageId: 'missingTimeout',
          suggestions: [{ messageId: 'addTimeout', output: `const init = { method: 'GET' }; while (!done) { await fetch(url, { ...init, signal: AbortSignal.timeout(10000) }); }` }],
        },
      ],
    },
    {
      // pagination loop: one signal built at the declaration would be shared by every pass.
      code: `const init = { method: 'GET' }; for (const page of pages) { await fetch(page, init); }`,
      errors: [
        {
          messageId: 'missingTimeout',
          suggestions: [{ messageId: 'addTimeout', output: `const init = { method: 'GET' }; for (const page of pages) { await fetch(page, { ...init, signal: AbortSignal.timeout(10000) }); }` }],
        },
      ],
    },
    {
      code: `const init = { method: 'POST', body }; await fetch(url, init);`,
      errors: [
        {
          messageId: 'missingTimeout',
          suggestions: [
            {
              messageId: 'addTimeout',
              output: `const init = { method: 'POST', body }; await fetch(url, { ...init, signal: AbortSignal.timeout(10000) });`,
            },
          ],
        },
      ],
    },
    {
      // Plain property reads do not make the binding opaque.
      code: `const init = { method: 'POST' }; log(init.method, init['method']); await fetch(url, init);`,
      errors: [
        {
          messageId: 'missingTimeout',
          suggestions: [
            {
              messageId: 'addTimeout',
              output: `const init = { method: 'POST' }; log(init.method, init['method']); await fetch(url, { ...init, signal: AbortSignal.timeout(10000) });`,
            },
          ],
        },
      ],
    },
    {
      // A declaration in an outer scope must not get a load-time signal: the suggestion is at the call.
      code: `const init = {}; export async function get() { return fetch(url, init); }`,
      errors: [
        {
          messageId: 'missingTimeout',
          suggestions: [
            {
              messageId: 'addTimeout',
              output: `const init = {}; export async function get() { return fetch(url, { ...init, signal: AbortSignal.timeout(10000) }); }`,
            },
          ],
        },
      ],
    },
    {
      code: `http.fetchWithCsrfRetry('/api/users');`,
      options: [{ fetchCallees: FETCH_CALLEES }],
      errors: [
        {
          messageId: 'missingTimeout',
          suggestions: [
            {
              messageId: 'addTimeout',
              output: `http.fetchWithCsrfRetry('/api/users', { signal: AbortSignal.timeout(10000) });`,
            },
          ],
        },
      ],
    },
    {
      code: `got('https://y');`,
      options: [{ fetchCallees: ['undici.request'], callees: ['got'] }],
      errors: [
        {
          messageId: 'missingTimeout',
          suggestions: [
            { messageId: 'addTimeout', output: `got('https://y', { signal: AbortSignal.timeout(10000) });` },
          ],
        },
      ],
    },
    // Bare string URL, no options — suggestion appends an options object.
    {
      code: `fetch('https://api.example.com');`,
      errors: [
        {
          messageId: 'missingTimeout',
          suggestions: [
            {
              messageId: 'addTimeout',
              output: `fetch('https://api.example.com', { signal: AbortSignal.timeout(10000) });`,
            },
          ],
        },
      ],
    },
    // Empty options object — suggestion fills it.
    {
      code: `fetch('https://x', {});`,
      errors: [
        {
          messageId: 'missingTimeout',
          suggestions: [
            {
              messageId: 'addTimeout',
              output: `fetch('https://x', { signal: AbortSignal.timeout(10000) });`,
            },
          ],
        },
      ],
    },
    // Options object with unrelated keys — suggestion inserts before the first prop.
    {
      code: `fetch('https://x', { method: 'POST' });`,
      errors: [
        {
          messageId: 'missingTimeout',
          suggestions: [
            {
              messageId: 'addTimeout',
              output: `fetch('https://x', { signal: AbortSignal.timeout(10000), method: 'POST' });`,
            },
          ],
        },
      ],
    },
    // An options object with a variable URL still reports — the object is visible.
    {
      code: `fetch(url, { method: 'POST' });`,
      errors: [
        {
          messageId: 'missingTimeout',
          suggestions: [
            {
              messageId: 'addTimeout',
              output: `fetch(url, { signal: AbortSignal.timeout(10000), method: 'POST' });`,
            },
          ],
        },
      ],
    },
    // Template-literal URL, no options.
    {
      code: 'fetch(`https://x/${id}`);',
      errors: [
        {
          messageId: 'missingTimeout',
          suggestions: [
            {
              messageId: 'addTimeout',
              output: 'fetch(`https://x/${id}`, { signal: AbortSignal.timeout(10000) });',
            },
          ],
        },
      ],
    },
    // Custom default timeout flows into the suggestion + message.
    {
      code: `fetch('https://x');`,
      options: [{ defaultTimeoutMs: 3000 }],
      errors: [
        {
          messageId: 'missingTimeout',
          data: { callee: 'fetch', ms: 3000 },
          suggestions: [
            {
              messageId: 'addTimeout',
              output: `fetch('https://x', { signal: AbortSignal.timeout(3000) });`,
            },
          ],
        },
      ],
    },
    // A configured wrapper with a visible signal-free options object.
    {
      code: `undici.request('https://x', { method: 'GET' });`,
      options: [{ callees: ['undici.request'] }],
      errors: [
        {
          messageId: 'missingTimeout',
          data: { callee: 'undici.request', ms: 10000 },
          suggestions: [
            {
              messageId: 'addTimeout',
              output: `undici.request('https://x', { signal: AbortSignal.timeout(10000), method: 'GET' });`,
            },
          ],
        },
      ],
    },
      // A variable URL with no options: the first argument of fetch is never the options.
    {
      code: `async function load(url: string) { return fetch(url); }`,
      errors: [
        {
          messageId: 'missingTimeout',
          suggestions: [
            {
              messageId: 'addTimeout',
              output: `async function load(url: string) { return fetch(url, { signal: AbortSignal.timeout(10000) }); }`,
            },
          ],
        },
      ],
    },
    // A Request whose origin is not visible is not exempt.
    {
      code: `fetch(request);`,
      errors: [{ messageId: 'missingTimeout', suggestions: [{ messageId: 'addTimeout', output: `fetch(request, { signal: AbortSignal.timeout(10000) });` }] }],
    },
    // \`timeout\` is not a fetch option, so it does not bound a fetch.
    {
      code: `fetch('/api', { timeout: 5 });`,
      errors: [
        {
          messageId: 'missingTimeout',
          suggestions: [{ messageId: 'addTimeout', output: `fetch('/api', { signal: AbortSignal.timeout(10000), timeout: 5 });` }],
        },
      ],
    },
  ],
});
