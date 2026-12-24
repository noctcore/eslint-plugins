import { ruleTester } from '@noctcore/eslint-test-utils';

import { forwardAbortSignalRule } from '../../src/rules/forward-abort-signal';

ruleTester.run('forward-abort-signal', forwardAbortSignalRule, {
  valid: [
    // Forwarded into a fetch options object.
    {
      code: `async function load(url: string, signal: AbortSignal) { return await fetch(url, { signal }); }`,
    },
    // Forwarded as a direct call argument.
    { code: `async function run(signal: AbortSignal) { await doThing(signal); }` },
    // Destructured signal, forwarded.
    { code: `async function load({ signal }: Opts) { return await fetch('x', { signal }); }` },
    // Renamed but forwarded.
    { code: `async function run(sig: AbortSignal) { await go({ signal: sig }); }` },
    // No cancellable work in the body — nothing to forward to.
    { code: `function check(signal: AbortSignal) { return signal.aborted; }` },
    // No signal parameter at all.
    { code: `async function run() { await fetch('x'); }` },
    // Arrow form, forwarded.
    { code: `const load = async (signal: AbortSignal) => { await fetch('x', { signal }); };` },
    // Forwarded from inside a nested callback.
    {
      code: `async function all(signal: AbortSignal, urls: string[]) { await Promise.all(urls.map((u) => fetch(u, { signal }))); }`,
    },
    // A process signal name is not an AbortSignal.
    { code: `process.on('SIGTERM', async (signal: NodeJS.Signals) => { await server.close(); });` },
    // Hooking the abort event is forwarding by hand.
    { code: `async function run(signal: AbortSignal) { signal.addEventListener('abort', () => child.kill()); await child.done(); }` },
    { code: `async function run(signal: AbortSignal) { signal.onabort = () => child.kill(); await child.done(); }` },
    // Combined into a new signal and forwarded.
    { code: `async function run(signal: AbortSignal) { await fetch('x', { signal: AbortSignal.any([signal, AbortSignal.timeout(5)]) }); }` },
    // Checked inside a loop that awaits.
    { code: `async function run(ids: string[], signal: AbortSignal) { for (const id of ids) { if (signal.aborted) return; await store.update(id); } }` },
    { code: `async function run(signal: AbortSignal) { while (!signal.aborted) { await tick(); } }` },
    { code: `async function run(signal: AbortSignal) { do { await tick(); } while (!signal.aborted); }` },
    { code: `async function run(source, signal: AbortSignal) { for await (const value of source) { if (signal.aborted) return; use(value); } }` },
    { code: `async function run(ids, signal: AbortSignal) { for (let i = 0; i < ids.length; i += 1) { signal.throwIfAborted(); await store.update(ids[i]); } }` },
    // Checked after an awaited call: a cached load, or between two steps.
    { code: `async function search(signal?: AbortSignal) { const catalog = await load(); signal?.throwIfAborted(); return catalog; }` },
    { code: `async function run(signal: AbortSignal) { await first(); if (signal.aborted) return; await second(); }` },
    { code: `async function run(signal: AbortSignal) { await first(); return items.filter(() => !signal.aborted); }` },
    { code: `async function run(signal: AbortSignal) { await Promise.all(items.map(async (item) => { await prepare(item); if (signal.aborted) return; await save(item); })); }` },
    // The check lives in a local function that the loop which awaits calls.
    { code: `async function run(ids, signal) { const stopped = () => signal?.aborted; for (const id of ids) { if (stopped()) return; await store.update(id); } }` },
    { code: `async function run(ids, signal: AbortSignal) { for (const id of ids) { if (stopped()) return; await store.update(id); } function stopped() { return signal.aborted; } }` },
    { code: `async function run(ids, signal: AbortSignal) { const stopped = () => signal.aborted; const halted = () => stopped(); while (!halted()) { await step(); } }` },
    // A local function called between two steps.
    { code: `async function run(signal: AbortSignal) { const stopped = () => signal.aborted; await first(); if (stopped()) return; await second(); }` },
    // A local async function that checks after its own await.
    { code: `async function save(encode, { signal }: Opts) { const confirm = async () => { const blob = await encode(); if (signal.aborted) throw new AbortError(); return blob; }; await write(await confirm()); }` },
    // An object parameter whose \`signal\` is passed on, or whose whole value is.
    { code: `async function search(query: { text: string; signal?: AbortSignal }) { await trigger({ text: query.text, signal: query.signal }); }` },
    { code: `async function send(url, init: { signal?: AbortSignal } = {}) { await fetch(url, { signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout }); }` },
    { code: `async function send(init: { signal: AbortSignal }) { await fetch('x', init); }` },
    { code: `async function send(init: { signal?: AbortSignal } | undefined) { await work(init); }` },
    { code: `async function send(key: string, init: { signal: AbortSignal }) { await work(init[key]); }` },
    // An object parameter checked between steps.
    { code: `async function search(options?: { signal?: AbortSignal }) { await load(); options?.signal?.throwIfAborted(); }` },
    { code: `async function run(ids, options: { signal: AbortSignal }) { for (const id of ids) { if (options.signal.aborted) return; await store.update(id); } }` },
    // \`AbortSignal\` only as a parameter of a callback type: the object is not a signal.
    { code: `async function setup(options: { load?: (name: string, signal?: AbortSignal) => Promise<unknown> } = {}) { await open(options.load); }` },
    { code: `async function setup(options: { load?: (signal: AbortSignal) => void }) { await open(); }` },
    { code: `async function run(handler: (signal: AbortSignal) => void) { await work(); }` },
    // A presence test beside a read that forwards.
    { code: `async function send(o: { signal?: AbortSignal }) { if (o.signal) await work({ signal: o.signal }); }` },
    { code: `async function send(o: { signal?: AbortSignal }) { o.signal && (await work(o.signal)); }` },
    { code: `async function send(o: { signal?: AbortSignal }) { await work(o!.signal!); }` },
    { code: `async function send(o: { signal?: AbortSignal }) { await work(o.signal ?? timeout); }` },
    // A catch handler in a loop that awaits, after an earlier await, or with its own await.
    { code: `async function run(signal: AbortSignal) { for (;;) { try { return await doWork(); } catch (e) { if (signal.aborted) throw e; } } }` },
    { code: `async function run(signal: AbortSignal) { await first(); try { await doWork(); } catch (e) { if (signal.aborted) return; throw e; } }` },
    { code: `async function run(signal: AbortSignal) { try { await doWork(); } catch (e) { await cleanUp(); if (signal.aborted) return; throw e; } }` },
    // A catch handler whose check comes before another awaited step, in the handler or after the \`try\`.
    ...[
      'try { await warmUp(); } catch (e) { if (signal.aborted) return; log(e); } await build(); await publish();',
      'try { await a(); } catch { signal.throwIfAborted(); await retry(); }',
      'try { await a(); } catch (e) { if (signal.aborted) throw e; } await b();',
      'try { try { await a(); } catch (e) { if (signal.aborted) return; log(e); } await b(); } finally { done(); }',
      'try { return await primary.read(key); } catch (error) { if (signal.aborted) throw error; return await replica.read(key); }',
      'try { return await primary.read(key); } catch (error) { if (signal.aborted) throw error; } return await replica.read(key);',
      'const stopped = () => signal.aborted; try { await a(); } catch (e) { if (stopped()) return; await b(); }',
    ].map((body) => ({ code: `async function run(signal: AbortSignal) { ${body} }` })),
    {
      code: `async function run(o: { signal?: AbortSignal }) { try { return await primary.read(key); } catch (error) { if (o.signal?.aborted) throw error; return await replica.read(key); } }`,
    },
    // A signal property that is handed on: stored, returned, spread or chosen.
    ...[
      'const signal = o.signal; await work();',
      'let stop; stop = o.signal; await work();',
      'await work([o.signal]);',
      'await work({ ...o.signal });',
      'await work(new Job(o.signal));',
      'await work(ready ? o.signal : undefined);',
      'await work(ready && o.signal);',
      'await work(o.signal as AbortSignal);',
      'await work(o.signal satisfies AbortSignal | undefined);',
      'const pick = () => o.signal; await work(pick());',
      'const { url, signal } = o; await work(url, signal);',
      'const run = (stop = o.signal) => work(stop); await run();',
    ].map((body) => ({ code: `async function load(o: { url: string; signal?: AbortSignal }) { ${body} }` })),
    {
      code: `async function load(o: { signal?: AbortSignal }) { await work(); return o.signal; }`,
    },
    {
      code: `async function show(o: { signal?: AbortSignal }) { await work(); return <Panel signal={o.signal} />; }`,
      languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
    },
    { code: `async function run(o: { signal: AbortSignal }) { o.signal.addEventListener('abort', () => child.kill()); await child.done(); }` },
    // Checked after the try, or in its \`finally\`, however the awaited value leaves.
    { code: `async function run(signal: AbortSignal) { try { await doWork(); } catch (e) { log(e); } if (signal.aborted) return; save(); }` },
    { code: `async function run(signal: AbortSignal) { try { return await doWork(); } catch (e) { log(e); } if (signal.aborted) return; save(); }` },
    { code: `async function run(signal: AbortSignal) { try { const x = await doWork(); use(x); } finally { if (!signal.aborted) done(); } }` },
    { code: `async function run(signal: AbortSignal) { try { return await doWork(); } finally { if (!signal.aborted) done(); } }` },
    { code: `async function run(signal: AbortSignal) { try { check(); } catch (e) { return await recover(e); } finally { if (!signal.aborted) done(); } }` },
    // The whole object is passed on by a tag, a sequence, a \`throw\` and an accessor field.
    ...[
      'await ready(); render(html`<x-panel .options=${o}></x-panel>`);',
      'await work((log(), o));',
      'await work(); throw o;',
      'await work(); return class { accessor options = o; };',
    ].map((body) => `async function load(o: { url: string; signal?: AbortSignal }) { ${body} }`),
  ],
  invalid: [
    // Testing that the signal property is there, or has aborted, hands nothing on.
    ...[
      'if (o.signal && o.signal.aborted) return;',
      'if (o.signal !== undefined && o.signal.aborted) return;',
      'if (o.signal!.aborted) return;',
      "if (o['signal']?.aborted) return;",
      'const stop = o.signal ? o.signal.aborted : false; if (stop) return;',
      "if (!o.signal) log('not cancellable');",
      'if (ready && o.signal) log(ready);',
      'const known = o.signal != null;',
      "const known = typeof o.signal !== 'undefined';",
      'while (o.signal) break;',
      'if (o && o.signal?.aborted) return;',
      'if ((o.signal as AbortSignal).aborted) return;',
      'if ((o.signal satisfies AbortSignal | undefined)?.aborted) return;',
      'if ((o.signal ?? never).aborted) return;',
      'if ((o.signal || {}).aborted) return;',
      'if (o.signal instanceof AbortSignal && o.signal.aborted) return;',
      'const { aborted } = o.signal; if (aborted) return;',
      "if (Boolean(o.signal)) log('c');",
      "if (o.signal !== void 0) log('x');",
      "switch (o.signal) { case undefined: log('x'); }",
      'if (o[`signal`]?.aborted) return;',
    ].map((statement) => ({
      code: `async function load(o: { url: string; signal?: AbortSignal }) { ${statement} return await fetch(o!.url); }`,
      errors: [{ messageId: 'unforwardedSignal' as const, data: { name: 'o.signal' } }],
    })),
    {
      code: `async function load(o: { urls: string[]; signal?: AbortSignal }) { for (const u of o.urls) { if (o.signal && o.signal.aborted) return; await fetch(u); } }`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'o.signal' } }],
    },
    // A non-null assertion does not turn a check into a forward.
    {
      code: `async function run(signal?: AbortSignal) { if (signal!.aborted) return; await doWork(); }`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'signal' } }],
    },
    // A handler that only sorts the error of the awaited call stops no work.
    ...[
      'try { const d = await api.load(); setData(d); } catch (e) { if (signal.aborted) return; setError(e); }',
      'try { await api.load(); } catch (e) { if (!signal.aborted) setError(e); }',
      'try { return await api.load(); } catch (e) { if (signal.aborted) return null; throw e; }',
      'try { await api.load(); } catch (e) { signal.throwIfAborted(); throw e; }',
      'const stopped = () => signal.aborted; try { await api.load(); } catch (e) { if (stopped()) return; throw e; }',
      'try { await api.load(); } catch (e) { [e].forEach(() => signal.throwIfAborted()); }',
    ].map((body) => ({
      code: `async function load(signal: AbortSignal) { ${body} }`,
      errors: [{ messageId: 'unforwardedSignal' as const, data: { name: 'signal' } }],
    })),
    // An awaited cleanup in \`finally\` runs either way: it is not a step the check stops.
    ...[
      'try { const d = await api.load(); setData(d); } catch (e) { if (signal.aborted) return; setError(e); } finally { await release(); }',
      'const db = open(); try { return await db.query(); } catch (e) { if (signal.aborted) return null; throw e; } finally { await db.close(); }',
      'try { return await db.query(); } catch (e) { signal.throwIfAborted(); throw e; } finally { await db.close(); }',
      'try { await job.run(); } catch (e) { if (!signal.aborted) log.error(e); } finally { await job.close(); }',
      'try { try { await job.run(); } catch (e) { if (signal.aborted) return; throw e; } } finally { await job.close(); }',
    ].map((body) => ({
      code: `async function load(signal: AbortSignal) { ${body} }`,
      errors: [{ messageId: 'unforwardedSignal' as const, data: { name: 'signal' } }],
    })),
    {
      code: `async function load(o: { signal?: AbortSignal }) { try { await api.load(); } catch (e) { if (o.signal?.aborted) return; setError(e); } finally { await release(); } }`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'o.signal' } }],
    },
    // Taking a signal property apart reads off it, whatever wraps it or stands in for it.
    ...[
      'const { aborted } = o.signal!;',
      'const { aborted } = o.signal as AbortSignal;',
      'const { aborted } = o.signal satisfies any;',
      'const { aborted } = o.signal ?? {};',
      'const { aborted } = o.signal || {};',
      'const { aborted } = o?.signal;',
      'const { aborted } = flag ? o.signal! : {};',
      'let aborted; ({ aborted } = o.signal);',
      'const { x: { aborted } = o.signal } = q;',
    ].map((statement) => ({
      code: `async function load(o: { url: string; signal?: AbortSignal }) { ${statement} if (aborted) return; return await fetch(o.url); }`,
      errors: [{ messageId: 'unforwardedSignal' as const, data: { name: 'o.signal' } }],
    })),
    // Only testing the object parameter does not hand its signal on.
    ...[
      'if (!o) return; await store.get(o.id);',
      'await store.get(o ? o.id : 1);',
      "if (typeof o === 'string') return; await store.get(o.id);",
    ].map((body) => ({
      code: `async function load(o: { id: string; signal?: AbortSignal }) { ${body} }`,
      errors: [{ messageId: 'unforwardedSignal' as const, data: { name: 'o.signal' } }],
    })),
    // A wrapped global object, and \`fetch\` through \`call\` or \`apply\`, is still \`fetch\`.
    ...['(globalThis as any).fetch(u)', 'window!.fetch(u)', 'fetch.call(null, u)', 'window.fetch.apply(window, [u])'].map(
      (call) => ({
        code: `async function load(urls: string[], signal: AbortSignal) { for (const u of urls) { if (signal.aborted) return; await ${call}; } }`,
        errors: [{ messageId: 'unforwardedSignal' as const, data: { name: 'signal' } }],
      }),
    ),
    // So is a fallback with \`fetch\` on one side.
    ...['(custom ?? fetch)(u)', '(custom ? custom : window.fetch)(u)'].map((call) => ({
      code: `async function load(urls: string[], custom: typeof fetch | undefined, signal: AbortSignal) { for (const u of urls) { if (signal.aborted) return; await ${call}; } }`,
      errors: [{ messageId: 'unforwardedSignal' as const, data: { name: 'signal' } }],
    })),
    // Every spelling of the global \`fetch\` is \`fetch\`.
    ...['global.fetch', "window['fetch']", 'globalThis[`fetch`]', 'fetch!', '(fetch as typeof fetch)'].map((callee) => ({
      code: `async function load(urls: string[], signal: AbortSignal) { for (const u of urls) { if (signal.aborted) return; await ${callee}(u); } }`,
      errors: [{ messageId: 'unforwardedSignal' as const, data: { name: 'signal' } }],
    })),
    // A literal key is a property like any other.
    {
      code: `async function run(o: { url: string; signal: AbortSignal }) { await fetch(o[\`url\`]); }`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'o.signal' } }],
    },
    {
      code: `async function run(o: { url: string; signal: AbortSignal }) { await fetch(o['url']); }`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'o.signal' } }],
    },
    {
      code: `async function run(o: { url: string; 'signal': AbortSignal }) { await fetch(o.url); }`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'o.signal' } }],
    },
    // \`self.fetch\` is \`fetch\`.
    {
      code: `async function load(urls: string[], signal: AbortSignal) { for (const u of urls) { if (signal.aborted) return; await self.fetch(u); } }`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'signal' } }],
    },
    // Fetch without the signal reports, whatever is checked around it.
    {
      code: `async function load(url: string, signal: AbortSignal) { const res = await fetch(url); if (signal.aborted) return; return res; }`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'signal' } }],
    },
    {
      code: `async function load(urls, signal: AbortSignal) { for (const url of urls) { if (signal.aborted) return; await fetch(url); } }`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'signal' } }],
    },
    {
      code: `async function load(url, signal: AbortSignal) { await prepare(); signal.throwIfAborted(); return globalThis.fetch(url); }`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'signal' } }],
    },
    // A check only before the first await.
    {
      code: `async function run(signal: AbortSignal) { if (signal.aborted) return; await doWork(); }`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'signal' } }],
    },
    {
      code: `async function run(signal: AbortSignal) { for (const x of xs) { signal.throwIfAborted(); } await doWork(); }`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'signal' } }],
    },
    // The await of a branch that returns is not a step before the check.
    {
      code: `async function run(signal: AbortSignal) { if (cached) { return await load(); } if (signal.aborted) return; await doWork(); }`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'signal' } }],
    },
    // An await of another function is not one of this function.
    {
      code: `async function run(signal: AbortSignal) { const later = async () => await other(); if (signal.aborted) return; await later(); }`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'signal' } }],
    },
    // A local check that nothing calls between steps, and one that calls itself.
    {
      code: `async function run(signal: AbortSignal) { const stopped = () => signal.aborted; if (stopped()) return; await doWork(); }`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'signal' } }],
    },
    {
      code: `async function run(signal: AbortSignal) { function spin() { return signal.aborted || spin(); } spin(); await doWork(); }`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'signal' } }],
    },
    // Reading \`reason\` is not a check.
    {
      code: `async function run(signal: AbortSignal) { await first(); if (ready) { log(signal.reason.message); signal.reason; } }`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'signal' } }],
    },
    // \`globalThis.AbortSignal\` and an intersection are signals too.
    {
      code: `async function run(sig: globalThis.AbortSignal) { await doWork(); }`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'sig' } }],
    },
    {
      code: `async function run(sig: (AbortSignal & Tagged) | null) { await doWork(); }`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'sig' } }],
    },
    // An object parameter whose signal is never read or passed on.
    {
      code: `async function load(init: { url: string; signal?: AbortSignal }) { return await fetch(init.url); }`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'init.signal' } }],
    },
    {
      code: `async function run(options: { abortSignal: AbortSignal }) { if (options.abortSignal.aborted) return; await doWork(); }`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'options.abortSignal' } }],
    },
    // An optional AbortSignal union is still an AbortSignal.
    {
      code: `async function run(signal: AbortSignal | undefined) { await work(); }`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'signal' } }],
    },
    // An untyped parameter named signal is still taken as one.
    {
      code: `async function run(signal) { await work(); }`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'signal' } }],
    },
    // Awaits fetch but drops the signal.
    {
      code: `async function load(url: string, signal: AbortSignal) { return await fetch(url); }`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'signal' } }],
    },
    // Signal used only for an `.aborted` check.
    {
      code: `async function load(signal: AbortSignal) { if (signal.aborted) return; return await fetch('x'); }`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'signal' } }],
    },
    // Parameter named `signal`, untyped.
    {
      code: `async function load(signal) { await doWork(); }`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'signal' } }],
    },
    // Destructured, checked but not forwarded.
    {
      code: `async function run({ signal }: Opts) { if (signal.aborted) return; await doWork(); }`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'signal' } }],
    },
    // Renamed typed signal, not forwarded.
    {
      code: `async function run(sig: AbortSignal) { await doWork(); }`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'sig' } }],
    },
    // Arrow form, not forwarded.
    {
      code: `const load = async (signal: AbortSignal) => { await fetch('x'); };`,
      errors: [{ messageId: 'unforwardedSignal', data: { name: 'signal' } }],
    },
  ],
});
