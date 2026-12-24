import { ruleTester } from '@noctcore/eslint-test-utils';

import { requireErrorCauseRule } from '../../src/rules/require-error-cause';

const FILE = 'src/service.ts';

ruleTester.run('require-error-cause', requireErrorCauseRule, {
  valid: [
    // Cause already forwarded.
    {
      code: `try { work(); } catch (err) { throw new Error('failed', { cause: err }); }`,
      filename: FILE,
    },
    // Any cause value satisfies the rule (never second-guess a hand-written cause).
    {
      code: `try { work(); } catch (err) { throw new AppError('failed', { cause: original }); }`,
      filename: FILE,
    },
    // Bare re-throw is not a NewExpression.
    {
      code: `try { work(); } catch (err) { throw err; }`,
      filename: FILE,
    },
    // `throw new` outside any catch is out of scope.
    {
      code: `throw new Error('boom');`,
      filename: FILE,
    },
    // Parameterless catch has no binding to reference.
    {
      code: `try { work(); } catch { throw new Error('boom'); }`,
      filename: FILE,
    },
    // Destructured catch binding has no single name to reference.
    {
      code: `try { work(); } catch ({ message }) { throw new Error('boom'); }`,
      filename: FILE,
    },
    // Non-error-named constructor is not policed.
    {
      code: `try { work(); } catch (err) { throw new Response('nope'); }`,
      filename: FILE,
    },
    // Spread argument object may already carry a cause — left alone.
    {
      code: `try { work(); } catch (err) { throw new Error('failed', { ...opts }); }`,
      filename: FILE,
    },
    // The caught error itself is handed to the new error.
    ...[
      "try { work(); } catch (err) { throw new StorageError({ err }); }",
      "try { work(); } catch (err) { throw new StorageError({ code: 1 }, { original: err }); }",
      "try { work(); } catch (err) { throw new errors.InternalServerError({ err: err as Error, message: 'failed' }); }",
      "try { work(); } catch (err) { throw new AggregateError([err], 'x'); }",
      "try { work(); } catch (err) { throw new AggregateError([first, err], 'x'); }",
      "try { work(); } catch (err) { throw new ConflictError(err); }",
      "try { work(); } catch (err) { throw new ConflictException('E_SAVE', err); }",
    ].map((code) => ({ code, filename: FILE })),
    // A project may name its own class like a `WebAssembly` one.
    'try { work(); } catch (err) { throw new RuntimeError(err); }',
    'try { work(); } catch (err) { run(() => { throw new StorageError(err); }); }',
  ],
  invalid: [
    // One message arg: append a new options object.
    {
      code: `try { work(); } catch (err) { throw new Error('failed'); }`,
      filename: FILE,
      errors: [{ messageId: 'missingCause' }],
      output: `try { work(); } catch (err) { throw new Error('failed', { cause: err }); }`,
    },
    // A custom constructor whose signature is unknown gets a suggestion, not an autofix.
    {
      code: `try { run(); } catch (err) { throw new AppError('E_RUN', 'run failed'); }`,
      filename: FILE,
      errors: [{ messageId: 'missingCause', suggestions: [{ messageId: 'addCause', output: `try { run(); } catch (err) { throw new AppError('E_RUN', 'run failed', { cause: err }); }` }] }],
      output: null,
    },
    // A constructor listed in autofixConstructors is fixed.
    {
      code: `try { run(); } catch (err) { throw new AppError('run failed'); }`,
      filename: FILE,
      options: [{ autofixConstructors: ['Error', 'AppError'] }],
      errors: [{ messageId: 'missingCause' }],
      output: `try { run(); } catch (err) { throw new AppError('run failed', { cause: err }); }`,
    },
    // Built-in subclasses keep the autofix.
    {
      code: `try { work(); } catch (err) { throw new TypeError('bad input'); }`,
      filename: FILE,
      errors: [{ messageId: 'missingCause' }],
      output: `try { work(); } catch (err) { throw new TypeError('bad input', { cause: err }); }`,
    },
    // Existing non-empty options object: merge cause in.
    {
      code: `try { work(); } catch (err) { throw new HttpError('failed', { status: 500 }); }`,
      filename: FILE,
      errors: [{ messageId: 'missingCause', suggestions: [{ messageId: 'addCause', output: `try { work(); } catch (err) { throw new HttpError('failed', { status: 500, cause: err }); }` }] }],
      output: null,
    },
    // Empty options object: fill it.
    {
      code: `try { work(); } catch (err) { throw new ValidationError('bad', {}); }`,
      filename: FILE,
      errors: [{ messageId: 'missingCause', suggestions: [{ messageId: 'addCause', output: `try { work(); } catch (err) { throw new ValidationError('bad', { cause: err }); }` }] }],
      output: null,
    },
    // Member-expression constructor.
    {
      code: `try { work(); } catch (err) { throw new errors.AppError('failed'); }`,
      filename: FILE,
      errors: [{ messageId: 'missingCause', suggestions: [{ messageId: 'addCause', output: `try { work(); } catch (err) { throw new errors.AppError('failed', { cause: err }); }` }] }],
      output: null,
    },
    // Zero-argument constructor: reported, but declined for autofix (no positional message to preserve).
    {
      code: `try { work(); } catch (err) { throw new Error(); }`,
      filename: FILE,
      errors: [{ messageId: 'missingCause' }],
      output: null,
    },
    // Throw nested in a closure declared inside the catch still sees the binding.
    {
      code: `try { work(); } catch (err) { [1].forEach(() => { throw new Error('inner'); }); }`,
      filename: FILE,
      errors: [{ messageId: 'missingCause' }],
      output: `try { work(); } catch (err) { [1].forEach(() => { throw new Error('inner', { cause: err }); }); }`,
    },
    // Nested try/catch: the nearest (inner) binding is attached.
    {
      code: `try { a(); } catch (outer) { try { b(); } catch (inner) { throw new Error('x'); } }`,
      filename: FILE,
      errors: [{ messageId: 'missingCause' }],
      output: `try { a(); } catch (outer) { try { b(); } catch (inner) { throw new Error('x', { cause: inner }); } }`,
    },
    // A part of it, a text made of it, or a built-in that reads only `cause` drops it.
    ...[
      "try { work(); } catch (err) { throw new StorageError(err.message); }",
      "try { work(); } catch (err) { throw new StorageError(`${err}`); }",
      "try { work(); } catch (err) { throw new StorageError({ message: err }); }",
      "try { work(); } catch (err) { throw new StorageError({ error: err.message }); }",
      "try { work(); } catch (err) { throw new StorageError({ detail: { err } }); }",
      "try { work(); } catch (err) { throw new StorageError('fixed text'); }",
      "try { work(); } catch (err) { throw new AggregateError(err, 'x'); }",
      "try { work(); } catch (err) { throw new AggregateError([err.message], 'x'); }",
      "try { work(); } catch (err) { throw new AggregateError([other], err); }",
      "try { work(); } catch (err) { throw new StorageError([err]); }",
      "try { work(); } catch (err) { try { retry(); } catch (inner) { throw new StorageError({ err }); } }",
    ].map((code) => ({
      code,
      filename: FILE,
      errors: [{ messageId: 'missingCause' as const, suggestions: 1 }],
    })),
    {
      code: "try { work(); } catch (err) { throw new Error(err); }",
      filename: FILE,
      errors: [{ messageId: 'missingCause' }],
      output: "try { work(); } catch (err) { throw new Error(err, { cause: err }); }",
    },
    {
      code: "try { work(); } catch (err) { throw new Error('x', { original: err }); }",
      filename: FILE,
      errors: [{ messageId: 'missingCause' }],
      output: "try { work(); } catch (err) { throw new Error('x', { original: err, cause: err }); }",
    },
    {
      code: "try { work(); } catch (err) { throw new TypeError(String(err)); }",
      filename: FILE,
      errors: [{ messageId: 'missingCause' }],
      output: "try { work(); } catch (err) { throw new TypeError(String(err), { cause: err }); }",
    },
    // A constructor listed in `autofixConstructors` is known to read `cause` last.
    {
      code: 'try { work(); } catch (err) { throw new StorageError({ err }); }',
      filename: FILE,
      options: [{ autofixConstructors: ['StorageError'] }],
      errors: [{ messageId: 'missingCause' }],
      output: 'try { work(); } catch (err) { throw new StorageError({ err, cause: err }); }',
    },
    // Built into the platform: they turn the first argument into text and ignore other keys.
    ...[
      'new DOMException(err)',
      "new DOMException(err, 'AbortError')",
      "new DOMException('x', { error: err })",
      'new WebAssembly.CompileError(err)',
      'new WebAssembly.LinkError(err)',
      'new WebAssembly.RuntimeError(err)',
    ].map((thrown) => ({
      code: `try { work(); } catch (err) { throw ${thrown}; }`,
      filename: FILE,
      errors: [{ messageId: 'missingCause' as const, suggestions: 1 }],
    })),
    // A binding that is assigned again may hold another value.
    ...[
      'try { work(); } catch (err) { err = err.message; throw new StorageError(err); }',
      "try { work(); } catch (err) { err = 'failed'; throw new StorageError({ err }); }",
    ].map((code) => ({ code, filename: FILE, errors: [{ messageId: 'missingCause' as const, suggestions: 1 }] })),
    // The `WebAssembly` errors are built in through a longer path too.
    {
      code: 'try { work(); } catch (err) { throw new globalThis.WebAssembly.RuntimeError(err); }',
      filename: FILE,
      errors: [{ messageId: 'missingCause', suggestions: 1 }],
    },
    // A parameter that shadows the binding is not the caught error.
    {
      code: 'try { work(); } catch (err) { run((err) => { throw new StorageError(err); }); }',
      filename: FILE,
      errors: [{ messageId: 'missingCause', suggestions: 1 }],
    },
  ],
});
