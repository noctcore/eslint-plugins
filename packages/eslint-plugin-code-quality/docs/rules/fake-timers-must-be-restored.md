# `noctcore-code-quality/fake-timers-must-be-restored`

> A fake clock that a later test could inherit must be restored.

<!-- begin generated rule header -->
✅ In `recommended` at `error` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

`jest.useFakeTimers()` / `vi.useFakeTimers()` replace the global clock. Without a matching
`useRealTimers()` the fake clock leaks into later tests that expect the real one, and those tests
fail or, worse, pass for the wrong reason, depending on file order.

## What it flags

A call to a `fakeTimerMethods` method (`useFakeTimers` by default, as `name()` or `obj.name()`) in a
file with no restore, when a test that comes later in the file runs without a fake clock of its own.

```ts bad filename=src/session.test.ts
describe('expiry', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('expires the session', () => {
    vi.advanceTimersByTime(60_000);
  });
});

it('stamps the login time', () => {
  expect(login().at).toBeGreaterThan(0);
});
```

```ts good filename=src/session.test.ts
describe('expiry', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('expires the session', () => {
    vi.advanceTimersByTime(60_000);
  });
});

it('stamps the login time', () => {
  expect(login().at).toBeGreaterThan(0);
});
```

It also reports every fake timer call without a restore where it cannot tell what runs next:

- a file that declares no test, such as a helper or a setup module;
- a call in a helper function, also inside a hook the helper installs, in an `afterEach` /
  `afterAll`, or in a callback at module level;
- a file with concurrent or shuffled tests (`.concurrent`, `.shuffle`, `{ concurrent: true }` or
  `{ shuffle: true }`), which do not run in source order;
- a file that declares a test inside a function it calls later, so source order is not run order;
- a file that calls `test.extend` or `it.extend`, since tests declared through the new runner are
  not seen.

In a loop, a callback such as `forEach`, a `.each` / `.for` suite (also behind `runIf` or
`skipIf`) or a suite with `repeats`, the block may run again, so a test placed before the fake clock
in that block counts as a later one. A clock faked in the body of a `describe`, outside any hook or
test, is in place before every test of the file, so any test that does not fake it counts.

```ts bad filename=src/store.test.ts
describe.each(['redis', 'memory'])('%s store', (name) => {
  it('keeps a value for its ttl', async () => {
    await expiry(name);
  });

  it('refreshes on read', () => {
    vi.useFakeTimers();
  });
});
```

```ts bad filename=test/clock.ts
export function freezeClock(): void {
  jest.useFakeTimers();
}
```

```ts good filename=test/clock.ts
export function freezeClock(): void {
  jest.useFakeTimers();
}

export function thawClock(): void {
  jest.useRealTimers();
}
```

## What it does not flag

- A file with no fake-timer call.
- A file with a restore call anywhere in it: one `useRealTimers()` in any hook or test satisfies the
  rule for every fake-timer call in the file.
- A clock faked for the whole file: at module level, or in a top-level `beforeAll` / `beforeEach`.
- A clock faked in a `describe` hook or in a test, when every later test fakes it too or there is no
  later test. Inside a block that may run again, every test of the block counts as later.

```ts good filename=src/session.test.ts
beforeEach(() => {
  vi.useFakeTimers();
});

it('expires the session', () => {
  vi.advanceTimersByTime(60_000);
});
```

### Limitations

The quiet cases rest on two facts the rule cannot read from the runner config: tests run in source
order, and each test file gets its own globals. With an order shuffled in the runner config, Vitest
with `isolate` off, or another runner that shares globals between files, a fake clock can still leak.
The same holds under Mocha, which runs a suite's own tests before its nested suites, also the ones
written above them. Turn `requireRestore` on there.

Tests that an imported suite declares are not seen, so a clock faked before such a suite runs is
judged by this file's own tests. The same holds for tests declared through a runner renamed any other
way than by `test.extend` or `it.extend`, such as an aliased import.

### Shared suites

A contract suite often owns the restore: the spec installs fake timers inside a helper it hands to
the suite, and the suite restores them in its own `afterEach`.

```ts prose reason="two files: the rule reads the imported suite from disk"
// provider.contract-suite.ts
export function runProviderContract(subject: Subject): void {
  describe('provider contract', () => {
    afterEach(() => jest.useRealTimers());
    // ...
  });
}

// fake-provider.contract.spec.ts
import { runProviderContract } from './provider.contract-suite';

const advancePastDeadline = () => {
  jest.useFakeTimers();
  jest.setSystemTime(Date.now() + 86_400_000);
};

runProviderContract({ advancePastDeadline });
```

With `followImportedSuites` on (the default), the rule follows each relative import whose binding the
file calls (`runProviderContract(...)` or `suite.run(...)`), resolves it on disk (`.ts`, `.tsx`,
`.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs`, or a directory `index`), and accepts a restore call
in that module's source. The check is one level deep and text-based. An import that is only
re-exported, never called, does not count.

For a suite the rule cannot resolve (a path alias or a workspace package), name it in
`sharedSuiteModules`.

### Caveats

Reading an imported suite from disk means an edit to the suite alone does not invalidate
`eslint --cache` for the spec. The rule caches each suite's source by modification time within one
process.

### Edits to other files

This rule also reads the suite's setup files, so its result can change when that file does.
`eslint --cache` does not notice and keeps the old result until the linted file itself changes. A
long-running editor server picks up an edit to it, because the rule re-reads it when it changes. See
[Rules that read other files](https://noctcore.github.io/eslint-plugins/filesystem-rules/).

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `fakeTimerMethods` | `string[]` | `["useFakeTimers"]` | Methods that install fake timers. |
| `restoreTimerMethods` | `string[]` | `["useRealTimers"]` | Methods that restore real timers. One call anywhere in the file satisfies the rule. |
| `followImportedSuites` | `boolean` | `true` | Accept a restore found in a relative module this file imports and calls. |
| `sharedSuiteModules` | `string[]` (globs) | `[]` | Import specifiers trusted to restore timers when the file imports and calls them. Supports `*`, `**`, `?` and `{a,b}`. |
| `requireRestore` | `boolean` | `false` | Report every fake timer call in a file with no restore, also one no later test can inherit. |

```js
'noctcore-code-quality/fake-timers-must-be-restored': ['error', {
  fakeTimerMethods: ['useFakeTimers', 'install'],
  restoreTimerMethods: ['useRealTimers', 'uninstall'],
  sharedSuiteModules: ['@acme/testing/*-suite'],
}]
```

## When not to use it

If your runner restores timers globally (for example a setup file with a global `afterEach` that
calls `useRealTimers()`).

## Credits

Based on a rule from [tsforge](https://github.com/boringstack-xyz/tsforge) (MIT). See
[THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md).
