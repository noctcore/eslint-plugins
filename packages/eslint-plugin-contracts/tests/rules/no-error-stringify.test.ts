import { ruleTester } from '@noctcore/eslint-test-utils';

import { noErrorStringifyRule } from '../../src/rules/no-error-stringify';

ruleTester.run('no-error-stringify', noErrorStringifyRule, {
  valid: [
    // The guarded extractor idiom is the intended pattern and stays legal.
    {
      code: 'const msg = error instanceof Error ? error.message : String(error);',
    },
    { code: 'logger.error("failed", error instanceof Error ? error.stack : String(error));' },
    // `instanceof Error` has shown the value is not an Error.
    ...[
      "const m = (err) => err instanceof Error ? err.message : err.toString();",
      "const m = (err) => err instanceof Error ? err.message : `failed: ${err}`;",
      "const m = (err) => !(err instanceof Error) ? '' + err : err.message;",
      "function g(err) { if (err instanceof Error) { use(err.message); } else { use(`${err}`); } }",
      "function f(err) { if (err instanceof Error) return err.message; return `${err}`; }",
      "try { go(); } catch (e) { if (e instanceof Error) { throw e; } log2(e.toString()); }",
    ].map((code) => ({ code })),
    // Member access, not stringify.
    { code: 'const m = `${error.message}`;' },
    // Bare String(error) is intentionally not policed (guarded idiom uses it).
    { code: 'const s = String(error);' },
    { code: 'const total = count + "";' },
    // Custom identifier set: `error` is no longer treated as an error name.
    {
      code: 'const msg = `${error}`;',
      options: [{ errorIdentifierNames: ['cause'] }],
    },
    // Short names that are not bound by a catch are not errors.
    { code: 'const widths = sizes.map((e) => `${e}px`);' },
    { code: 'function explain(cause: string) { return `because ${cause}`; }' },
    // The first callback of then is the success handler.
    { code: 'load().then((e) => `${e}`);' },
    // Inside a logger call's arguments, observability no-error-detail-loss owns
    // the line (it asks for the error object), so this rule stays silent.
    { code: 'logger.error(`request failed: ${error}`);' },
    { code: 'this.logger.warn("failed: " + err.toString());' },
    { code: 'try { run(); } catch (e) { console.error(`boom ${e}`, { at: Date.now() }); }' },
    { code: 'audit.error(`failed: ${error}`);', options: [{ loggers: ['audit'] }] },
  ],
  invalid: [
    // A check that does not rule an Error out.
    ...[
      'const m = err instanceof Error ? `${err}` : \'x\';',
      // A function declaration is hoisted, so it can be called before the check that stands above it.
      'function f(err) { report(); if (err instanceof Error) return; function report() { use(`${err}`); } }',
      'const m = err instanceof TypeError ? err.message : `${err}`;',
      'const m = err instanceof Error && err.code ? err.code : `${err}`;',
      'const m = other instanceof Error ? other.message : `${err}`;',
      'function f(err) { if (err instanceof Error) { use(err); } return `${err}`; }',
      'function f(err) { use(`${err}`); if (err instanceof Error) return; }',
      'function f(err) { if (ready) { if (err instanceof Error) return; } return `${err}`; }',
      'if (error instanceof Error) throw error; load().catch((error) => `${error}`);',
      // Assigned again, so the check no longer speaks for the value.
      "function run() { let err; try { first(); } catch (e) { err = e; } if (err instanceof Error) return err.message; try { second(); } catch (e) { err = e; } return `failed: ${err}`; }",
      "async function run() { let error = validate(form); if (error instanceof Error) return error.message; error = await store(form); return `save failed: ${error}`; }",
      "function run() { let error = validate(); if (error instanceof Error) { a(); } else { error = wrap(error); throw new X(`${error}`); } }",
      "function run() { let err; for (;;) { if (err instanceof Error) break; try { go(); } catch (e) { err = e; } use(`${err}`); } }",
      "function run() { let err = v(); if (err instanceof Error) return; later(() => use(`${err}`)); err = new Error('x'); }",
      "function run(err) { if (err instanceof Error) return; var err = load(); use(`${err}`); }",
    ].map((code) => ({
      code,
      errors: [{ messageId: 'noErrorStringify' as const, suggestions: 1 }],
    })),
    // Outside a logger call, and in a callback passed to a logger (another function), it still reports.
    {
      code: 'logger.error(`x`, () => `${error}`);',
      errors: [{ messageId: 'noErrorStringify', suggestions: [{ messageId: 'useMessage', output: 'logger.error(`x`, () => `${error instanceof Error ? error.message : String(error)}`);' }] }],
    },
    {
      code: 'audit.error(`failed: ${error}`);',
      errors: [{ messageId: 'noErrorStringify', suggestions: [{ messageId: 'useMessage', output: 'audit.error(`failed: ${error instanceof Error ? error.message : String(error)}`);' }] }],
    },
    // checkLoggerArguments puts logger arguments back in scope.
    {
      code: 'logger.error(`request failed: ${error}`);',
      options: [{ checkLoggerArguments: true }],
      errors: [{ messageId: 'noErrorStringify', suggestions: [{ messageId: 'useMessage', output: 'logger.error(`request failed: ${error instanceof Error ? error.message : String(error)}`);' }] }],
    },
    {
      code: 'const msg = err.toString();',
      errors: [{ messageId: 'noErrorStringify', suggestions: [{ messageId: 'useMessage', output: 'const msg = (err instanceof Error ? err.message : String(err));' }] }],
    },
    {
      code: 'const msg = error + "";',
      errors: [{ messageId: 'noErrorStringify', suggestions: [{ messageId: 'useMessage', output: 'const msg = (error instanceof Error ? error.message : String(error));' }] }],
    },
    // A short name counts when a catch clause binds it.
    {
      code: 'try { run(); } catch (e) { log("" + e); }',
      errors: [{ messageId: 'noErrorStringify', suggestions: [{ messageId: 'useMessage', output: 'try { run(); } catch (e) { log((e instanceof Error ? e.message : String(e))); }' }] }],
    },
    // Any name bound by a rejection handler counts.
    {
      code: 'load().catch((cause) => log(`failed: ${cause}`));',
      errors: [{ messageId: 'noErrorStringify', suggestions: [{ messageId: 'useMessage', output: 'load().catch((cause) => log(`failed: ${cause instanceof Error ? cause.message : String(cause)}`));' }] }],
    },
    {
      code: 'load().then(render, (problem) => log(problem.toString()));',
      errors: [{ messageId: 'noErrorStringify', suggestions: [{ messageId: 'useMessage', output: 'load().then(render, (problem) => log((problem instanceof Error ? problem.message : String(problem))));' }] }],
    },
    // Custom identifier set flags a name the default would miss.
    {
      code: 'const msg = `${failure}`;',
      options: [{ errorIdentifierNames: ['failure'] }],
      errors: [{ messageId: 'noErrorStringify', suggestions: [{ messageId: 'useMessage', output: 'const msg = `${failure instanceof Error ? failure.message : String(failure)}`;' }] }],
    },
  ],
});
