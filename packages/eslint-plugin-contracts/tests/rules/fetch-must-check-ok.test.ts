import { ruleTester } from '@noctcore/eslint-test-utils';

import { fetchMustCheckOkRule } from '../../src/rules/fetch-must-check-ok';

const FILE = 'src/api.ts';

/*
 * The tsforge suite (packages/core/tests/rule-packs.test.ts, commit 75100ffd)
 * comes first in each list, case for case. Upstream asserted "contains a
 * report"; here every invalid case pins the exact count. Cases added in this
 * port follow the upstream ones.
 */
// One wrapper list, declared once and passed to all three fetch rules.
const FETCH_CALLEES = ['fetch', 'http.fetchWithCsrfRetry'];

ruleTester.run('fetch-must-check-ok', fetchMustCheckOkRule, {
  valid: [
    // Allows a guard clause on res.ok.
    { code: 'async function load() { const res = await fetch("/api/users"); if (!res.ok) { throw new Error("failed"); } return res.json(); }', filename: FILE },
    // Allows a status comparison instead of ok.
    { code: 'async function load() { const res = await fetch("/api/users"); if (res.status !== 200) { return null; } return res.json(); }', filename: FILE },
    // Allows a then-callback that checks ok.
    { code: 'const data = fetch("/api/users").then((res) => (res.ok ? res.json() : null));', filename: FILE },
    // Allows an ok read bound to a variable and then tested.
    { code: 'async function load() { const res = await fetch("/api/users"); const ok = res.ok; if (!ok) { throw new Error("failed"); } return res.json(); }', filename: FILE },
    // Allows an assertion helper as the check.
    { code: 'async function load() { const res = await fetch("/api/users"); invariant(res.ok, "failed"); return res.json(); }', filename: FILE },
    // Allows assert.ok on the response.
    { code: 'async function load() { const res = await fetch("/api/users"); assert.ok(res.ok); return res.json(); }', filename: FILE },
    // Allows assert.equal on the status.
    { code: 'async function load() { const res = await fetch("/api/users"); assert.equal(res.status, 200); return res.json(); }', filename: FILE },
    // Allows a check in an enclosing function around the parse.
    { code: 'async function load() { const res = await fetch("/api/users"); if (!res.ok) { throw new Error("failed"); } return () => res.json(); }', filename: FILE },
    // Allows a short-circuit guard.
    { code: 'async function load() { const res = await fetch("/api/users"); return res.ok && res.json(); }', filename: FILE },
    // Allows a parse in the success branch of a check.
    { code: 'async function load() { const res = await fetch("/api/users"); if (res.ok) { return res.json(); } return null; }', filename: FILE },
    // Allows a parse in the else branch of a failure check.
    { code: 'async function load() { const res = await fetch("/api/users"); if (!res.ok) { return null; } else { return res.json(); } }', filename: FILE },
    // Allows a status comparison guard for a status alias.
    { code: 'async function load() { const res = await fetch("/api/users"); const code = res.status; if (code >= 400) { throw new Error("failed"); } return res.json(); }', filename: FILE },
    // Allows an or-short-circuit whose left side is the failure case.
    { code: 'async function load() { const res = await fetch("/api/users"); return !res.ok || res.json(); }', filename: FILE },
    // Allows a compound guard where either side means failure.
    { code: 'async function load() { const res = await fetch("/api/users"); if (aborted || !res.ok) { throw new Error("failed"); } return res.json(); }', filename: FILE },
    // Allows a status threshold below the error range.
    { code: 'async function load() { const res = await fetch("/api/users"); if (res.status < 400) { return res.json(); } return null; }', filename: FILE },
    // Allows a switch arm on a success code.
    { code: 'async function load() { const res = await fetch("/api/users"); switch (res.status) { case 200: return res.json(); default: return null; } }', filename: FILE },
    // Allows a switch body reached only by success codes.
    { code: 'async function load() { const res = await fetch("/api/users"); switch (res.status) { case 201: case 200: return res.json(); default: return null; } }', filename: FILE },
    // Allows a mirrored status comparison.
    { code: 'async function load() { const res = await fetch("/api/users"); if (400 > res.status) { return res.json(); } return null; }', filename: FILE },
    // Upstream's "allows an equality assertion against a success code" is
    // byte-identical to the case above; RuleTester rejects duplicates, so it
    // is kept once.
    // Allows an exiting guard where either operand means failure.
    { code: 'async function load() { const res = await fetch("/api/users"); if (!res.ok || force) { throw new Error("failed"); } return res.json(); }', filename: FILE },
    // Allows an exiting else whose test requires success.
    { code: 'async function load() { const res = await fetch("/api/users"); if (res.ok && enabled) { log(); } else { throw new Error("failed"); } return res.json(); }', filename: FILE },
    // Allows a complementary guard below the error boundary.
    { code: 'async function load() { const res = await fetch("/api/users"); if (res.status >= 300) { return null; } return res.json(); }', filename: FILE },
    // Allows a strict complementary guard below the error boundary.
    { code: 'async function load() { const res = await fetch("/api/users"); if (res.status > 350) { return null; } return res.json(); }', filename: FILE },
    // Ignores a response whose body is never parsed.
    { code: 'async function ping() { const res = await fetch("/api/health"); return res.text(); }', filename: FILE },

    // Added in this port.
    {
      // A guard clause inside a try, then a typed body read: the common
      // shape of a hand-written fetch helper.
      code: `
        export async function fetchProviders(): Promise<string[]> {
          try {
            const response = await fetch('/api/providers', { credentials: 'same-origin' });
            if (!response.ok) return [];
            const body: unknown = await response.json();
            return Array.isArray(body) ? body : [];
          } catch {
            return [];
          }
        }
      `,
      filename: FILE,
    },
    {
      // An async then-callback that throws on a bad response before parsing.
      code: `
        const token = fetch('/api/csrf').then(async (response) => {
          if (!response.ok) {
            throw new Error(\`csrf request failed with \${response.status}\`);
          }
          const data = (await response.json()) as { token?: unknown };
          return data.token;
        });
      `,
      filename: FILE,
    },
    {
      // A guard at the top governs a parse nested further down the same body.
      code: `
        async function load(wantBody: boolean) {
          const res = await fetch('/api/users');
          if (!res.ok) {
            throw new Error('failed');
          }
          if (wantBody) {
            return res.json();
          }
          return null;
        }
      `,
      filename: FILE,
    },
    {
      // Only configured callees produce a Response. Another client's result
      // is not tracked, and neither is a wrapper until it is configured.
      code: `
        async function load() {
          const a = await http.get('/api/users');
          const b = await fetchWithRetry('/api/users');
          return [await a.json(), await b.json()];
        }
      `,
      filename: FILE,
    },
    {
      // A configured wrapper is held to the same bar, and passes when checked.
      code: `
        async function load() {
          const res = await fetchWithRetry('/api/users');
          if (!res.ok) throw new Error('failed');
          return res.json();
        }
      `,
      filename: FILE,
      options: [{ fetchFunctions: ['fetch', 'fetchWithRetry'] }],
    },
    // An error body read where the response is known bad and no value leaves, and status matchers.
    ...[
      "async function load() { const res = await fetch('/a'); if (!res.ok) { const b = await res.json(); throw new Error(b.message); } return res.json(); }",
      "async function load() { const res = await fetch('/a'); if (!res.ok) { const b = await res.json().catch(() => ({})); throw new Error(b.message ?? res.statusText); } return res.json(); }",
      "async function load() { const res = await fetch('/a'); if (res.status !== 200) { const b = await res.json(); throw new Error(b.message); } return res.json(); }",
      "async function load() { const res = await fetch('/a'); if (!res.ok) throw new Error((await res.json()).message); return res.json(); }",
      "async function load() { const res = await fetch('/a'); if (!res.ok) { try { const b = await res.json(); show(b.message); } catch { show('failed'); } return; } use(await res.json()); }",
      "async function load() { const res = await fetch('/a'); if (res.ok) { use(await res.json()); } else { const b = await res.json(); throw new Error(b.message); } }",
      "async function load() { const res = await fetch('/a'); if (res.ok) { return res.json(); } const b = await res.json(); throw new Error(b.message); }",
      "async function load() { const res = await fetch('/a'); if (res.ok) { return res.json(); } return res.json().catch(() => ({})).then((b) => { throw new Error(b.message); }); }",
      "async function load() { const res = await fetch('/a'); if (!res.ok) { return res.json().then((b) => { throw new Error(b.message); }); } return res.json(); }",
      "async function load() { const res = await fetch('/a'); expect(res.status).toBe(200); return res.json(); }",
      "async function load() { const res = await fetch('/a'); expect(res.status).toEqual(200); return res.json(); }",
      "async function load() { const res = await fetch('/a'); expect(res.status).toStrictEqual(201); return res.json(); }",
      "async function load() { const res = await fetch('/a'); expect(res.ok).toBe(true); return res.json(); }",
      "async function load() { const res = await fetch('/a'); expect(res.ok).toBeTruthy(); return res.json(); }",
      "async function load() { const res = await fetch('/a'); assert.strictEqual(res.status, 200); return res.json(); }",
      // Every response on the other side of these tests has failed.
      "async function load() { const res = await fetch('/a'); if (res.status >= 300) { const b = await res.json(); throw new Error(b.message); } return res.json(); }",
      "async function load() { const res = await fetch('/a'); if (res.status > 299) { const b = await res.json(); throw new Error(b.message); } return res.json(); }",
      "async function load() { const res = await fetch('/a'); if (300 <= res.status) { const b = await res.json(); throw new Error(b.message); } return res.json(); }",
      "async function load() { const res = await fetch('/a'); if (res.status <= 299) { return res.json(); } const b = await res.json(); throw new Error(b.message); }",
      "async function load() { const res = await fetch('/a'); if (!(res.status < 400)) { const b = await res.json(); throw new Error(b.message); } return res.json(); }",
      "async function load() { const res = await fetch('/a'); if (res.status === 200) { return res.json(); } else { const b = await res.json(); throw new Error(b.message); } }",
    ].map((code) => ({ code, filename: FILE })),
    // A body with its own fallback, in a function that tells failures from successes.
    ...[
      "async function load() { const res = await fetch('/a'); if (res.status === 412) { const b = await res.json().catch(() => undefined); return b?.seq; } if (!res.ok) { throw new Error(); } return res.json(); }",
      "async function load() { const res = await fetch('/a'); const b = await res.json().catch(() => ({})); if (!res.ok) { throw new Error(b.message); } return b; }",
      "async function load() { const res = await fetch('/a'); let b; try { b = await res.json(); } catch {} if (!res.ok) { throw new Error(b?.error); } return b; }",
      "async function load() { const res = await fetch('/a'); if (!res.ok) { const error = new ApiError(res.status); try { error.data = await res.json(); } catch {} if (res.status === 401) { return retry(); } throw error; } return res.json(); }",
      "async function load() { const res = await fetch('/a'); if (res.ok) { await signIn(await res.json()); return; } const data = await res.json().catch(() => null); setError(data?.message); }",
    ].map((code) => ({ code, filename: FILE })),
    // A jump that stays inside the failure branch hands nothing out of it.
    "async function load() { const res = await fetch('/a'); if (!res.ok) { const b = await res.json(); for (const e of b.errors) { if (!e) continue; if (e.last) break; log(e); } switch (b.code) { case 1: break; } done: { break done; } throw new Error(b.message); } return null; }",
    // Another variable of the same name, and a nested function that reads a response nothing assigns again.
    "async function load() { const res = await fetch('/a'); if (!res.ok) { rows.map((res) => { res = 1; }); const b = await res.json(); throw new Error(b.message); } return null; }",
    "async function load() { let res = await fetch('/a'); if (!res.ok) { const report = async () => show(await res.json()); await report(); return; } }",
  ],
  invalid: [
    // The failure path is trusted only for a response that is assigned once: the check may be about another one.
    ...[
      "if (!res.ok) { await refresh(); res = await fetch('/a'); const b = await res.json(); use(b); return; }",
      "if (res.ok) { use(await res.json()); return; } res = await fetch('/b'); const b = await res.json(); if (b.items) { use(b); return; } throw new Error('none');",
      "if (res.ok) return; for (let i = 0; i < 5; i++) { const b = await res.json(); if (b.ready) { use(b); return; } res = await fetch('/a'); } throw new Error('timed out');",
      "if (res.ok) return; do { const b = await res.json(); if (b.ready) { use(b); return; } res = await fetch('/a'); } while (again()); throw new Error('timed out');",
      "const retry = async () => { res = await fetch('/a'); }; if (!res.ok) { await retry(); const b = await res.json(); use(b); return; }",
      "if (!res.ok) { await again(); const b = await res.json(); use(b); return; } async function again() { res = await fetch('/a'); }",
      "if (!res.ok) { const apply = async () => { use(await res.json()); }; if (res.status === 401) { res = await fetch('/a'); } await apply(); return; }",
      "if (res.ok) return; setInterval(async () => { use(await res.json()); res = await fetch('/a'); }, 100); return;",
      "if (res.ok) return; const poll = async () => { const b = await res.json(); if (b.ready) { use(b); return; } res = await fetch('/a'); await poll(); }; await poll(); return;",
      // Reported although the check is about the response that is parsed.
      "if (retry) res = await fetch('/b'); if (!res.ok) { const b = await res.json(); throw new Error(b.message); }",
      "for (;;) { if (!res.ok) { const b = await res.json(); throw new Error(b.message); } res = await fetch('/a'); }",
    ].map((body) => ({
      code: `async function load() { let res = await fetch('/a'); ${body} }`,
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' as const }],
    })),
    // A second `var` of the name assigns it again, and so does one that writes to a catch parameter.
    ...[
      "async function load() { try { await run(); } catch (res) { if (res.ok) return; var res = await fetch('/b'); use(await res.json()); return; } }",
      "async function load() { var res = await fetch('/a'); if (res.ok) return; for (var res of list) { use(await res.json()); } return; }",
      "async function load() { var res = await fetch('/a'); if (res.ok) return; var { res } = await next(); use(await res.json()); return; }",
    ].map((code) => ({
      code,
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' as const }],
    })),
    ...[
      "async function load() { var res = await fetch('/a'); if (res.ok) { use(await res.json()); return; } var res = await fetch('/b'); const b = await res.json(); if (b.items) { use(b); return; } throw new Error('none'); }",
      "async function load() { try { await run(); } catch (res) { var res = await fetch('/a'); if (res.ok) return; var res = await fetch('/b'); use(await res.json()); return; } }",
      "fetch('/a').then(async function (res) { if (res.ok) return; var res = await fetch('/b'); use(await res.json()); return; });",
    ].map((code) => ({
      code,
      filename: FILE,
      errors: [
        { messageId: 'missingOkCheck' as const },
        { messageId: 'missingOkCheck' as const },
      ],
    })),
    // Nor is it read off an alias of the status, which may be assigned again too.
    ...[
      "let ok = res.ok; if (ok && !isJson(res)) ok = false; if (!ok) { const b = await res.json(); throw new Error(b.message); }",
      "const ok = res.ok; log(ok); await each(async (ok) => { if (!ok) { const b = await res.json(); throw b; } });",
    ].map((body) => ({
      code: `async function load() { const res = await fetch('/a'); ${body} }`,
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' as const }],
    })),
    {
      // Reports a bound response parsed without a check.
      code: 'async function load() { const res = await fetch("/api/users"); return res.json(); }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports an inline parse with no binding at all.
      code: 'async function load() { return (await fetch("/api/users")).json(); }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports a then-callback that parses without a check.
      code: 'const data = fetch("/api/users").then((res) => res.json());',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports a check that only happens after the body is parsed.
      code: 'async function load() { const res = await fetch("/api/users"); const data = await res.json(); if (!res.ok) { throw new Error("failed"); } return data; }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports a status read that is recorded rather than acted on.
      code: 'async function load() { const res = await fetch("/api/users"); metrics.observe(res.status); return res.json(); }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports an ok read bound to a variable and never tested.
      code: 'async function load() { const res = await fetch("/api/users"); const ok = res.ok; log(ok); return res.json(); }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports a then-callback that parses before it checks.
      code: 'const data = fetch("/api/users").then((res) => { const body = res.json(); if (!res.ok) { throw new Error("failed"); } return body; });',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports a helper whose name merely starts with an assertion word.
      code: 'async function load() { const res = await fetch("/api/users"); expectedStatus(res.status); return res.json(); }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports when a nested function tests a shadowed alias name.
      code: 'async function load() { const res = await fetch("/api/users"); const ok = res.ok; function guard(ok: boolean) { if (!ok) { throw new Error("nope"); } } return res.json(); }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports when only a nested function checks its own response.
      code: 'async function load() { const res = await fetch("/api/users"); function other(res: Response) { if (!res.ok) { throw new Error("nope"); } } return res.json(); }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports a check whose branch does not prevent the parse.
      code: 'async function load() { const res = await fetch("/api/users"); if (res.ok) { metrics.hit(); } return res.json(); }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports a guard that only runs when another flag is set.
      code: 'async function load() { const res = await fetch("/api/users"); if (debug && !res.ok) { throw new Error("failed"); } return res.json(); }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports a bare truthiness test of the status.
      code: 'async function load() { const res = await fetch("/api/users"); if (res.status) { return res.json(); } return null; }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports a typeof test of the status.
      code: 'async function load() { const res = await fetch("/api/users"); if (typeof res.status === "number") { return res.json(); } return null; }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports a second parse that the guard does not reach.
      code: 'async function load(preview: boolean) { const res = await fetch("/api/users"); if (preview) { if (!res.ok) { throw new Error("failed"); } return res.json(); } return res.json(); }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports a parse in the failure branch of a check.
      code: 'async function load() { const res = await fetch("/api/users"); if (!res.ok) { return res.json(); } return null; }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports a bare truthiness test of a status alias.
      code: 'async function load() { const res = await fetch("/api/users"); const code = res.status; if (code) { return res.json(); } return null; }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports an or-short-circuit, which parses on the failure path.
      code: 'async function load() { const res = await fetch("/api/users"); return res.ok || res.json(); }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports an or-short-circuit on a status comparison.
      code: 'async function load() { const res = await fetch("/api/users"); return res.status === 200 || res.json(); }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports a parse guarded by an explicit ok === false test.
      code: 'async function load() { const res = await fetch("/api/users"); if (res.ok === false) { return res.json(); } return null; }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports a parse in the error branch of a status threshold.
      code: 'async function load() { const res = await fetch("/api/users"); if (res.status >= 400) { return res.json(); } return null; }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports a truthiness assertion on the status.
      code: 'async function load() { const res = await fetch("/api/users"); assert.ok(res.status); return res.json(); }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports a single-code guard that lets every other error through.
      code: 'async function load() { const res = await fetch("/api/users"); if (res.status === 404) { return null; } return res.json(); }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports a switch default arm that parses.
      code: 'async function load() { const res = await fetch("/api/users"); switch (res.status) { case 204: return null; default: return res.json(); } }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports a then-branch that another operand can also enter.
      code: 'async function load() { const res = await fetch("/api/users"); if (res.ok || force) { return res.json(); } return null; }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports an else-branch reachable with the response still bad.
      code: 'async function load() { const res = await fetch("/api/users"); if (!res.ok && enabled) { return null; } else { return res.json(); } }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports a threshold above the error boundary.
      code: 'async function load() { const res = await fetch("/api/users"); if (res.status >= 500) { throw new Error("failed"); } return res.json(); }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports a truthiness assertion carrying a message argument.
      code: 'async function load() { const res = await fetch("/api/users"); assert.ok(res.status, "expected a status"); return res.json(); }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports a switch body reachable by falling through an error code.
      code: 'async function load() { const res = await fetch("/api/users"); switch (res.status) { case 500: case 200: return res.json(); default: return null; } }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports an equality assertion against an error code.
      code: 'async function load() { const res = await fetch("/api/users"); assert.equal(res.status, 404); return res.json(); }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports an exiting else whose test another operand can satisfy.
      code: 'async function load() { const res = await fetch("/api/users"); if (res.ok || force) { log(); } else { throw new Error("failed"); } return res.json(); }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },
    {
      // Reports an assertion another operand can satisfy.
      code: 'async function load() { const res = await fetch("/api/users"); assert(res.ok || force); return res.json(); }',
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' }],
    },

    // Added in this port.
    {
      // A schema parse of an unchecked body: fails closed if wrapped in a
      // try, but an error body still reaches the schema as if it were data.
      code: `
        async function verify(token: string): Promise<boolean> {
          try {
            const response = await fetch('https://verify.example/api', { method: 'POST', body: token });
            const data = VerifySchema.parse(await response.json());
            return data.success;
          } catch {
            return false;
          }
        }
      `,
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck', line: 5 }],
    },
    {
      // Every unguarded parse is its own report.
      code: `
        async function load() {
          const users = await fetch('/api/users');
          const teams = await fetch('/api/teams');
          return [await users.json(), await teams.json()];
        }
      `,
      filename: FILE,
      errors: [
        { messageId: 'missingOkCheck', line: 5, column: 25 },
        { messageId: 'missingOkCheck', line: 5, column: 45 },
      ],
    },
    {
      // fetchCallees: the shared wrapper list.
      code: `
        async function load() {
          const res = await http.fetchWithCsrfRetry('/api/users');
          return res.json();
        }
      `,
      filename: FILE,
      options: [{ fetchCallees: FETCH_CALLEES }],
      errors: [{ messageId: 'missingOkCheck', line: 4 }],
    },
    {
      // The deprecated alias combines with fetchCallees.
      code: `
        async function load() {
          const res = await fetchWithRetry('/api/users');
          return res.json();
        }
      `,
      filename: FILE,
      options: [{ fetchCallees: FETCH_CALLEES, fetchFunctions: ['fetchWithRetry'] }],
      errors: [{ messageId: 'missingOkCheck', line: 4 }],
    },
    {
      // fetchFunctions: a configured wrapper.
      code: `
        async function load() {
          const res = await fetchWithRetry('/api/users');
          return res.json();
        }
      `,
      filename: FILE,
      options: [{ fetchFunctions: ['fetch', 'fetchWithRetry'] }],
      errors: [{ messageId: 'missingOkCheck', line: 4 }],
    },
    {
      // fetchFunctions: a dotted callee path.
      code: `
        async function load() {
          return (await globalThis.fetch('/api/users')).json();
        }
      `,
      filename: FILE,
      options: [{ fetchFunctions: ['fetch', 'globalThis.fetch'] }],
      errors: [{ messageId: 'missingOkCheck', line: 3 }],
    },
    // A fallback alone, or a status check alone, is not enough.
    ...[
      "async function load() { const res = await fetch('/a'); try { const b = await res.json(); return b.tag ?? 'unknown'; } catch { return 'unknown'; } }",
      "async function load() { const res = await fetch('/a'); const b = await res.json().catch(() => null); setUser(b); }",
      "async function load() { const res = await fetch('/a'); const b = await res.json().catch(() => null); if (res.status === 404) { return; } setUser(b); }",
      "async function load() { const res = await fetch('/a'); const b = await res.json().catch(() => null); metrics.observe(res.status); setUser(b); }",
      "async function load() { const res = await fetch('/a'); const b = await res.json(); if (!res.ok) { throw new Error(b.message); } return b; }",
      "async function load() { const res = await fetch('/a'); try { const b = await res.json(); setUser(b); } catch {} if (!res.ok) { fail(); } }",
      "async function load() { const res = await fetch('/a'); if (!res.ok) { return res.json().catch(() => ({})); } return null; }",
      "async function load() { const res = await fetch('/a'); if (!res.ok) { try { return await res.json(); } catch {} } return null; }",
    ].map((code) => ({
      code,
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' as const }],
    })),
    // Not proven bad, or the parsed body is handed on.
    ...[
      "async function load() { const res = await fetch('/a'); if (!res.ok) { return res.json(); } return null; }",
      "async function load() { const res = await fetch('/a'); if (res.ok === false) { return res.json(); } return null; }",
      "async function load() { const res = await fetch('/a'); if (res.status >= 400) { const b = await res.json(); return b; } return null; }",
      "async function load() { const res = await fetch('/a'); if (!res.ok) { use(await res.json()); } return null; }",
      "async function load() { const res = await fetch('/a'); if (!res.ok) { const b = await res.json(); if (b.retry) return b; throw new Error(b.message); } return null; }",
      "async function load() { const res = await fetch('/a'); if (!res.ok || force) { await res.json(); throw new Error('x'); } return null; }",
      "async function load() { const res = await fetch('/a'); if (!res.ok && verbose) { await res.json(); throw new Error('x'); } return null; }",
      "async function load() { const res = await fetch('/a'); if (res.status === 404) { await res.json(); throw new Error('x'); } return null; }",
      "async function load() { const res = await fetch('/a'); if (res.status >= 500) { await res.json(); throw new Error('x'); } return null; }",
      "async function load() { const res = await fetch('/a'); if (res.ok) { log(); } await res.json(); throw new Error('x'); }",
      "async function load() { const res = await fetch('/a'); if (res.ok) { return 1; } const b = await res.json(); log(b); }",
      "async function load() { const res = await fetch('/a'); if (res.ok) { return 1; } return res.json().then((b) => b.message); }",
      "async function load() { const res = await fetch('/a'); if (res.ok) { return 1; } return res.json().then((b) => { throw b; }).catch(() => null); }",
      "async function load() { const res = await fetch('/a'); expect(res.status).toBe(404); return res.json(); }",
      "async function load() { const res = await fetch('/a'); expect(res.status).not.toBe(200); return res.json(); }",
      "async function load() { const res = await fetch('/a'); expect(res.status).toBeGreaterThan(200); return res.json(); }",
      "async function load() { const res = await fetch('/a'); expect.soft(res.status).toBe(200); return res.json(); }",
      // The error body leaves the failure path by a jump or a `yield`.
      "async function load(urls) { for (const url of urls) { const res = await fetch(url); if (!res.ok) { rows.push(await res.json()); if (full) break; throw new Error('x'); } } return rows; }",
      "async function load(urls) { for (const url of urls) { const res = await fetch(url); if (!res.ok) { rows.push(await res.json()); if (optional) continue; throw new Error('x'); } } return rows; }",
      "async function load() { outer: for (;;) { const res = await fetch('/a'); if (!res.ok) { rows.push(await res.json()); for (;;) { break outer; } return; } } }",
      "async function load() { for (;;) { const res = await fetch('/a'); if (res.ok) { return 1; } rows.push(await res.json()); if (full) break; throw new Error('x'); } }",
      "async function* load() { const res = await fetch('/a'); if (!res.ok) { yield await res.json(); return; } }",
      // The test sets one success code apart, so the other side still holds successes.
      "async function load() { const res = await fetch('/a'); if (res.status !== 204) { const u = await res.json(); setUser(u); return; } setUser(null); }",
      "async function load() { const res = await fetch('/a'); if (res.status === 204) { return; } const u = await res.json(); setUser(u); return; }",
      "async function load() { const res = await fetch('/a'); if (res.status === 204) return; const b = await res.json(); if (b.user) { setUser(b.user); return; } throw new Error('no user'); }",
      "async function load() { const res = await fetch('/a'); if (res.status === 204) { clear(); } else { setUser(await res.json()); return; } done(); }",
      "async function load() { const res = await fetch('/a'); if (res.status === 202) { schedule(); return; } const job = await res.json(); finish(job); return; }",
      "async function load() { const res = await fetch('/a'); if (res.status !== 201) { const b = await res.json(); throw new Error(b.message); } return null; }",
      "async function load() { const res = await fetch('/a'); if (res.status >= 200) { setUser(await res.json()); return; } fail(); }",
      "async function load() { const res = await fetch('/a'); if (res.status < 200) return; setUser(await res.json()); return; }",
      "async function load() { const res = await fetch('/a'); if ((res.status === 204) === false) { setUser(await res.json()); return; } setUser(null); }",
      "fetch('/a').then(async (res) => { const code = res.status; if (code !== 204) { render(await res.json()); return; } });",
      // The response is written after the check, so the path is not known to have failed.
      "async function load() { let res = await fetch('/a'); if (!res.ok) { await refresh(); res = await fetch('/a'); const d = await res.json(); setItems(d); return; } }",
      "async function load() { let res = await fetch('/a'); if (res.ok) { setData(await res.json()); return; } res = await fetch('/b'); const d = await res.json(); if (d.items) { setItems(d.items); return; } throw new Error('no items'); }",
      "async function load() { let res = await fetch('/a'); if (res.status !== 200) { res = await fetch('/b'); setData(await res.json()); return; } }",
      "async function load() { let res = await fetch('/a'); if (res.ok) { return 1; } else { res = await fetch('/b'); setData(await res.json()); return; } }",
      "async function load() { let res = await fetch('/a'); const ok = res.ok; res = await fetch('/b'); if (!ok) { setData(await res.json()); return; } }",
      "fetch('/a').then(async (res) => { if (!res.ok) { res = await fetch('/b'); setData(await res.json()); return; } });",
      // The check is of another binding or in another function, or the fallback does not fall back.
      "async function f() { const res = await fetch('/api/items'); const items = await res.json().catch(() => []); for (const item of items) { const res = await fetch(`/api/items/${item.id}`); if (!res.ok) { throw new Error('x'); } } }",
      "async function f() { const res = await fetch('/a'); const user = await res.json().catch(() => null); const items = await Promise.all(ids.map((id) => fetch('/i/' + id).then((res) => { if (!res.ok) throw new Error('x'); return res.json(); }))); return { user, items }; }",
      "async function f() { const res = await fetch('/a'); const user = await res.json().catch(() => null); button.onclick = () => { if (!res.ok) { showDetails(); } }; setUser(user); }",
      "async function f() { const res = await fetch('/a'); const user = await res.json().catch(() => null); for (const res of others) { if (!res.ok) { warn(); } } setUser(user); }",
      "async function f() { const res = await fetch('/a'); const user = await res.json().catch(() => null); const isBad = () => { if (!res.ok) return true; return false; }; return user; }",
      "async function f() { const res = await fetch('/a'); let body; try { body = await res.json(); } catch (cause) { throw new Error('Invalid JSON', { cause }); } if (!res.ok) { throw new Error(body.message); } return body; }",
      "async function f() { const res = await fetch('/a'); const body = await res.json().catch(() => { throw new Error('Invalid'); }); if (!res.ok) throw new Error('x'); return body; }",
      "async function f() { const res = await fetch('/a'); const body = await res.json().catch((e) => { throw e; }); if (!res.ok) throw new Error('x'); return body; }",
      "async function f() { const res = await fetch('/a'); const body = await res.json().catch((e) => Promise.reject(e)); if (!res.ok) throw new Error('x'); return body; }",
      "async function f() { const res = await fetch('/a'); let body; try { body = await res.json(); } catch { return null; } if (!res.ok) { throw new Error(body.message); } return body; }",
      "async function f() { const res = await fetch('/a'); let body; try { body = await res.json(); } catch {} finally { return body; } if (!res.ok) { throw new Error('x'); } }",
      "async function f() { const res = await fetch('/a'); const body = await res.json().catch(fail); if (!res.ok) throw new Error('x'); return body; }",
      "async function load() { for (const url of urls) { const res = await fetch(url); let body; try { body = await res.json(); } catch { continue; } if (!res.ok) { throw new Error(body.message); } } }",
      "async function load() { const res = await fetch('/a'); const body = await res.json().catch(() => { return fail(); }); if (!res.ok) throw new Error('x'); return body; }",
      // The check stands on a path the parse never takes, so the status is not asked for there.
      "async function load() { const res = await fetch('/a'); if (asFile) { if (!res.ok) { throw new Error('x'); } return res.blob(); } const report = await res.json().catch(() => null); setReport(report); }",
      "async function load() { const res = await fetch('/a'); switch (kind) { case 'blob': { if (!res.ok) { throw new Error('x'); } return res.blob(); } default: { const body = await res.json().catch(() => null); setUser(body); } } }",
      "async function load() { const res = await fetch('/a'); let user = null; try { user = await res.json(); } catch { if (!res.ok) { toast('x'); } } setUser(user); }",
      "async function load() { const res = await fetch('/a'); if (asFile) { const note = res.ok ? '' : 'failed'; return save(res, note); } else { const report = await res.json().catch(() => null); setReport(report); } }",
      // A ternary is no check of this kind, wherever it stands.
      "async function f() { const res = await fetch('/a'); const user = await res.json().catch(() => null); button.onclick = () => (res.ok ? hide() : show()); setUser(user); }",
      "async function f() { const res = await fetch('/a'); const user = await res.json().catch(() => null); onRetry(() => (res.status >= 400 ? again() : null)); setUser(user); }",
      "async function f() { const res = await fetch('/a'); const user = await res.json().catch(() => null); return { user, describe: () => (res.ok ? 'ok' : 'bad') }; }",
      "async function f() { const res = await fetch('/a'); let data = null; try { data = await res.json(); } catch {} log.debug(() => `x ${res.ok ? 'ok' : 'failed'}`); return data; }",
      "async function f() { const res = await fetch('/a'); if (asFile) return res.ok ? res.blob() : null; else { const r = await res.json().catch(() => null); setReport(r); } }",
      "async function f() { const res = await fetch('/a'); const data = asJson ? await res.json().catch(() => null) : res.ok ? await res.text() : null; use(data); }",
      // The check is not on the way: the branch of the parse can leave before it.
      "async function f() { const res = await fetch('/a'); if (asJson) { const data = await res.json().catch(() => null); return { data }; } if (!res.ok) { throw new Error('x'); } return { data: await res.text() }; }",
      "async function f() { const res = await fetch('/a'); switch (kind) { case 'json': { const d = await res.json().catch(() => null); return d; } default: break; } if (!res.ok) { throw new Error('x'); } }",
      "async function f() { const res = await fetch('/a'); for (const url of urls) { if (url) { const b = await res.json().catch(() => null); out.push(b); continue; } if (!res.ok) { throw new Error('x'); } } }",
      "async function f() { const res = await fetch('/a'); if (asJson) { const report = await res.json().catch(() => null); setReport(report); } else if (!res.ok) { throw new Error('x'); } }",
      "async function f() { const res = await fetch('/a'); let b; if (x) b = await res.json().catch(() => null); else if (!res.ok) throw new Error('x'); use(b); }",
      "async function f() { const res = await fetch('/a'); const b = await res.json().catch(() => null); if (b === null) return null; if (!res.ok) { throw new Error('x'); } return b; }",
      "async function f() { const res = await fetch('/a'); try { const b = await res.json().catch(() => null); return b; } finally { done(); } if (!res.ok) { throw new Error('x'); } }",
      "async function f() { const res = await fetch('/a'); if (res.status !== 404) { const d = await res.json().catch(() => null); return d; } }",
      "async function f() { const res = await fetch('/a'); if (res.status === 404 || force) { const d = await res.json().catch(() => null); return d; } }",
    ].map((code) => ({
      code,
      filename: FILE,
      errors: [{ messageId: 'missingOkCheck' as const }],
    })),
  ],
});
