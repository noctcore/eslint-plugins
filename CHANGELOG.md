# Changelog

<!-- Generated from changelog/releases.json by harness release-notes. Edit the changesets, not this file. -->

Each package has its own version. Each section is one publish run, named by its date, with every package and version it published. The same notes are on the [docs site](https://noctcore.github.io/eslint-plugins/changelog/) and in the GitHub release of each run.

## 2026-12-25

Published `@noctcore/eslint-plugin-async-safety` 1.0.4, `@noctcore/eslint-plugin-code-quality` 1.2.0, `@noctcore/eslint-plugin-contracts` 1.4.0, `@noctcore/eslint-plugin-nestjs` 0.4.3, `@noctcore/eslint-plugin-observability` 1.3.0, `@noctcore/eslint-plugin-prisma` 1.3.0, `@noctcore/eslint-plugin-react` 1.4.0 and `@noctcore/eslint-plugin-security` 1.4.0.

### Behaviour changes and actions needed

- `@noctcore/eslint-plugin-async-safety`: `forward-abort-signal` accepts a signal that is checked between awaited steps, and reads the signal of an object parameter. ([#512](https://github.com/noctcore/eslint-plugins/pull/512), [docs](https://noctcore.github.io/eslint-plugins/rules/async-safety/forward-abort-signal/))

  **Behaviour change:** a function that checks `signal.aborted` or calls `signal.throwIfAborted()` after an await, inside a loop that awaits, in a `finally` after one, or in a local function called at such a place is no longer reported, unless it calls `fetch`. A check in a `catch` handler counts the awaits of its own `try` block only when the function awaits again after the check, not counting a `finally` block. A parameter is a signal only when its type is `AbortSignal` (alone, in a union or an intersection), so an object or callback type that merely mentions `AbortSignal` no longer counts. For an inline object type with an `AbortSignal` property, the rule now follows that property: `query.signal` handed on (passed, stored or returned) is forwarding, while testing or reading it is not. Signals inside an array or a wrapper type such as `Readonly<{ ... }>`, and annotations of another type syntax (Flow), are no longer read. Some code is newly reported, where a test used to count as forwarding: a function that only tests its object parameter (`if (!options) return`, `options ? options.id : 1`) without handing its signal on, and one that only checks `signal!.aborted` before its first await.

  <details><summary>Details</summary>

  No option brings the old reports back.

  </details>

- `@noctcore/eslint-plugin-code-quality`: `no-conditional-expect` moved from `recommended` to `strict`, and reports only an `expect` in a `catch` clause by default. ([#507](https://github.com/noctcore/eslint-plugins/pull/507), [docs](https://noctcore.github.io/eslint-plugins/rules/code-quality/no-conditional-expect/))

  **Behaviour change:** `recommended` and the `tests` preset no longer report it; spread `strict`, or set `'noctcore-code-quality/no-conditional-expect': 'error'`, to keep it; with the `tests` preset, add it to the entry that has its `files`: `{ ...codeQuality.configs.tests, rules: { ...codeQuality.configs.tests.rules, 'noctcore-code-quality/no-conditional-expect': 'error' } }`. Where the rule is on, an `expect` in an `if`, a `switch` case, a ternary or a `&&` / `||` / `??` branch is no longer reported. Most such branches cannot skip a check: they narrow a type after its condition was asserted, assert on both arms or filter a table on purpose. A branch behind a value nothing asserted can, and it is quiet too. A `catch` is quiet as well when it cannot be skipped: its `try` runs straight to a `throw`, a certain failure such as `expect.unreachable()` or a last assertion (an awaited one for `.resolves`, `.rejects`, `.eventually` or a chai-as-promised ending such as `.rejectedWith`), and the `catch` compares something of the caught error with a value or requires your own error class. To report all of these again: `'noctcore-code-quality/no-conditional-expect': ['error', { checkBranches: true }]`.

- `@noctcore/eslint-plugin-react`: `context-value-must-be-memoized` moves from `recommended` to `strict` and is quiet when nothing under the provider comes from outside. ([#513](https://github.com/noctcore/eslint-plugins/pull/513), [docs](https://noctcore.github.io/eslint-plugins/rules/react/context-value-must-be-memoized/))

  **Behaviour change:** `recommended` no longer turns the rule on. To keep it, add `'noctcore-react/context-value-must-be-memoized': 'error'` to your config, or spread `configs.strict`. The rule also stays quiet when everything under the provider is created in the same render and the component names neither `children` nor `React.Children`, and skips test files through the new `allowIn` option (`allowIn: []` checks them again). It moved because one file cannot show how often the parents render a provider.

- `@noctcore/eslint-plugin-react`: `require-effect-cancellation` accepts a token check that drops a stale result. ([#513](https://github.com/noctcore/eslint-plugins/pull/513), [docs](https://noctcore.github.io/eslint-plugins/rules/react/require-effect-cancellation/))

  **Behaviour change:** an effect is no longer reported when every late state update is behind a check of a `useRef` counter (`const ticket = ++latest.current`) with no `await` between the check and the update, or is an updater that keeps the previous state unless a member of it equals a `const` bound before the async step. The counter has to be bumped by every run of the effect, before any early return. Such a check does not stop an update after unmount, and updates made by a function declared outside the effect are not checked. No option restores the old reports. An update in the effect body itself, or before the first `await` of a function called on the spot, is not late. Late updates in effects with `[]` and no such check are still reported.

- `@noctcore/eslint-plugin-security`: Safe `dangerouslySetInnerHTML` markup is no longer trusted once its element is written through or handed to unknown code. ([#502](https://github.com/noctcore/eslint-plugins/pull/502), [docs](https://noctcore.github.io/eslint-plugins/rules/security/require-sanitized-html/))

  **Behaviour change:** `require-sanitized-html` (opt-in) and `no-unescaped-html-response` report markup they trusted before when the JSX element it is rendered on is the initial value of a variable (`const el = <div ... />`) and the file does one of two things with that variable, or with a `const` taken from it (`const p = el.props`, `const { props } = el`, `const e2 = el`). It writes the props, the markup object or its `__html` (`el.props.dangerouslySetInnerHTML.__html = raw`, `delete`, a destructuring target, `Object.assign(el.props, x)`, `Object.defineProperty`, `Reflect.set`). Or it hands the element, its props or its markup object straight to a function or constructor the rule cannot read (`patch(el)`, `new Layout(el)`), a callback received as a parameter or a prop included (`onBuild(el)`).

  **Action needed:** build the element in the call or where it is rendered, or pass it to a component as a child or a prop.

  <details><summary>Details</summary>

  Ordinary safe code newly reports: any call outside the list below that receives such an element directly, such as `cache.set(id, el)`, the `resolve(el)` of a promise, `expect(el)`, `new ImageResponse(el)`, a method, of an object of the same file too (`this.wrap(el)`), the `dispatch(el)` of a reducer, an imported helper that only reads it, built-ins such as `Object.entries(el.props)`, `Object.is(el, previous)`, `list.includes(el)` and `structuredClone(el.props)`, a React module received from `import('react-dom/server').then(...)` or `Promise.all([import('react'), ...])` or assigned to its variable later (`S ??= await import('react-dom/server')`), a function of the file called through `wrap.call(null, el)`, `wrap.bind(null, el)` or a copy (`const w = wrap`), the setter of a `useState`, or the function of a `useCallback`, whose hook was renamed another way than in an `import` or a `const` `require` (`const { useState: useS } = React`), a prop picked by a key that is not written as a name, string or number in the brackets, which may be the markup (`log(el.props[name])`, `el.props[KEY] = 1` with a `const KEY`, a template literal), and `Object.assign(el.props, { className })`. An element without `dangerouslySetInnerHTML` never reports.

  The answer stays the same for an element that is returned, exported, rendered, passed as a child or a prop, compared with an operator, or put in an array or object literal, for an element that is assigned to its variable later, chosen by a condition or held by a `var` declared more than once, for reads and writes of other props by name (`el.props.children`, `el.key`), and for these calls: functions of `react`, `react-dom`, `preact` and `preact-render-to-string` loaded with `import`, `require` or `await import(...)` into a `const`, or a `let` or `var` that is declared once and not assigned again, the setter of a `useState` (the hook called by its own name, or renamed in an `import` or a `const` `require`), anything named `render`, `rerender`, `hydrate`, `renderToString` or `renderToStaticMarkup`, `push` and `unshift`, `console` methods, `JSON.stringify` without a replacer, `Object.keys`, `Object.freeze`, `Object.isFrozen`, `Object.getOwnPropertyNames`, `Object.hasOwn`, `Array.isArray`, `String`, `Boolean` and the other conversion functions of the language, `Object.assign({}, el.props)`, and a function or class written in the same file with its body (`useCallback((node) => ...)` included), called by its own name, when that name is neither assigned again nor also declared as something else.

  </details>

- `@noctcore/eslint-plugin-contracts`: `no-direct-process-env` allows system variables, writes and `delete`s, a child process `env`, and files named `config`, `configs`, `env` or `environment`. ([#508](https://github.com/noctcore/eslint-plugins/pull/508), [docs](https://noctcore.github.io/eslint-plugins/rules/contracts/no-direct-process-env/))

  **Behaviour change:** reading `HOME`, `PATH`, `SHELL`, `APPDATA`, an `XDG_` name and the other system variables by name is quiet, and so is `process.env` handed to a function of the same file that reads only those. `delete process.env.X`, an assignment to it, and an `if` test whose body deletes that key are quiet. `**/{config,configs,env,environment}.{ts,js,mjs,cjs,mts,cts}` joined the default `allowIn`. `process.env` passed as the `env` of a call's options, alone or spread into it, is quiet. `systemVariables: []` reports the system variables again, and passing your own `allowIn` leaves those files out. Writes, deletes and a child process `env` have no option.

  <details><summary>Details</summary>

  The new `systemVariables` option replaces the default list of names. `NODE_ENV` is never treated as a system variable.

  </details>

- `@noctcore/eslint-plugin-contracts`: `require-error-cause` moved from `recommended` to `strict`, and accepts a caught error handed on another way or listed in an `AggregateError`. ([#508](https://github.com/noctcore/eslint-plugins/pull/508), [docs](https://noctcore.github.io/eslint-plugins/rules/contracts/require-error-cause/))

  **Behaviour change:** `recommended` no longer reports a thrown error that drops the caught one, because one file cannot tell a lost error from a failure restated on purpose. Spread `strict`, or set `'noctcore-contracts/require-error-cause': 'error'`, to keep it.

  <details><summary>Details</summary>

  Where the rule is on, `new StorageError({ err })`, `new ConflictError(err)` and `new AggregateError([err], 'x')` are no longer reported. The rule cannot see into your class, so list one that drops the value in `autofixConstructors` to require `cause` again. Built-in errors and `err.message` are judged as before.

  </details>

- `@noctcore/eslint-plugin-code-quality`: `fake-timers-must-be-restored` now reports a fake clock only when a later test of the file could inherit it. ([#507](https://github.com/noctcore/eslint-plugins/pull/507), [docs](https://noctcore.github.io/eslint-plugins/rules/code-quality/fake-timers-must-be-restored/))

  **Behaviour change:** a clock faked for the whole file, or in a `describe` hook or a test that no test on the real clock follows, is no longer reported. In a loop or a `.each` suite every test of the repeated block counts as later. A file with no test, or whose test order cannot be read (concurrent and shuffled tests included), is judged as before. If your runner shuffles tests or shares globals between files, keep the old check with `'noctcore-code-quality/fake-timers-must-be-restored': ['error', { requireRestore: true }]`.

- `@noctcore/eslint-plugin-contracts`: `fetch-must-check-ok` accepts a body read on the failure path or with its own fallback, and `expect(res.status).toBe(200)` as a status check. ([#508](https://github.com/noctcore/eslint-plugins/pull/508), [docs](https://noctcore.github.io/eslint-plugins/rules/contracts/fetch-must-check-ok/))

  **Behaviour change:** a `.json()` call where the check has shown the response is bad is no longer reported when that path ends in `throw` or a bare `return` and returns no value. A status test shows that only when no success is on its other side: `===` or `!==` with 200, or a split at 300 or above. A parsed error body that is returned, yielded or carried out by a `break` or `continue` is not accepted by this. Neither is an error body read of a response that is assigned more than once, or checked through an alias such as `const ok = res.ok`. There is no option to report the allowed reads again.

  <details><summary>Details</summary>

  A `.json()` call with a fallback of its own is no longer reported either when the status is asked for on its way in the same function: it stands in a branch of an `if` that tells failed responses from good ones, or of an `if` for named status codes, or such a failure `if` stands before it or is the very next statement. A ternary, and a check the code may not reach, do not count. A fallback is an inline `.catch` handler that gives back a value, or a `try` around that statement alone whose `catch` and `finally` do not leave. The check does not have to guard the body, so a check that only logs, and an error body stored and returned later, are no longer reported.

  </details>

- `@noctcore/eslint-plugin-security`: `no-user-controlled-fetch-url` leaves `recommended`, and by default reports only URLs that request data can be seen to reach. ([#509](https://github.com/noctcore/eslint-plugins/pull/509), [docs](https://noctcore.github.io/eslint-plugins/rules/security/no-user-controlled-fetch-url/))

  **Behaviour change:** the rule is no longer on in `recommended`, because most of its reports on real projects were false alarms. Turn it back on with `'noctcore-security/no-user-controlled-fetch-url': 'error'`.

  **Action needed:** enable the rule yourself if you rely on it, with `strict` in a library, a proxy or a server whose URLs come from its callers. The default does not see a URL whose request is in another file, and published SSRF bugs in libraries often look like that.

  <details><summary>Details</summary>

  Once enabled, a URL that arrives as a function parameter, a call result, a class field or another value of unknown origin is no longer reported by default. The default reports data of the incoming request (Express, Node `http`, Koa, Hono, Nest, SvelteKit, Next, Lambda) that reaches the part of the URL that picks the host, followed through the variables of a function and one step into a function of the same file called by its name, a method of the same class called on `this`, or a method called on a name declared with the class as its type (the name is matched over the whole file). Set the new option `strict: true` to report everything the rule cannot prove fixed, as before: `'noctcore-security/no-user-controlled-fetch-url': ['error', { strict: true }]`.

  At both levels, a value fixed outside a request now counts as an origin once `/`, `?` or `#` closes it, or as the whole URL: an import or a `require`, `process.env`, `import.meta.env`, the page's own `location`, and a class field that only its declaration or the constructor fills (not `this.state`). A value with a fallback (`process.env.API_URL || other`) is still reported by `strict`. A field that the file writes anywhere else is not trusted, and neither is any field or built URL when the file writes a URL host field or a member whose name cannot be read. A service worker that sends on the request it answers is not reported.

  </details>

- `@noctcore/eslint-plugin-security`: `no-shell-interpolation` leaves `recommended`: turn it on where code starts programs with values from outside. ([#516](https://github.com/noctcore/eslint-plugins/pull/516), [docs](https://noctcore.github.io/eslint-plugins/rules/security/no-shell-interpolation/))

  **Behaviour change:** `recommended` no longer checks shell commands. With the rule on, a value in such a cmdlet's single quotes now reports when its regex admits a typographic single quote (U+2018, U+2019, U+201A or U+201B), also when the regex refuses a leading `-`.

  **Action needed:** to keep the check, add `'noctcore-security/no-shell-interpolation': 'error'` to the `rules` of your config.

  <details><summary>Details</summary>

  The rule often cannot see where a value comes from. On real projects close to half of its reports with a clear answer were on commands that were safe, such as test helpers and commands built from fixed names. It did find real problems too, so keep it on for code that starts programs with values from users, files or the network.

  It also no longer reports helpers called only with fixed text, or checked values quoted for a PowerShell cmdlet.

  A parameter counts as fixed text when its helper is not exported, every use of the helper's name is a direct call, and every call passes fixed text at that position: `has('docker')` for a helper that runs `${tool} --version`. An export, an alias, a callback use or one call with a runtime value keeps the report.

  A value checked with an anchored regex stays checked through `.replace()` or `.replaceAll()` when the search text is a literal the regex cannot admit, such as a quote. In the `-Command` argument of `powershell` or `pwsh`, when the function called comes from `child_process` and the call has no options or writes them as a plain object literal without a shell, a checked value may start with `-` when it fills the single quotes after a parameter of a `Get`, `Test`, `Stop` or `Restart` cmdlet, as in `Get-Service -Name '${name}'`. Its regex must not admit a typographic single quote, which PowerShell reads as the end of the text, and the command must not come from a variable that is written again.

  </details>

- `@noctcore/eslint-plugin-code-quality`: `no-focused-tests` no longer reports a `fit` or `fdescribe` that is a function of your own. ([#518](https://github.com/noctcore/eslint-plugins/pull/518), [docs](https://noctcore.github.io/eslint-plugins/rules/code-quality/no-focused-tests/))

  **Behaviour change:** a focused test called through a module of your own that re-exports `fit` or `fdescribe`, through the result of a call that hands a runner's `fit` on under another name, through a wrapper of your own named `it`, `test`, `describe` or `fit`, or through a `fit` received as a parameter, is missed, and no option brings it back.

  <details><summary>Details</summary>

  The call is reported when the name can be a runner's: a global, an import from a runner, or a value only read from somewhere else. A function the file writes, a parameter, a variable never written again that holds the result of an ordinary call and an import from another module are quiet. `.only` on an `it`, `test` or `describe` that is a function or class of the file is quiet too.

  </details>

- `@noctcore/eslint-plugin-code-quality`: `no-historical-comments` stays quiet when a comment describes the running program or the status of something deprecated. ([#514](https://github.com/noctcore/eslint-plugins/pull/514))

  **Behaviour change:** a history note written in one of these shapes is no longer reported, and no option brings it back.

  <details><summary>Details</summary>

  "No longer applies" and similar verbs are reported only beside a code change such as a refactor. "We no longer" and "no longer needed" are quiet after a condition such as "if the input changed", and "where it used to be" is read as a position. "Kept for backwards compatibility" is quiet in a sentence that says "deprecated". A comment about an old value the code still handles is still reported.

  </details>

- `@noctcore/eslint-plugin-security`: `no-unescaped-html-response` reports more `.length` and `.size` reads of request data, and accepts `const { length } = rows` over the result of a call. ([#498](https://github.com/noctcore/eslint-plugins/pull/498), [docs](https://noctcore.github.io/eslint-plugins/rules/security/no-unescaped-html-response/))

  **Behaviour change:** `x.length` and `x.size` written into HTML are newly reported when `x` is a name a `const` takes from the request (`const { body } = req`, then `body.size`), `||`, `??`, `&&` or `?:` with request data as a possible value (`(req.query || rows).length`), `JSON.parse` of request data (`JSON.parse(req.body.raw).length`), or `ctx.request.body` or a member of it. A sender can put a string under either name. This also reports code that is safe because the value is a real list, string or file: `const { file } = req` then `file.size`, `const { files } = req` then `files.length`, `(req.query.tags || []).length`, `const { headers } = req` then `headers.accept.length`, and a value the code checked first (`Array.isArray(items) ? items.length : 0` after `const { body: { items } } = req`, or `(Array.isArray(req.query.tags) ? req.query.tags : []).length`). Write `Number(items.length)` there. The rule is opt-in, so `recommended` is unchanged.

  <details><summary>Details</summary>

  `const { length } = rows`, with `length` as the only key, is no longer reported when `rows` is the result of a function outside the file that is given no request object, and the file uses the object that function belongs to only for that call, such as `await db.all()` or `await searchProducts(String(req.query.q))`. A second writing of `db` or `all` in the file, also as a member (`container.db`), a private field (`this.#db`) or within a string, or a computed key anywhere in the file (`MAP[char]`) keeps the report. So does a module imported whole under a name its path does not give it (`import db from './database'`), and another module path that ends in the name of the called object or function (`'./jobs/queue'` beside `import { queue } from './jobs'`). So does a list method whose callback is not an arrow function of at most two parameters, an optional read of the result (`rows?.map(...)`), or a member of it given type arguments without a call (`(rows.map<Row>)(...)`). A count from an injected service (`const { length } = await this.search.find(q)`) keeps it too: read `rows.length` or write `Number(length)`. The rule doc lists what is accepted. A destructured `size`, and `length` beside other keys, are judged as before.

  </details>

- `@noctcore/eslint-plugin-security`: `no-shell-interpolation` keeps checking a helper declared in the file when its name is also in `extraCallees`. ([#463](https://github.com/noctcore/eslint-plugins/pull/463), [docs](https://noctcore.github.io/eslint-plugins/rules/security/no-shell-interpolation/))

  **Behaviour change:** with a helper's name in `extraCallees`, a call that passes built text to that helper after its first argument is reported when the helper hands that parameter on. A helper that hands it to a shell (`powerShell(opts, `gci ${dir}`)` into `execSync(cmd, opts)`) already reports without the option, unless it is named `exec`, `execSync`, `spawn`, `spawnSync`, `execFile` or `execFileSync`, because without the option such a call is read as that function. A helper named `exec` or `execSync` is then newly reported too, and one named `spawn`, `spawnSync`, `execFile` or `execFileSync` only when the command comes after its second argument. A helper that passes it to a call matched by an `extraCallees` name (`util.powerShell(cmd)`, or a harmless `db.run(sql)` when `run` is listed) reports too, although it is silent without the option. A project with no `extraCallees` sees nothing new.

  <details><summary>Details</summary>

  The rule doc now has a section on runners in another module: which names `extraCallees` matches and which shapes it does not cover.

  </details>

- `@noctcore/eslint-plugin-contracts`: `money-must-be-decimal` moved from `recommended` to `strict`, and skips whole-number fields and totals that are not money. ([#508](https://github.com/noctcore/eslint-plugins/pull/508), [docs](https://noctcore.github.io/eslint-plugins/rules/contracts/money-must-be-decimal/))

  **Behaviour change:** `recommended` no longer reports money typed as `number`, because nothing in one file tells an amount in whole cents from a decimal amount. Spread `strict`, or set `'noctcore-contracts/money-must-be-decimal': 'error'`, to keep it.

  <details><summary>Details</summary>

  Where the rule is on, it now skips `z.number().int()`, `@IsInt()`, the names `amount_paid`, `amount_total`, `amount_off` and `unit_amount`, totals of usage, height, time, conflicts, count or size, and a `total` with no clearly money field beside it. Setting `minorUnitPatterns` replaces the default names.

  </details>

- `@noctcore/eslint-plugin-code-quality`: `no-narration-comments` moved from `recommended` to `strict`, and skips a step comment with a reason, a premise or a sentence carried on. ([#514](https://github.com/noctcore/eslint-plugins/pull/514))

  **Behaviour change:** `recommended` no longer reports it. Spread `strict`, or set `'noctcore-code-quality/no-narration-comments': 'error'`, to keep it.

  <details><summary>Details</summary>

  A first sentence with `because`, `since`, `to avoid` or `what makes` is not reported, nor is "let's imagine", "let's say", "let's assume", "let's suppose" or "let's pretend", nor a line comment that carries on a sentence from the line above.

  Where the rule is on, the comments above are no longer reported, and no option brings those reports back.

  </details>

- `@noctcore/eslint-plugin-prisma`: `no-raw-sql-outside-allowlist` leaves `recommended` and no longer reports a raw method that a test only uses as a mock. ([#511](https://github.com/noctcore/eslint-plugins/pull/511), [docs](https://noctcore.github.io/eslint-plugins/rules/prisma/no-raw-sql-outside-allowlist/))

  **Behaviour change:** `recommended` no longer checks raw SQL, including the `*Unsafe` methods, which did catch a real problem.

  **Action needed:** to keep the check, add `'noctcore-prisma/no-raw-sql-outside-allowlist': 'error'` to your config.

  <details><summary>Details</summary>

  Which files may run raw SQL is a decision of the project (`allowIn`), and an `*Unsafe` call whose text is fixed or set by the operator is reported like a dangerous one, so too few reports on open-source projects were problems. Quiet now: `.mock` and `.mockXxx` on a raw method, and `expect`, `vi.mocked` and `jest.mocked` around it, unless the result of `vi.mocked` or `jest.mocked` is called, tagged or run through `call`, `apply` or `bind`.

  </details>

- `@noctcore/eslint-plugin-prisma`: `no-request-body-in-write` no longer checks a file that imports from `msw`, `msw/*` or `@mswjs/data`. ([#511](https://github.com/noctcore/eslint-plugins/pull/511), [docs](https://noctcore.github.io/eslint-plugins/rules/prisma/no-request-body-in-write/))

  **Behaviour change:** a file that imports one of these modules and also writes through a real Prisma client is no longer checked.

  <details><summary>Details</summary>

  Writes in such mock request handlers go to an in-memory store, not to Prisma.

  </details>

- `@noctcore/eslint-plugin-prisma`: `prisma-write-in-transaction` leaves `recommended`, and no longer reports writes that are already atomic or that cannot both run. ([#511](https://github.com/noctcore/eslint-plugins/pull/511), [docs](https://noctcore.github.io/eslint-plugins/rules/prisma/prisma-write-in-transaction/))

  **Behaviour change:** `recommended` no longer checks for writes outside a transaction. The name `tx` alone does not make a parameter a transaction client. Test files and `test`, `tests`, `testing`, `__tests__` and `__mocks__` folders are no longer checked, looking only at the path below the working directory; set `allowIn: []` to check them again.

  **Action needed:** to keep the check, add `'noctcore-prisma/prisma-write-in-transaction': 'error'` to your config.

  <details><summary>Details</summary>

  On open-source projects too few of its reports were problems: writes that are independent or safe to repeat read the same as writes that must commit together. It now also skips test code by default.

  It accepts a function or array passed to `<prisma-like>.transaction`, also through a local `transaction` binding, writes that are all on a parameter that holds a transaction client, and, outside loops, writes in opposite or returning branches and a `catch` write beside one that ends its `try` block (not a block that declares with `using` or `await using`). A client parameter is one typed `Prisma.TransactionClient`, the first of a callback given to a call whose name ends in `transaction`, or one of a local helper that only ever receives a transaction client. A write through another client on the same path as a transaction client write is still reported. It reports the second write on a path, which can be a later line than before. New options: `transactionFunctions` for wrappers with other names, and `allowIn`.

  </details>

- `@noctcore/eslint-plugin-code-quality`: `no-process-exit` moved from `recommended` to `strict`, and allows exits in entry files, in load-time code and in `cli.*` files. ([#514](https://github.com/noctcore/eslint-plugins/pull/514))

  **Behaviour change:** `recommended` no longer reports it. Spread `strict`, or set `'noctcore-code-quality/no-process-exit': 'error'`, to keep it.

  <details><summary>Details</summary>

  An entry file exports nothing, does not use the name `exports`, and has a shebang, a `process.on` or `process.once` registered on load, or a call on load of a function it declares. In other files an exit is allowed in top-level statements, in a top-level `async` IIFE and in a `.then` or `.catch` callback on a call or a dynamic import made on load. Exits in exported functions, class methods and factories are still reported.

  Where the rule is on, a bare top-level `process.exit()` in a module with exports is quiet, and `**/cli.{ts,js,mjs,cjs,cts,mts}` joins the default `allowIn`. There is no option that reports load-time exits again. To check `cli` files, set `allowIn` to the defaults you want without that glob.

  </details>

- `@noctcore/eslint-plugin-react`: `no-prop-drilling` no longer counts a prop that a second child also needs, or props that configure a `*Provider`. ([#513](https://github.com/noctcore/eslint-plugins/pull/513), [docs](https://noctcore.github.io/eslint-plugins/rules/react/no-prop-drilling/))

  **Behaviour change:** a prop now counts only when all of its reads go to one child name, and a child whose name ends in `Provider` is not reported. No option restores the old reports. Projects see no new errors.

- `@noctcore/eslint-plugin-react`: `props-must-be-visual` reads the declared type and whole words of a name, so flags, callbacks, record ids and server arguments are no longer taken for identity or secrets. ([#513](https://github.com/noctcore/eslint-plugins/pull/513), [docs](https://noctcore.github.io/eslint-plugins/rules/react/props-must-be-visual/))

  **Behaviour change:** a secret name (`token`, `jwt`, `secret`, `apiKey`, `credential`) now reports only when the member is typed `string`, `number`, `unknown` or `any`, or has no type, so a secret wrapped in a named or inline type goes quiet. A secret name ending in `Id` or `Ids` (`credentialId`) is the id of a record and is quiet too; a `denyPropNames` pattern of your own that matches it reports it again. Identity names and custom `denyPropNames` patterns stay quiet on booleans, functions, React node, element and component types, other `*Props` types and indexed access. No option restores the other old reports. A `denyPropNames` pattern of your own that matches a built-in secret name brings its named and object types back; one spelled exactly like a default pattern does not, so write `^credentials$`, not `credential`. `recommended` users see no new errors.

  <details><summary>Details</summary>

  It is also quiet on `captchaToken`, `recaptchaToken`, `turnstileToken` and `hcaptchaToken`, on a default name that stops inside a word (`currentUsername`), and in a `.ts`, `.mts` or `.cts` file that takes nothing from React and names no `React` or `JSX` type. To check the names again, add a pattern such as `^currentUsern` or `^captchaToken$` to `denyPropNames`, together with the defaults, because your list replaces them. An `npm:` specifier, a versioned URL and a `/// <reference>` are not read as taking from React. No option checks such a plain file; a types file for components is checked when it is `.tsx` or imports from React.

  </details>

- `@noctcore/eslint-plugin-security`: A check on a raw request value stops counting once the value is handed to other code before the sink. ([#499](https://github.com/noctcore/eslint-plugins/pull/499), [docs](https://noctcore.github.io/eslint-plugins/rules/security/no-user-controlled-redirect/))

  **Behaviour change:** `no-user-controlled-redirect`, `no-user-controlled-fetch-url`, `no-shell-interpolation`, `require-path-containment` and `no-unescaped-html-response` report a value they trusted before when three things hold. The value is a `const` taken as it is from the query, the body or the cookies of a request (`const next = req.query.next`, `const { next } = await request.json()`), which may be an array. A regex, `includes(String(next))` or host check approved it. Then a call received it before the sink: straight (`mutate(next)`), spread, in a literal argument, or through a `const` object or array that holds it (`box.v.push('//evil')`). When the sink is in a callback, a call written below the callback counts too.

  **Action needed:** test the type in the check (`typeof next !== 'string' || !RE.test(next)`) or convert the value first (`String(req.query.next)`). Either one makes it a string, which no call can change. Write the test on the name itself, in the condition: a `const isText = typeof next === 'string'` tested later does not count, and neither does a loose `next == '/home'`, which an array can pass.

  <details><summary>Details</summary>

  Ordinary safe code newly reports: a logger (`logger.info(next)`), a query (`db.find({ next })`), a session or cookie call (`res.cookie('next', next)`), a second check from another module after the first (`!RE.test(next) || !isSafe(next)`), and any other call the rule cannot read, an imported `fetch(next)` (node-fetch, undici), `Array.from(next)`, `Object.prototype.hasOwnProperty.call(ROUTES, next)` (`Object.hasOwn` does not), a method or class of the same file and a function declaration with TypeScript overloads included. So does a `node:path` function reached another way: through a `var` or `let` binding (`var path = require('path')`), taken from `path` by another `const` (`const { join } = path`), an inline `require('path').join(...)`, `await import('node:path')`, or TypeScript's `import path = require('path')`. An earlier sink call with the same value counts too, such as a first `res.redirect(next)`, `execFile('ls', [next])` or `got(next)`. So does a call in a branch that leaves, unless the last statement of that branch is itself a `return`, `throw`, `break` or `continue`: a branch that ends in a `try` or an `if`/`else` whose arms all return still counts. A type assertion (`as string`) or an `Array.isArray(next)` test does not keep the check.

  The answer stays the same for `console` methods, conversions such as `String(next)`, `Number(next)` or `encodeURIComponent(next)` and `fetch`, each written with the bare global name (`globalThis.fetch(next)`, `btoa(next)` and `escape(next)` count as other calls), functions called on an import of `node:path` or on a `const` bound to `require('path')` (`path.join`, `path.posix.join`, `join` from `import { join }` or `const { join } = require('path')`), literal regexes, a function declaration (without overloads) or `const` function of the same file called by its name, a value nested deeper in an argument or copied to another name first, route params and headers. It also stays the same for a call written inside another function or callback (`db.$transaction(async (tx) => tx.log.create({ next }))`, `items.forEach(() => save(next))`), unless the check or the sink is directly in that same function.

  A callee named like a member every object has (`toString.call(next)`, `hasOwnProperty.call(TABLE, next)`) no longer makes these rules throw.

  </details>

- `@noctcore/eslint-plugin-code-quality`: `no-real-network-in-unit-tests` moved from `recommended` to `strict`, and skips a test file that imports from `msw` or starts its own server. ([#507](https://github.com/noctcore/eslint-plugins/pull/507), [docs](https://noctcore.github.io/eslint-plugins/rules/code-quality/no-real-network-in-unit-tests/))

  **Behaviour change:** `recommended` and the `tests` preset no longer report it; spread `strict`, or set `'noctcore-code-quality/no-real-network-in-unit-tests': 'error'`, to keep it; with the `tests` preset, add it to the entry that has its `files`: `{ ...codeQuality.configs.tests, rules: { ...codeQuality.configs.tests.rules, 'noctcore-code-quality/no-real-network-in-unit-tests': 'error' } }`. Where the rule is on, a real request in a file with an `msw` or `msw/*` import is missed, for example one MSW lets through because `onUnhandledRequest` is not `'error'`. In a file that calls `.listen()` with a written port or Node's `createServer`, a request to a host the rule cannot read is missed too, and no option brings that back; a URL whose text starts with a host other than this machine is still reported. To report the `msw` files again: `'noctcore-code-quality/no-real-network-in-unit-tests': ['error', { mockServerModules: [] }]`.

- `@noctcore/eslint-plugin-security`: `no-user-controlled-redirect` leaves `recommended`, and by default reports only targets that request data can be seen to reach. ([#509](https://github.com/noctcore/eslint-plugins/pull/509), [docs](https://noctcore.github.io/eslint-plugins/rules/security/no-user-controlled-redirect/))

  **Behaviour change:** the rule is no longer on in `recommended`, because most of its reports on real projects were false alarms. Turn it back on with `'noctcore-security/no-user-controlled-redirect': 'error'`.

  <details><summary>Details</summary>

  Once enabled, a redirect target that arrives as a function parameter, a call result, a class field or a stored value is no longer reported by default. Set the new option `strict: true` to report every target the rule cannot prove fixed, as before: `'noctcore-security/no-user-controlled-redirect': ['error', { strict: true }]`.

  At both levels, a value fixed outside a request now counts as an origin once `/`, `?` or `#` closes it, or as the whole target: an import or a `require`, `process.env`, `import.meta.env`, the page's own `location`, and a class field that only its declaration or the constructor fills (not `this.state`). A value with a fallback (`process.env.API_URL || other`) is still reported by `strict`. A field that the file writes anywhere else is not trusted, and neither is any field or built URL when the file writes a URL host field or a member whose name cannot be read. A `Location` header is not reported when the literal status 201 is set in the same call chain or response init, since browsers do not follow it.

  </details>

- `@noctcore/eslint-plugin-security`: Templates that repeat each other many times no longer crash or stall the URL, shell and HTML rules. ([#510](https://github.com/noctcore/eslint-plugins/pull/510), [docs](https://noctcore.github.io/eslint-plugins/rules/security/no-user-controlled-fetch-url/))

  **Behaviour change:** a value built from more than 5,000 pieces, or a command that reads more than about 32,000 characters from several constants, can be reported even when all of it is fixed text. A piece is a value or a constant, counted each time it is read; the text around it does not count, and a command counts only its runtime values. Ordinary code stays far below that: the largest value in 21 open source projects has 22 pieces.

  <details><summary>Details</summary>

  A template that reads another one many times, which itself reads a third one many times, stands for a huge amount of text in a short file. `no-user-controlled-fetch-url` and `no-user-controlled-redirect` stopped the whole lint run with `Maximum call stack size exceeded`, `no-shell-interpolation` ran for minutes and `no-unescaped-html-response` took seconds. Each now reads a fixed number of pieces of one value and treats the rest as unknown, so a value that is only partly read is still reported unless something else proves it, such as a URL whose text before that point already fixes the origin (`https://api.example.com/`).

  `no-shell-interpolation` also no longer crashes on a command that holds a string literal of several hundred thousand characters, or stalls on a `find` or package runner argument made of many values next to each other.

  </details>

- `@noctcore/eslint-plugin-contracts`: `schema-enum-field-consistency` moved from `recommended` to `strict`: it matches fields by name, which mixes up unrelated objects. ([#521](https://github.com/noctcore/eslint-plugins/pull/521), [docs](https://noctcore.github.io/eslint-plugins/rules/contracts/schema-enum-field-consistency/))

  **Behaviour change:** `recommended` no longer reports a `z.string()` field that is an enum elsewhere in the module. Spread `configs.strict`, or set `'noctcore-contracts/schema-enum-field-consistency': 'error'`, to keep it.

- `@noctcore/eslint-plugin-observability`: `no-sensitive-fields-in-logs` leaves `recommended`, and skips fixed values, metadata reads and token ids. ([#515](https://github.com/noctcore/eslint-plugins/pull/515), [docs](https://noctcore.github.io/eslint-plugins/rules/observability/no-sensitive-fields-in-logs/))

  **Behaviour change:** `recommended` no longer checks log calls for sensitive names. With the rule on, a credential typed into the log call, the length of a secret and a token id used as the credential are no longer reported, and no option brings those three back, `denyNames` included.

  **Action needed:** to keep the check, add `'noctcore-observability/no-sensitive-fields-in-logs': 'error'` to your config.

  <details><summary>Details</summary>

  The rule judges by names, and on open-source projects too many of its reports were on names that held a record id and not a credential.

  These no longer report: `{ password: 'x' }`, `secret.length`, `accessToken.expires_at`, `tokenId` and `apiKeyId`. `secretId`, `cookieId` and `tokenKey` still report, and so do a method call such as `token.charAt(0)` and a mask that a later spread writes over (`{ password: '***', ...user }`).

  </details>

- `@noctcore/eslint-plugin-observability`: `structured-log-arguments` leaves `recommended`: enable it where your logger takes a context object. ([#515](https://github.com/noctcore/eslint-plugins/pull/515), [docs](https://noctcore.github.io/eslint-plugins/rules/observability/structured-log-arguments/))

  **Behaviour change:** `recommended` no longer reports a template literal with values in a log message.

  **Action needed:** to keep the check, add `'noctcore-observability/structured-log-arguments': 'error'` to your config. Set `loggers` (default `console`, `logger`, `log`) to the logger names that take a context object, for example `['error', { loggers: ['logger', 'log'] }]`.

  <details><summary>Details</summary>

  Whether a logger has a place for structured fields is a fact about the project that the rule cannot see, and on open-source projects too many of its reports were on loggers that take only a message.

  </details>

- `@noctcore/eslint-plugin-code-quality`: `no-vacuous-expect` moved from `recommended` to `strict`, and skips a sole truthy check and a backed `typeof` check. ([#507](https://github.com/noctcore/eslint-plugins/pull/507), [docs](https://noctcore.github.io/eslint-plugins/rules/code-quality/no-vacuous-expect/))

  **Behaviour change:** `recommended` and `tests` no longer report it. Spread `strict`, or set `'noctcore-code-quality/no-vacuous-expect': 'error'`, to keep it.

  <details><summary>Details</summary>

  Where the rule is on, it no longer reports a sole `toBeTruthy` or `toBeFalsy`: `weakMatchers` now defaults to `['toBeDefined', 'not.toBeUndefined']`, and `expect(typeof x)` is quiet when the same test pins `x` with another assertion. To report both again: `'noctcore-code-quality/no-vacuous-expect': ['error', { weakMatchers: ['toBeDefined', 'toBeTruthy', 'toBeFalsy', 'not.toBeUndefined'], strictTypeof: true }]`.

  </details>

- `@noctcore/eslint-plugin-react`: `no-unguarded-web-storage` moves from `recommended` to `strict`, allows mock folders, and reports only storage writes in Electron code. ([#513](https://github.com/noctcore/eslint-plugins/pull/513), [docs](https://noctcore.github.io/eslint-plugins/rules/react/no-unguarded-web-storage/))

  **Behaviour change:** `recommended` no longer turns the rule on. To keep it, add `'noctcore-react/no-unguarded-web-storage': 'error'` to your config, or spread `configs.strict`. `**/testing/mocks/**` and `**/__mocks__/**` join the default `allowIn`. In a file that loads `electron`, or whose nearest `package.json` depends on it, reads, `removeItem` and `clear` are no longer reported, because the user cannot switch storage off in an Electron window. Writes still report. To get the old reports back, set `detectElectron: false`, and set `allowIn` to your own list of test globs. A project that already sets `allowIn` does not get the new mock globs. It moved because the files often do not say where the code runs.

### Fixes

- `@noctcore/eslint-plugin-code-quality`: `prefer-early-return` no longer crashes on a class method without a body. ([#505](https://github.com/noctcore/eslint-plugins/pull/505))

  <details><summary>Details</summary>

  With `@babel/eslint-parser` and TypeScript syntax, the rule threw on a method that is abstract, overloaded or in a `declare class`, which stopped the whole ESLint run. Files that ESLint could lint before give the same reports.

  </details>

- `@noctcore/eslint-plugin-contracts`: `no-error-stringify` no longer reports `toString()`, a template or `+ ''` on a parameter or never reassigned variable that `instanceof Error` has ruled out. ([#521](https://github.com/noctcore/eslint-plugins/pull/521), [docs](https://noctcore.github.io/eslint-plugins/rules/contracts/no-error-stringify/))

- `@noctcore/eslint-plugin-nestjs`, `@noctcore/eslint-plugin-security`: Rules no longer crash on classes in plain JavaScript files. ([#505](https://github.com/noctcore/eslint-plugins/pull/505))

  <details><summary>Details</summary>

  With ESLint's default parser, `security/no-unescaped-html-response` threw on any class method that returns a value, `security/no-user-controlled-redirect` on a class between two assignments of a redirect builder (`let builder = res.redirect()`), and `nestjs/worker-extends-job-host` on any class. That stopped the whole ESLint run. With a parser that sets `decorators` only where one is written, such as `@babel/eslint-parser`, `security/no-shell-interpolation` could throw as well. With Babel's TypeScript syntax, `security/server-action-through-client` threw on a class method without a body (abstract, overloaded or in a `declare class`). Files that ESLint could lint before give the same reports.

  </details>

- `@noctcore/eslint-plugin-security`: `no-user-controlled-redirect` no longer crashes on two constants that are declared from each other. ([#509](https://github.com/noctcore/eslint-plugins/pull/509), [docs](https://noctcore.github.io/eslint-plugins/rules/security/no-user-controlled-redirect/))

  <details><summary>Details</summary>

  `const b = c; const c = b; res.redirect(b);` stopped ESLint with "Maximum call stack size exceeded". Now `strict: true` reports it, and the default, which looks for request data, does not.

  </details>

## 2026-12-19

Published `@noctcore/eslint-plugin-architecture` 1.1.4, `@noctcore/eslint-plugin-async-safety` 1.0.3, `@noctcore/eslint-plugin-code-quality` 1.1.1, `@noctcore/eslint-plugin-contracts` 1.3.0, `@noctcore/eslint-plugin-dates` 0.2.0, `@noctcore/eslint-plugin-electron` 0.2.2, `@noctcore/eslint-plugin-llm` 0.1.6, `@noctcore/eslint-plugin-monorepo` 1.0.3, `@noctcore/eslint-plugin-nestjs` 0.4.2, `@noctcore/eslint-plugin-observability` 1.2.1, `@noctcore/eslint-plugin-prisma` 1.2.0, `@noctcore/eslint-plugin-query` 0.4.1, `@noctcore/eslint-plugin-react` 1.3.1, `@noctcore/eslint-plugin-rsc` 0.1.6, `@noctcore/eslint-plugin-security` 1.3.1, `@noctcore/eslint-plugin-three` 0.1.2, `@noctcore/eslint-utils` 0.4.0 and `@noctcore/lint-meta-rules` 1.5.0.

### Behaviour changes and actions needed

- `@noctcore/eslint-plugin-contracts`: Add opt-in `require-explicit-locale` and `no-checksum-weights-outside-module`: no locale on `toLocale*String`, `Intl` and `localeCompare`, and a copied identifier checksum weight vector. ([#458](https://github.com/noctcore/eslint-plugins/pull/458), [docs](https://noctcore.github.io/eslint-plugins/rules/contracts/require-explicit-locale/))

  **Behaviour change:** none for a project that spreads `recommended` or `strict`; both rules are off until you enable them.

  <details><summary>Details</summary>

  `require-explicit-locale` flags `toLocaleString()`, `toLocaleDateString()`, `toLocaleTimeString()`, the `Intl` constructors that take a locale and `localeCompare()` called with no locale, `undefined` or `void 0`. An immediate `.resolvedOptions()` read and a shadowed `Intl` are left alone. A string, a variable or a spread counts as a decision and is left alone, as are test, story and `__tests__` files (`allowIn`). `no-checksum-weights-outside-module` flags an array literal of numbers equal to a configured weight vector (PESEL, NIP and REGON by default, replaced by `vectors`) outside `allowIn`.

  </details>

- `@noctcore/eslint-plugin-async-safety`: `require-fetch-timeout` now follows an options identifier to its `const` object literal, so `const init = { method: 'POST' }; fetch(url, init)` is reported. ([#458](https://github.com/noctcore/eslint-plugins/pull/458), [docs](https://noctcore.github.io/eslint-plugins/rules/async-safety/require-fetch-timeout/))

  **Behaviour change:** a project that spreads `recommended` may see new reports where the options argument of the global `fetch` is a locally built, non-exported `const` object with no `signal`. The object is followed only when every other use of it is a plain property read; a `let`, a parameter, a spread, a computed key, an export, an alias, calling a method on it, or passing it to any call keeps the skip. A configured wrapper is judged exactly as before. An inline options literal with a computed key the rule cannot read (`{ [K]: ctrl.signal }`) or a `__proto__: base` entry is now skipped too, where it was reported before.

  **Action needed:** add `signal: AbortSignal.timeout(ms)` to the options object, or apply the editor suggestion (for a locally built object it rewrites the call's argument to `{ ...init, signal: AbortSignal.timeout(ms) }`, so every call or loop pass gets a fresh signal).

- `@noctcore/lint-meta-rules`: Six new opt-in rules: `docs-cited-paths-exist`, `claude-md-imports-agents-md`, `agent-doc-size`, `no-em-dash`, `translation-catalog-parity` and `comment-rule-id-exists`. ([#459](https://github.com/noctcore/eslint-plugins/pull/459), [docs](https://noctcore.github.io/eslint-plugins/rules/lint-meta-rules/no-em-dash/))

  **Behaviour change:** none for a bare `createAllRules()`. Four rules are in the main entry but in `OPT_IN_RULE_IDS`, so it skips them (code that builds every rule from `RULE_FACTORIES` or `RULE_IDS` itself does build them now, and `no-em-dash` fires on all tracked text unless you exclude paths), and the other two are on the `/i18n` and `/resolved-config` entries, which are not in `createAllRules()` at all. A project that spreads the defaults sees no new violation.

  **Action needed:** none to upgrade. To adopt a rule, create it with its options (`catalogs`, `configGlobs`, `docGlobs`, `exclusions` and so on) and add it to your registry; see each rule's page.

  <details><summary>Details</summary>

  `docs-cited-paths-exist` flags a backticked repo path in the configured docs that no longer exists. It starts from the `roots` you name, skips globs, fenced blocks, paths git ignores (build output) and lines carrying an inline history marker, and reports the line. `claude-md-imports-agents-md` flags a `CLAUDE.md` that has no `@AGENTS.md` import line outside a code fence when both files exist, since Claude Code loads `CLAUDE.md` files only. `agent-doc-size` flags an agent doc over a line limit (default 200, files configurable). `no-em-dash` flags an em dash (U+2014) or en dash (U+2013) in tracked text, except in a map of globs to reasons you configure; it only reports, because the harness has no fix mode.

  `translation-catalog-parity` (`@noctcore/lint-meta-rules/i18n`) flags a language of a catalog set that lacks a key the reference language has or carries one it does not, with plural suffixes collapsed, and a plural base missing a form its language needs per `Intl.PluralRules`. `comment-rule-id-exists` (`@noctcore/lint-meta-rules/resolved-config`) flags a backticked `plugin/rule-name` in a source comment when `plugin` is a registered ESLint plugin that has no such rule.

  </details>

- `@noctcore/lint-meta-rules`: Two new opt-in rules on the `@noctcore/lint-meta-rules/typescript` entry: `spawn-cmd-shim-safe` and `tests-write-only-under-tmpdir`. ([#461](https://github.com/noctcore/eslint-plugins/pull/461), [docs](https://noctcore.github.io/eslint-plugins/rules/lint-meta-rules/spawn-cmd-shim-safe/))

  **Behaviour change:** `spawn-cmd-shim-safe` and `tests-write-only-under-tmpdir` change nothing for a project on the defaults, because both are on a sub-entry that `createAllRules()` never builds. `node-version-parity` does run in a bare `createAllRules()` (and fails CI by default), and the main new case is a Dockerfile it did not report before under the default options: `ARG BASE=node:20-slim` with `FROM $BASE` while `.nvmrc` says 22 now fails the rule, because the ARG default is resolved (see below). Both new rules need the optional peer `typescript`.

  **Action needed:** if `node-version-parity` now reports `FROM node:20...` for an `ARG BASE=node:20-slim` and `FROM $BASE` while your `.nvmrc` says 22, align the ARG default with the version file (the build already used that default unless a `--build-arg` overrides it). Nothing else is needed to upgrade. To adopt a new rule, create it with its options and add it to your registry; see each rule's page.

  <details><summary>Details</summary>

  `spawn-cmd-shim-safe` flags a JS or TS file that starts a package manager or a `node_modules/.bin` CLI by name with `spawn`, `spawnSync`, `execFile` or `execFileSync` (`pnpm`, `npx`, `npm`, `yarn`, `corepack`, `tsx`, `turbo` and any installed CLI by default), including through a same-file `const` or a local wrapper function. Only the functions of `child_process` count (named, renamed, namespace or required): cross-spawn, nano-spawn, execa and pty spawns are not reported. On Windows each of those is a `.cmd` shim that Node cannot start without a shell. It leaves alone a program from a helper you name in `helpers` (for example `spawnPlan`), `process.execPath` with a JS entry, a real executable, and a spawn with an explicit `shell` option whose program and arguments are all string literals.

  `tests-write-only-under-tmpdir` flags an `fs` or `fs/promises` write, remove or create call (`writeFile`, `mkdir`, `rm`, `cp` and the rest, with their `Sync` forms) in a test file whose path visibly starts at `process.cwd()`, `import.meta.dirname`, `__dirname` or a function named in `repoRootHelpers`. A path through `os.tmpdir()` or `mkdtemp`, and any path it cannot resolve, is left alone. Fixture copies built from the repo are exempted with `allowedFiles` or `allowedPaths`.

  `node-version-parity` reads global `ARG` defaults in a Dockerfile `FROM`. `ARG BASE=node:22-alpine` then `FROM $BASE` (or `${BASE}`, `${BASE:-node:22}`, `${REGISTRY}/node:${NODE_VERSION}-slim`) is now judged as the image it names: a node image on another major is reported with its resolved name, and one on the right major, or a non-node image, passes. A variable with no default is still reported as unresolvable (always when it mentions node, and under `reportUnresolvableFrom` otherwise). Docker's `${NAME:-word}`, `${NAME-word}`, `${NAME:+word}` and `${NAME+word}` forms are read exactly as Docker defines them, and a backslash-escaped dollar stays literal. This only removes false positives from `reportUnresolvableFrom` and the node-mentioning case, and can surface a real mismatch an unresolved variable used to hide. The other two gaps in the issue (a deleted version file, a `setup-node` expression) were already options: `requireVersionFile` and `allowExpressionNodeVersion: false`.

  </details>

- `@noctcore/eslint-plugin-electron`, `@noctcore/eslint-plugin-security`, `@noctcore/eslint-utils`: A containment check against a member of an object (`cfg.root`, a walked array) no longer counts when that member can change before the test, and a broad base read through a literal is refused. ([#436](https://github.com/noctcore/eslint-plugins/pull/436))

  **Behaviour change:** `require-path-containment` (security) and `no-renderer-setting-to-fs` (electron), both in `recommended`, report again where a containment check relied on one of the shapes below, so a project that spreads `recommended` may see new errors.

  <details><summary>Details</summary>

  A base read as a member is refused when something that can run before the test may change that member: a write to it, to a member above or under it, or under a key that is not fixed (`o.c = '/'`, `o[k] = x`, `ROOTS.length = 0`), the same through another name that holds the object (`const p = o; p.c = '/'`, which counts even after the test when the object is made outside the function), a method that may write it (`ROOTS.push('/')`, also `unshift`, `splice`, `fill`, and any method of an import of a local module or a package, such as `cfg.setRoot(x)`), and the object handed to a call, a tagged template, stored or exported (`mutate(o)`, `Object.assign(o, x)`, `Reflect.set(o, 'c', '/')`, `Object.defineProperty(o, 'c', d)`, `logger.info(o)`). A write to another fixed key (`o.hits++`, `o.cache.x = 1`, `ROOTS.label = 'x'`), handing the member itself on (`log(o.c)`), a method of a Node built-in module, and calls that only read (`JSON.stringify(o)` without a replacer function, `structuredClone(o)`, `console` methods, `util.inspect`, `util.format`, `util.isDeepStrictEqual`, `ROOTS.join(',')`) leave the check as it was. A broad value is now found through an object or array literal entry (`const o = { c: '/' }` then `o.c`), a destructured literal (`const [b] = ['/']`, `const { b } = { b: '/' }`, also through a second destructuring), a destructuring default that may apply because the value beside it may be `undefined` (`const [b = '/'] = [maybe()]`, `const { root = '/' } = opts`), and an array walked by `for...of` through a name, an alias or a member (`const ROOTS = [BASE, '/']`, `const ROOTS = A`, `for (const r of cfg.roots)`). A method called on a held member still reads it (`cfg.root.trim()` is refused when `cfg.root` may change). Not seen, and listed in the rule docs: a write through the array a callback gets, a writing method named like a reading array method, and a change to the object behind a base that is a method's result (`cfg.getRoot()`).

  </details>

- `@noctcore/eslint-plugin-security`: A name read inside a `with` body and declared outside it now counts as something the `with` object may supply, in the path, HTML response, nosniff and fetch rules. ([#435](https://github.com/noctcore/eslint-plugins/pull/435))

  **Behaviour change:** in a classic script, `require-path-containment`, `no-unescaped-html-response`, `require-nosniff-with-dynamic-content-type` and `no-user-controlled-fetch-url` can report new errors inside `with` bodies, including in projects that use `recommended` as-is.

  <details><summary>Details</summary>

  In `require-path-containment`, a name read inside `with (req.query) { ... }` (any request object or member of one) and declared outside the body, or not declared at all, is request input: `with (req.query) { fs.unlinkSync('/srv/files/' + name) }` reports. A path resolved and checked for containment before a `with` no longer counts as checked when it is read inside the body, whatever the `with` object is, since the read may be the object's member. A guard written inside a `with (req.query)` body that reads names declared outside it (`req`, `path`, an allowlist) proves nothing either, so an allowlist, regex or `path.resolve` and `startsWith` check there still reports.

  In `no-unescaped-html-response`, a `new Response` or `new NextResponse` whose `init`, or whose literal `init`'s `headers` value, is a name read inside a `with` body and declared outside it counts as HTML. That check comes before the parameter one, so an `init` parameter read inside a `with` body reports. A call with no `init` (it defaults to `text/plain`), an `init` parameter outside any `with`, and a spread (`{ ...cfg }`) or member (`cfg.init`) `init`, inside a `with` or not, stay silent.

  In `require-nosniff-with-dynamic-content-type`, a call inside a `with` body no longer proves nosniff was set when the response it is called on, or the configured helper, is a name the `with` object may supply: a `const` alias of the response, the root of a configured member response such as `ctx.res`, or a configured helper.

  In `no-user-controlled-fetch-url`, a request options name read inside `with (req.query)` and declared outside the body now reports even when it is a parameter: `with (req.query) { https.get('https://api.example.com/x', opts); }`.

  </details>

### New

- `@noctcore/eslint-plugin-dates`: Read same-file date-only constants in `dateOnlyParse`, and match `msPerDay` by value, with a new `multiplesOfDay` option. ([#457](https://github.com/noctcore/eslint-plugins/pull/457))

  <details><summary>Details</summary>

  `no-local-calendar-time` now reads a date-only string held in a `const` of the same file for `dateOnlyParse`: `const DUE = '2026-03-31'; new Date(DUE)` and `Date.parse(DUE)` are reported like the inline string and the expression-free template literal already were. A `let`, a parameter, an import, a string with a time or zone, and a template with expressions stay unreported.

  `calendar-math-via-shared` reads `msPerDay` by value. Every report it made before it still makes, on the same node. What an existing `msPerDay` user may now see as new errors, all on by default:

  - a chain of divisions that adds up to a day (`ms / 1000 / 60 / 60 / 24`);
  - a factor that is a same-file `const` with a known value (`const MINUTE_MS = 60 * 1000;` then `24 * 60 * MINUTE_MS`), however many constants deep, and a seconds constant turned into milliseconds (`const CACHE_TTL_S = 60 * 60 * 24;` then `CACHE_TTL_S * 1000`, which is a day in milliseconds);
  - BigInt literals (`86_400_000n`, `24n * 60n * 60n * 1000n`);
  - a cast, `satisfies` or `!` around a factor (`(24 as number) * 60 * 60 * 1000`).

  A same-file constant that is a day by itself is reported once where it is defined, not at each use. Where a number literal is a day by itself (`86_400_000`) the report stays on that literal, and where the number literals multiply to a day the report stays on the whole product, so an existing `eslint-disable-next-line` keeps working; the new shapes are reported on the whole product or chain. No report that existed before has been dropped. Imported factors, a `let`, a parameter, a property and seconds per day (`24 * 60 * 60`, while it stays seconds) are still left alone. A new option, `multiplesOfDay` (default `false`), also reports whole numbers of days such as `7 * 24 * 60 * 60 * 1000` and `604_800_000`.

  Both rules stay opt-in and are not in `recommended`. Add a file to `allowIn` or use the calendar module's constant to clear a new report. A project that spreads `recommended` as-is sees nothing new.

  </details>

- `@noctcore/eslint-utils`: Add `findVariable`, `getInnermostScope` and `variableOf`, drop-ins for the `ASTUtils` scope lookups that index each scope's children once instead of scanning them on every lookup. ([#453](https://github.com/noctcore/eslint-plugins/pull/453))

- `@noctcore/eslint-plugin-prisma`: `mutation-entry-must-reach-audit` gains `entryMethods`, `entryClassDecorators` and `reportOpaque`, so queue processors and jobs can be entries and unreadable entries can be reported. ([#460](https://github.com/noctcore/eslint-plugins/pull/460), [docs](https://noctcore.github.io/eslint-plugins/rules/prisma/mutation-entry-must-reach-audit/))

  <details><summary>Details</summary>

  `entryMethods` names entries with no decorator as the rule names them (`CleanupJob.run`). `entryClassDecorators` makes the listed methods of a decorated class entries, such as `{ decorator: 'Processor', methods: ['process'] }` for a queue processor whose `process()` carries no decorator of its own. `reportOpaque: true` reports an entry whose call graph the walk cannot read to the end (an interface method, a function held in a parameter, a graph deeper than `maxDepth`) with the edge that stopped it, instead of skipping it; with it on, the walk goes on past such an edge, so an entry that reaches an audit through the readable part is still audited; with it off, the walk stops at the edge exactly as before.

  All three default off, so an existing configuration reports exactly what it reported before. The rule stays out of `recommended`, so a project that spreads `recommended` as-is sees no new errors.

  </details>

- `@noctcore/eslint-plugin-prisma`: Add `cas-where-must-pin-observed-state`, which flags a single-row `updateMany` compare-and-swap that pins a state field to a set of from-states instead of the state the code read. ([#460](https://github.com/noctcore/eslint-plugins/pull/460), [docs](https://noctcore.github.io/eslint-plugins/rules/prisma/cas-where-must-pin-observed-state/))

  <details><summary>Details</summary>

  At READ COMMITTED a blocked update re-checks its where against the row another writer committed, so `state: { in: FROM_STATES }` lets a transition land on a state it was never decided against. The rule reports an `updateMany` or `updateManyAndReturn` that pins one row by a `keyFields` entry and a field listed in `fields` to `{ in: X }`, where X is not a value read in the same function, unless the where also pins a `versionFields` entry. Sweeps that pin no single row, sets built from values the function read, and unique `update` calls are left alone.

  The rule is opt-in, needs options and is inert until `fields` is set: it is not in `recommended`, so a project that spreads `recommended` as-is sees no new errors.

  </details>

- `@noctcore/eslint-plugin-prisma`: Add `create-after-find-needs-unique-mapping`, which flags a create after a find on the same model in one function with no catch that maps the unique violation. ([#460](https://github.com/noctcore/eslint-plugins/pull/460), [docs](https://noctcore.github.io/eslint-plugins/rules/prisma/create-after-find-needs-unique-mapping/))

  <details><summary>Details</summary>

  Two callers can both find nothing and both create, and the loser fails with Prisma's P2002. The rule reports a `create`, `createMany` or `createManyAndReturn` that follows a `findUnique` or `findFirst` on the same model in the same function (looking through a `$transaction` callback to the method that opens it), when its data writes a field the find looked up (or either side is not a literal, or the data holds a nested relation write such as `connect`) and the two are not in exclusive branches, unless it sits in a `try` whose `catch` checks `'P2002'` or a name in `uniqueViolationHelpers`, or before a `.catch(...)` that does. It leaves alone `OrThrow` finds, a parent read by id before a child create, an `upsert`, `createMany` with `skipDuplicates: true`, find and create on different models or in different functions, and models listed in `ignoreModels`.

  The rule is opt-in: it is not in `recommended`, so a project that spreads `recommended` as-is sees no new errors.

  </details>

- `@noctcore/eslint-plugin-prisma`: Add `read-before-lock-in-transaction`, which flags a row read in an interactive transaction whose fields reach a write or guard before the lock. ([#460](https://github.com/noctcore/eslint-plugins/pull/460), [docs](https://noctcore.github.io/eslint-plugins/rules/prisma/read-before-lock-in-transaction/))

  <details><summary>Details</summary>

  Inside a `$transaction` callback (or a wrapper named in `transactionFunctions`), the rule reports a `findUnique` or `findFirst` (or a `readFunctions` helper) bound to a local when no lock comes before it (a `lockFunctions` call, or raw SQL with `FOR UPDATE`, `FOR SHARE` or `pg_advisory_xact_lock`), a non-key field of the row reaches a later write or guard (an `assert...` call or an `if` that throws), and no later write pins a version or the observed value in its where. It leaves alone existence checks, key-only reads, reads re-done under the lock, reads in nested callbacks and helpers the options do not name.

  The rule is opt-in and needs options: it is not in `recommended`, so a project that spreads `recommended` as-is sees no new errors.

  </details>

### Fixes

- `@noctcore/eslint-plugin-security`: Scan a file's unresolved `eval` references once per file instead of once per check, so files with many handlers stay near-linear. Reports are unchanged. ([#455](https://github.com/noctcore/eslint-plugins/pull/455))

- `@noctcore/eslint-plugin-async-safety`, `@noctcore/eslint-plugin-code-quality`, `@noctcore/eslint-plugin-contracts`, `@noctcore/eslint-plugin-electron`, `@noctcore/eslint-plugin-llm`, `@noctcore/eslint-plugin-nestjs`, `@noctcore/eslint-plugin-prisma`, `@noctcore/eslint-plugin-query`, `@noctcore/eslint-plugin-react`, `@noctcore/eslint-plugin-rsc`: Resolve names through the indexed `findVariable` from `@noctcore/eslint-utils`, so files with many top-level declarations lint faster. ([#456](https://github.com/noctcore/eslint-plugins/pull/456))

  <details><summary>Details</summary>

  Every `ASTUtils.findVariable` call now uses the shared lookup, which returns the same variable for every input. No rule reports anything new or anything less.

  </details>

- `@noctcore/eslint-plugin-security`, `@noctcore/eslint-utils`: Resolve names through the indexed `findVariable` in the path containment proofs and the security rules, so files with many top-level handlers stay near-linear. ([#454](https://github.com/noctcore/eslint-plugins/pull/454))

  <details><summary>Details</summary>

  Every `ASTUtils.findVariable` call in `@noctcore/eslint-utils` and `@noctcore/eslint-plugin-security` now goes through the shared lookup, which returns the same variable for every input. `require-path-containment` also reads what a binding was filled from once per binding instead of once per read. No rule reports anything new or anything less.

  </details>

- `@noctcore/eslint-plugin-security`, `@noctcore/eslint-utils`: Cache per-variable reference scans and root `through` write names so `require-path-containment` scales near-linearly when many handlers share a module-level binding. ([#447](https://github.com/noctcore/eslint-plugins/pull/447))

  <details><summary>Details</summary>

  The path containment proofs in `@noctcore/eslint-utils` now cache a binding's member writes and escapes per binding, with no change to results.

  </details>

- `@noctcore/eslint-plugin-security`: `no-user-controlled-redirect` shares one reaching-writes walk across the multi-write builder bindings of a function. ([#446](https://github.com/noctcore/eslint-plugins/pull/446))

  <details><summary>Details</summary>

  Many bindings that span a large function no longer cost one walk each. When a long-lived local stretches the shared walk past its step budget, a builder binding is walked again over its own statements and keeps its precision.

  </details>

- `@noctcore/eslint-plugin-security`: Follow redirect builder bindings written in branches or loops in `no-user-controlled-redirect`. ([#437](https://github.com/noctcore/eslint-plugins/pull/437))

  <details><summary>Details</summary>

  `no-user-controlled-redirect` now follows the paths of the function to find every write of a redirect builder binding that can still hold at a `.toPath(...)` call: through branches, loops, `switch` cases, labels, `break` and `continue`, and either side of a `? :`, `&&`, `||` or `??`, rather than taking only the last `=` in source order. An overwrite counts only when it runs on every path before the read. Projects using `recommended` may see new errors when a redirect builder is assigned in a branch, a loop or a ternary. For a binding written more than once, a `toPath` call that only runs after a `return` or `throw` (dead code) is no longer reported, since no write can reach it.

  </details>

- `@noctcore/eslint-plugin-security`: `no-user-controlled-redirect` now follows a redirect builder binding declared more than once with `var` in the same function. ([#445](https://github.com/noctcore/eslint-plugins/pull/445))

  <details><summary>Details</summary>

  This also covers a `var` that redeclares a parameter or a function declaration (`function h(r) { var r = response.redirect(); r.toPath(url) }`): the parameter or function holds a value that is not the builder from the start of the function, and a parameter default counts as a value it can hold.

  </details>

### Docs

- Replace the remaining wall-clock perf checks in the security and lint-meta-rules tests with the shared scaling helper. ([#451](https://github.com/noctcore/eslint-plugins/pull/451))

- Keep the linear scaling checks readable on a coarse CPU clock and keep the findVariable scaling inputs inside the CPU cache. Test-only. ([#462](https://github.com/noctcore/eslint-plugins/pull/462))

## 2026-12-04

Published `@noctcore/eslint-plugin-architecture` 1.1.3, `@noctcore/eslint-plugin-code-quality` 1.1.0, `@noctcore/eslint-plugin-observability` 1.2.0, `@noctcore/eslint-plugin-prisma` 1.1.0, `@noctcore/eslint-plugin-query` 0.4.0, `@noctcore/eslint-plugin-react` 1.3.0, `@noctcore/eslint-plugin-security` 1.3.0 and `@noctcore/lint-meta-rules` 1.4.0.

### Behaviour changes and actions needed

- `@noctcore/lint-meta-rules`: Add five lint-meta rules (RLS policy coverage, tenant composite foreign keys, compose hardening, env secrets refused in production, recipient query filters) and a new `/env` entry. ([#422](https://github.com/noctcore/eslint-plugins/pull/422), [docs](https://noctcore.github.io/eslint-plugins/rules/lint-meta-rules/rls-policy-coverage/))

  **Behaviour change:** none for existing setups. `createAllRules()` is unchanged, because `compose-service-hardening` sits in `OPT_IN_RULE_IDS`; the four sub-entry rules (`rls-policy-coverage`, `tenant-relation-composite-fk` and `recipient-query-excludes-removed` on `/prisma`, `env-example-secrets-refused-in-prod` on the new `/env`) run only when you register them, and the env and recipient rules stay inert until configured. `tenant-model-registry-parity` gains `tenantFields` glob patterns and an `ownerModels` option; its defaults are unchanged.

  **Action needed:** if you register `rls-policy-coverage` and an applied migration holds a `DO` block that touches row-level security (an idempotent `DROP POLICY IF EXISTS ...; CREATE POLICY ...`), list it in `acknowledgedMigrations` with the reason and the SHA-256 of its content (`migrationContentHash`); its findings are then silenced, and its statements that add coverage count only when they are sure to run (top level of the outermost block; one under any `IF`, a `pg_policies` guard included, adds nothing, so write idempotent coverage as a top-level `DROP POLICY IF EXISTS <name> ON <table>; CREATE POLICY <name> ...`). Unacknowledged, statements in a `DO` body that add coverage are assumed not to run and ones that remove or widen it are assumed to run. A rename inside a `DO` body cannot be acknowledged.

- `@noctcore/eslint-plugin-observability`: `no-sensitive-fields-in-logs` now reads acronym names (`CSRFToken`, `JWTSecret`); new `matchPlurals` option, and `nameSegments` and `makeNameMatcher` are exported. ([#419](https://github.com/noctcore/eslint-plugins/pull/419), [docs](https://noctcore.github.io/eslint-plugins/rules/observability/no-sensitive-fields-in-logs/))

  **Behaviour change:** `no-sensitive-fields-in-logs` (in `recommended` at `error`) can now report names it missed before. The name splitter breaks an upper-case acronym run before its last capital, so `CSRFToken` reads as `csrf`, `token` and `JWTSecret` as `jwt`, `secret`, and the default single-word denyNames `token` and `secret` now match them. `userID` is `user`, `id`, `HTMLParser` is `html`, `parser`; `base64Key`, `apiKey`, `API_KEY` and `tokenize` split as before, a lone trailing `s` stays with its acronym (`SSNs`), a single-letter prefix does not split (`XToken`), and a compact pattern such as `csrftoken` keeps matching `CSRFToken`. The flag, count and timestamp exemptions (`hasPassword`, `tokenCount`) still read the name without acronym splitting, so an acronym never makes a name exempt and nothing reported before stops being reported (`DIDAccessToken` is still reported). The same splitter feeds `audit-pii-declared`, so a single-word `piiFields` entry matches acronym names there too.

  **Action needed:** a project that spreads `recommended` may see new errors on such names. Rename the field, pass it through a redactor, or list the exact name in `allowNames` (for example `csrfToken`).

  <details><summary>Details</summary>

  New option `matchPlurals` (default `false`, so nothing changes until you set it) makes a plural segment match its singular single-word denyName: `passwords`, `authTokens`, `addresses`, `policies`. It strips `ies` to `y`, `es` only after s, x, z, ch or sh, and otherwise just `s`; it never touches a segment ending in `ss` and does not match `secretary` or `secretes`. Irregular plurals are not handled.

  `nameSegments` and `makeNameMatcher(patterns, { matchPlurals })` are now named exports of the package, documented in the README as a stable API, so runtime log redaction can use the same matching as the lint rule.

  </details>

- `@noctcore/eslint-plugin-query`: Add `query-client-explicit-retry`, an opt-in rule that asks `new QueryClient()` to set `defaultOptions.queries.retry`. ([#424](https://github.com/noctcore/eslint-plugins/pull/424), [docs](https://noctcore.github.io/eslint-plugins/rules/query/query-client-explicit-retry/))

  **Behaviour change:** none for a project that spreads `recommended` as it is, because the rule is left out of the preset.

  **Action needed:** enable `noctcore-query/query-client-explicit-retry` in your config, then set `retry` on each client.

  <details><summary>Details</summary>

  It flags a `QueryClient` imported from a TanStack Query package and created with no config, or with an object literal that has no `defaultOptions.queries.retry` key, because the default of 3 retries with backoff hides outages and multiplies load. A `retry` of any value passes, an unreadable config (an identifier, a call, a spread) is not claimed, and `mutations.retry` is never asked for since it already defaults to 0.

  </details>

- `@noctcore/eslint-plugin-react`: Add `empty-state-requires-error-gate` and `zustand-require-selector`, two opt-in rules for state handling. ([#424](https://github.com/noctcore/eslint-plugins/pull/424), [docs](https://noctcore.github.io/eslint-plugins/rules/react/empty-state-requires-error-gate/))

  **Behaviour change:** none for a project that spreads `recommended` or `strict` as they are, because both rules are left out of the presets.

  **Action needed:** enable either rule by name in your config.

  <details><summary>Details</summary>

  `empty-state-requires-error-gate` flags an `isEmpty` (or an `'empty'` status branch) derived from `isLoading` or `isPending` unless it is gated where it works: a negated error flag or `data !== undefined` in the `&&` chain, or an error test before the `'empty'` branch of a status ternary; an error flag inside an `||` does not count, and the `errorFlags` option adds names to the built-in error flags. `zustand-require-selector` flags a zustand store hook called with no selector, whether it resolves to a `create` in the same file or matches `storeHookPattern` (default `^use[A-Z]\w*Store$`); the vanilla `useStore(store)` and `useStoreWithEqualityFn(api)` are flagged too. It leaves alone `getState()` and `subscribe()`, a hook the file binds to something else (such as Redux Toolkit's `useStore.withTypes()` in the file that defines it), a hook imported from a package other than zustand (list such specifiers in `storeModules` to check them), and the hooks in `allowHooks`; `./`, `../`, `@/`, `~/` and `#` imports still match by name. Its docs are at /rules/react/zustand-require-selector/.

  </details>

- `@noctcore/eslint-plugin-security`: A name read inside a `with` body that is declared outside it no longer counts as the value it was given: the `with` object may hold another value under that name. ([#428](https://github.com/noctcore/eslint-plugins/pull/428))

  **Behaviour change:** in a classic script, the URL, shell, HTML, path, nosniff, cookie and timing rules report again where a proof relied on such a read.

  <details><summary>Details</summary>

  The read is refused for a `const`, a `let` written once, a property or element of a `const` object or array, a `const` allowlist, `Set`, regex or host checked before the sink, an identity helper, a `const` holding a `Request` or an options object, a global (`Number`, `URL`, `encodeURIComponent`), an imported encoder or sanitizer, a configured trusted source, trusted origin, sanitizer or trusted config name, the base of a containment check, the name of a nosniff header, and a key that `no-timing-unsafe-compare` proves server-fixed. A `var` declared in the body is refused too, since it belongs to the enclosing function. A binding declared inside the body is read as written, and so is a read in the `with` object expression itself (`with (fetch(endpoint))`). Finding a sink (`require('child_process')`, a `Content-Type` header name), a decoder or a secret still follows the read.

  </details>

### New

- `@noctcore/eslint-plugin-code-quality`: Three new opt-in rules and two opt-in options. `recommended` is unchanged: a project that spreads it as-is sees no new errors. ([#423](https://github.com/noctcore/eslint-plugins/pull/423))

  <details><summary>Details</summary>

  `no-dynamic-import-of-static-specifier` reports `import('x')` in a file that also imports or re-exports `x` statically (`import ... from 'x'`, `import 'x'`, `export ... from 'x'`, `export * from 'x'`), because the static import already puts the module in the chunk and the dynamic one splits nothing. Type-only statics are erased and do not count; computed specifiers are ignored; it cannot see a module another file imports statically.

  `no-double-assertion` reports `x as unknown as T`, `as any as T`, `as never as T` and `<T><unknown>x` once, on the outer assertion, also through a `!` or `satisfies` between the hops. Files matching `allowIn` are skipped; the default covers test code (test and spec files, `__tests__`, `__mocks__`, `test`, `tests` and `testing` folders, stories, setup files), and setting `allowIn` replaces it. An object literal holding a `jest.fn()` / `vi.fn()` mock (the `mockFactories` option) is left to `typed-mock-over-double-cast`, which uses the same detector, so the two rules never report the same node in any file, as long as both use the same `mockFactories`.

  `no-todo-comment` takes a `mode`. `ban` (the default) reports TODO, FIXME, HACK and XXX comment markers in capitals, and the `@todo` tag; lowercase prose such as "a todo item" is left alone unless `ignoreCase` is set. `owner-and-expiry` requires `MARKER(@owner, YYYY-MM-DD)` on every marker and reports it once the date has passed. The `now` option sets the date compared against, so a test never reads the real clock; it must be a real date, and only `owner-and-expiry` reads the clock. A project that bans markers and keeps `skipped-tests-need-tracking` marks a skipped test with an issue URL; the docs of both rules describe the pairing.

  `no-pr-reference-comments` gains `issueWords` (`issue 282`, `issues 272 and 214`; a number after an `owner/repo` token passes) and `commitHashes` (a 7 to 12 character hex token with a digit and a letter, within 30 characters after `commit` or `fixed`, or in backticks after a bare `fix`; CSS colours, UUID fragments and `fix:` prefixes are left alone). Both default to `false`, so the rule in `recommended` reports exactly what it did before until you turn them on.

  </details>

- `@noctcore/eslint-plugin-prisma`: Add four opt-in query-shape rules: `no-query-in-iteration`, `findmany-requires-bound`, `no-external-io-in-transaction` and `prisma-contains-requires-escaped-input`. ([#420](https://github.com/noctcore/eslint-plugins/pull/420), [docs](https://noctcore.github.io/eslint-plugins/rules/prisma/no-query-in-iteration/))

  <details><summary>Details</summary>

  None of the four is in `recommended`, so a project that spreads `recommended` as-is sees no new errors. Each one reports only once you enable it.

  `no-query-in-iteration` reports a Prisma read (`findMany`, `findFirst`, `findUnique`, `count`, `aggregate`, `groupBy` and the `OrThrow` forms) whose innermost loop is a per-element one: an array iterator callback such as `map` or `forEach` (including `Promise.all(xs.map(async ...))`), a `for...of`, a `for...in`, or an index loop (`i < xs.length`). A `$transaction` opened per element with the read in its callback counts too. Keyset sweeps in `while` and `for (;;)` loops, writes, and repository methods that hide a query stay silent.

  `findmany-requires-bound` reports a `findMany` with neither `take` nor a scalar equality on a parent id in its `where` (by default `id` or a field ending in `Id`, tuned with `boundFieldPatterns` and `nonBoundingFields`). `in` lists, `OR`, `NOT` and relation filters are not bounds. Deliberate whole-table reads are exempted with `allowIn` or `allowInFunctions`; opaque arguments are not reported.

  `no-external-io-in-transaction` reports a call to a configured external service inside a `$transaction` callback, where it holds the connection and row locks until the remote end answers and is not undone by a rollback. `receivers` names the calls (`fetch`, `mailService`, `*Queue.add`) and defaults to `['fetch']` (also caught as `globalThis.fetch` or `window.fetch`); an empty list reports nothing.

  `prisma-contains-requires-escaped-input` reports a `contains`, `startsWith` or `endsWith` value in a Prisma filter that is neither a literal nor a call to one of your `escapers`, since Prisma compiles them to a LIKE and `%` or `_` in user input matches every row. It reads the `where` of delegate calls and objects typed as a Prisma where input (`Prisma.*WhereInput`, or one imported from `whereTypeModules`), following pushes, property assignments and inline `map` callbacks, so a `contains` key on an unrelated object stays silent. It needs `escapers` to be useful.

  The receiver options of the other rules (`receiverPattern`, `clientProperties`, `txRootNames`) apply to the three rules that match delegate calls, and a client picked at the call site, `(tx ?? this.client).invoice`, counts when either side looks like a client.

  </details>

- `@noctcore/eslint-plugin-security`: Add a `bothSecret` option to `no-timing-unsafe-compare` and three opt-in rules for raw config keys, insecure random and missing nosniff. ([#421](https://github.com/noctcore/eslint-plugins/pull/421), [docs](https://noctcore.github.io/eslint-plugins/rules/security/no-timing-unsafe-compare/))

  <details><summary>Details</summary>

  A project that spreads `recommended` as-is sees no new errors. The new rules are `crypto-key-from-config-must-be-decoded`, `no-insecure-random-in-security-context` and `require-nosniff-with-dynamic-content-type`; the option defaults to `false` and the three rules are left out of the preset.

  `no-timing-unsafe-compare` with `bothSecret: true` also reports a secret compared with another secret: a blind index computed now against the one stored on a row, or a hash of a cookie against the stored hash, once both are named in `secretSources`. The double-HMAC pattern stays silent: both sides digested by `createHmac` in the same function under the same key, proven server-fixed (built only from literals, globals and `const` bindings; a key that uses a parameter (also behind a method call), an import read as a value, a `let`, a `const` whose contents this file changes or lets escape, a global this file writes, a local helper, a key minted inline or a request read is reported; the doc lists every check and the blind spots).

  `crypto-key-from-config-must-be-decoded` reports a `createHmac`, `createCipheriv` or `createDecipheriv` key that is the raw string from a config getter (`configService.get`, `configService.getOrThrow`, `this.config.get`, `this.config.getOrThrow` by default, set with `configGetters`) or `process.env`, directly, through one `const`, destructured (`const { KEY } = process.env`), or through `Buffer.from(x)` or `new TextEncoder().encode(x)`, which keep the text's bytes. Keys decoded with `Buffer.from(x, 'base64' | 'base64url' | 'hex')`, derived with `hkdfSync`, `scryptSync` or `pbkdf2Sync`, or passed through any other call such as a project key parser are left alone.

  `no-insecure-random-in-security-context` reports `Math.random()` whose binding, enclosing function or file is named with a security word (`token`, `secret`, `key`, `nonce`, `password`, `salt`, `otp` by default, set with `names`). Names are matched word by word, so `monkey` and `keyboard` do not match `key`; skip files with `allowIn`.

  `require-nosniff-with-dynamic-content-type` reports a response whose `Content-Type` is set from a runtime value (`setHeader`, `set`, `header`, `writeHead`, `type`, `contentType`) when the same function never sets `X-Content-Type-Options: nosniff` and calls none of the configured `helpers`. Only nosniff set on that same response (or a `const` alias of it) counts. Literal types and constants built from literals are left alone; nosniff set app-wide by middleware is not visible to it, so such a project should leave it off.

  </details>

### Fixes

- `@noctcore/eslint-plugin-architecture`: `no-restricted-imports-layered` now resolves relative specifiers against the importing file. ([#426](https://github.com/noctcore/eslint-plugins/pull/426))

  <details><summary>Details</summary>

  `./../../x` and `../a/../../x` match a `../..` ban like `../../x` does, and a repo-path glob such as `packages/b/**` catches `../../b/src/index.ts` from `packages/a`. A bare package name such as `crypto` never matches a relative import like `./crypto`, and a path glob does not report an import that lands in the same folder the glob matched for the importing file (the shortest path the glob matches, so with `X/**` each child of `X` is its own folder).

  </details>

## 2026-12-02

Published `@noctcore/eslint-plugin-architecture` 1.1.2, `@noctcore/eslint-plugin-async-safety` 1.0.2, `@noctcore/eslint-plugin-code-quality` 1.0.2, `@noctcore/eslint-plugin-contracts` 1.2.2, `@noctcore/eslint-plugin-dates` 0.1.2, `@noctcore/eslint-plugin-electron` 0.2.1, `@noctcore/eslint-plugin-llm` 0.1.5, `@noctcore/eslint-plugin-monorepo` 1.0.2, `@noctcore/eslint-plugin-nestjs` 0.4.1, `@noctcore/eslint-plugin-observability` 1.1.1, `@noctcore/eslint-plugin-prisma` 1.0.2, `@noctcore/eslint-plugin-query` 0.3.2, `@noctcore/eslint-plugin-react` 1.2.1, `@noctcore/eslint-plugin-rsc` 0.1.5, `@noctcore/eslint-plugin-security` 1.2.1, `@noctcore/eslint-plugin-three` 0.1.1, `@noctcore/eslint-utils` 0.3.1 and `@noctcore/lint-meta-rules` 1.3.1.

### Fixes

- `@noctcore/eslint-plugin-architecture`, `@noctcore/eslint-plugin-async-safety`, `@noctcore/eslint-plugin-code-quality`, `@noctcore/eslint-plugin-contracts`, `@noctcore/eslint-plugin-dates`, `@noctcore/eslint-plugin-electron`, `@noctcore/eslint-plugin-llm`, `@noctcore/eslint-plugin-monorepo`, `@noctcore/eslint-plugin-nestjs`, `@noctcore/eslint-plugin-observability`, `@noctcore/eslint-plugin-prisma`, `@noctcore/eslint-plugin-query`, `@noctcore/eslint-plugin-react`, `@noctcore/eslint-plugin-rsc`, `@noctcore/eslint-plugin-security`, `@noctcore/eslint-plugin-three`, `@noctcore/eslint-utils`, `@noctcore/lint-meta-rules`: Require @typescript-eslint/utils 8.74 or newer. Rule behavior is unchanged; the plugins now follow the narrower object literal member types that release ships. ([#375](https://github.com/noctcore/eslint-plugins/pull/375))

- `@noctcore/eslint-plugin-electron`, `@noctcore/eslint-plugin-security`, `@noctcore/eslint-utils`: A containment base is judged through every write that can still run when the test does. ([#405](https://github.com/noctcore/eslint-plugins/pull/405))

  <details><summary>Details</summary>

  A containment base is judged through every write that can still run when the test does. An earlier write, a write in a branch or a closure, or another name that holds that binding no longer lets the test pass, including when `path.relative` is stored and the base was set to `/` or to another directory. What the write stores does not matter. A destructured alias is that same name (`const [b] = [a]`, `const { b } = { b: a }`). A destructuring whose initializer is missing, or whose pattern cannot be read, is not a settled base. A `let` or `var` in a function or module that calls `eval` directly, or that has a `with`, is not settled either, even with no assignment in the file. A `const` is not affected by that. A parameter is treated as a fixed base; a caller that passes a setting-derived directory is not followed. A member write (`o.c = '/'`) and a destructured literal (`const [b] = ['/']`) are not followed. A `for...of` or `for...in` variable is the collection it walks, and a `for...of` of an array literal in the loop head is a base only when every element is (a broad literal inside a named array is not looked for).

  In the electron rule, a base built from the setting is not a fixed directory for an ordinary containment check. That includes `path.dirname(setting)`, `setting.slice(...)`, a `const` that holds either, a destructured copy (`const [b] = [path.dirname(setting)]`, `const { b } = { b: path.dirname(setting) }`), `await path.dirname(setting)`, a tagged template (`` String.raw`${setting}` ``), `new URL(setting).pathname`, and a local helper that returns one (`const baseOf = () => path.dirname(setting)`). A shape the walk does not handle still counts when a name inside it is reached by the setting or cannot be resolved.

  Reports removed: none.

  </details>

- `@noctcore/eslint-plugin-security`: An awaited value is no longer read as the value itself when the file can add `then` to a prototype (`Object.prototype.then = f`, `Object.defineProperty`, and the other prototype names, or a member read by a name the file does not spell). ([#401](https://github.com/noctcore/eslint-plugins/pull/401))

  <details><summary>Details</summary>

  An awaited value is no longer read as the value itself when the file can add `then` to a prototype (`Object.prototype.then = f`, `Object.defineProperty`, and the other prototype names, or a member read by a name the file does not spell). `res.redirect(await '/home')` and `exec(await 'ls')` stay reported there. The same await in a file that cannot add `then` is still the literal. Rules that share the fixed-origin and proven-literal checks report more in those files. Nothing that was reported goes quiet.

  </details>

- `@noctcore/eslint-plugin-security`: `auth-cookie-flags` reads an inline awaited options literal (`res.cookie(name, value, await { ... })`) through the same plain-data and prototype checks as a spread of an awaited object. ([#401](https://github.com/noctcore/eslint-plugins/pull/401))

  <details><summary>Details</summary>

  `auth-cookie-flags` reads an inline awaited options literal (`res.cookie(name, value, await { ... })`) through the same plain-data and prototype checks as a spread of an awaited object. A `then` that is not a primitive, or a file that can add `then` to a prototype, leaves the flags unread and the write is reported. `await Promise.resolve({ httpOnly: true, secure: false, sameSite: 'lax' })` in a file that cannot add `then` is now that object, so a weak `secure` is reported on its own instead of every flag missing.

  </details>

- `@noctcore/eslint-plugin-security`: `no-user-controlled-redirect` reads a target-first redirect when the status is a binding that holds only numbers, or one of the string statuses `300`, `301`, `302`, `303`, `307` and `308`. ([#401](https://github.com/noctcore/eslint-plugins/pull/401))

  <details><summary>Details</summary>

  `no-user-controlled-redirect` reads a target-first redirect when the status is a binding that holds only numbers, or one of the string statuses `300`, `301`, `302`, `303`, `307` and `308`. A binding counts only from the writes this file shows: an `eval` that can reach it, a read inside a `with`, or a `var`, `let` or function at the top level of a classic script leaves the argument reported. `new Function` does not reach a local, and a top-level `const` in a classic script still counts. When the last argument is not a status, every argument that is not a status is read, so `res.redirect(req.query.next, 'next')` reports the target. `ctx.response.redirect().toPath(url)`, a binding that holds the builder, and `response.redirect(path).toPath(url)` are sinks. A `toPath` whose receiver is not that builder is left alone. A binding with a nested or compound write is not followed. A builder binding written in a branch or a loop is followed only by the last `=` in source order, so those shapes stay quiet.

  </details>

## 2026-12-01

Published `@noctcore/eslint-plugin-architecture` 1.1.1, `@noctcore/eslint-plugin-async-safety` 1.0.1, `@noctcore/eslint-plugin-code-quality` 1.0.1, `@noctcore/eslint-plugin-contracts` 1.2.1, `@noctcore/eslint-plugin-dates` 0.1.1, `@noctcore/eslint-plugin-electron` 0.2.0, `@noctcore/eslint-plugin-llm` 0.1.4, `@noctcore/eslint-plugin-monorepo` 1.0.1, `@noctcore/eslint-plugin-nestjs` 0.4.0, `@noctcore/eslint-plugin-observability` 1.1.0, `@noctcore/eslint-plugin-prisma` 1.0.1, `@noctcore/eslint-plugin-query` 0.3.1, `@noctcore/eslint-plugin-react` 1.2.0, `@noctcore/eslint-plugin-rsc` 0.1.4, `@noctcore/eslint-plugin-security` 1.2.0, `@noctcore/eslint-plugin-three` 0.1.0, `@noctcore/eslint-utils` 0.3.0 and `@noctcore/lint-meta-rules` 1.3.0.

### New

- `@noctcore/eslint-plugin-electron`: New rule `no-renderer-setting-to-fs`, shipped off and left out of `recommended`. ([#296](https://github.com/noctcore/eslint-plugins/pull/296))

  <details><summary>Details</summary>

  It reports, inside one function, a value read from a settings store the renderer can write (the calls you list in `sources`: a store call such as `{ object: 'store', method: 'get' }`, a `{ function: 'loadSettings' }` loader, or a `{ function: 'getSetting', returns: 'value' }` getter, optionally narrowed with `keys`) that reaches the path argument of an `fs` function or `shell.openPath` / `shell.showItemInFolder` / `shell.trashItem` without a containment check. A `startsWith` or `path.relative` test on the joined or resolved path, a call to one of your `sanitizers` (add `includes` for allowlist checks) and any helper call in between end the chain. Every tainted operand of a join, template or `+` is checked on its own. `path.basename` ends the chain for file sinks only: for `rm`, `rmdir`, `readdir`, `opendir`, `cp`, `rename`, `chmod`, `symlink`, `shell.trashItem` and `shell.openPath` it is not containment, since `path.basename('..')` is `'..'` and an empty or `.` name is the base itself. Without `sources` it reports nothing.

  A project that spreads `recommended` as-is sees no new errors.

  </details>

- `@noctcore/eslint-plugin-observability`: Add two opt-in rules for stable event identifiers in logs. ([#292](https://github.com/noctcore/eslint-plugins/pull/292))

  <details><summary>Details</summary>

  `require-event-field` reports a logger call whose object-literal payload has no event field (option `eventField`, default `event`), or that has no payload at all. The payload may come first (pino) or later. A string-literal key and shorthand count. A payload with a spread or a computed key, and an argument the rule cannot inspect (an identifier, a call, a member access), are accepted, because they may supply the field.

  `typed-event-names` checks the event field against the names a project declares in one module: an exported `const` tuple of strings, or an object whose string values are the names (nested objects included; `as const`, `satisfies` and `Object.freeze` are fine). Options `eventNamesModule` (resolved against the working directory, then against the linted file; the extension may be left off) and `eventNamesExport` (default `LOG_EVENTS`). It reports an unknown string literal (with a "did you mean" hint), a missing `LOG_EVENTS.x` entry, and a value it cannot check (a variable, a call, an interpolated template). The module is parsed with the TypeScript parser and re-read when its modification time moves. When the module is unset, missing, or does not export a readable list, the rule reports a configuration error once per linted file instead of going quiet.

  Both rules take the shared `loggers` and `methods` options. Neither is in `recommended`, so a project spreading `recommended` sees no new errors. Enable them with `'noctcore-observability/require-event-field': 'error'` and `'noctcore-observability/typed-event-names': ['error', { eventNamesModule: 'src/log-events.ts' }]`.

  </details>

- `@noctcore/lint-meta-rules`: `node-version-parity` gets three opt-in options for the setups it passes by default, so a repo that has adopted the convention can close each gap. All default to today's behavior. ([#357](https://github.com/noctcore/eslint-plugins/pull/357))

  <details><summary>Details</summary>

  - `requireVersionFile` (default `false`): report a missing version file instead of staying dormant. With no file there is no major, so nothing else is checked.
  - `reportUnresolvableFrom` (default `false`): also report a variable `FROM` that does not mention node (`FROM $BASE`, `FROM ${BASE}`).
  - `allowExpressionNodeVersion` (default `true`): set it to `false` to report a setup-node `node-version` written as an expression (`${{ vars.NODE_VERSION }}`, a matrix included), with a pointer to `node-version-file`.

  </details>

- `@noctcore/lint-meta-rules`: `github-actions-expression-syntax` now checks the shape inside a closed `${{ }}`, and two `if:` mistakes. Workflows that passed before can now report. ([#357](https://github.com/noctcore/eslint-plugins/pull/357))

  <details><summary>Details</summary>

  - Inside an expression: an empty `${{ }}`, unbalanced brackets (an unclosed call, an extra `)`), an operator with no left or right operand, two operands with no operator between them, an empty call argument, and `=`, `&` or `|` where `==`, `&&` or `||` was meant. A string that is never closed now gets its own message instead of "no closing `}}`". Names are not checked (an unknown function or context passes), and a `-` inside a name (`needs.build-job`) is part of the name.
  - A job or step `if:` with any text outside its `${{ }}`, which GitHub reads as a string and so is always true, and an unquoted `if:` that starts with `!`, which YAML reads as a tag. The value is checked untrimmed, as GitHub reads it, so spaces inside quotes and the trailing newline of a `|`, `>`, `|+` or `>+` block are reported too (write `|-` or `>-`; spaces after the `}}` count as padding in any style). A core tag such as `!!str` is not reported, and an `if` key elsewhere (an action input under `with:`) is not a condition.
  - Workflows are now read with a YAML parser (the `yaml` package, a new dependency with no dependencies of its own) instead of line by line. Each scalar, key or value, plain, quoted or block, is checked as GitHub gets it, at its exact source line: comments never reach the checks, a `''` in a single-quoted value is one quote, double-quoted escapes are decoded, and a `#` inside a quoted value or a `|` / `>` block scalar is text. In a plain value ` #` starts a comment, so `if: ${{ github.ref == 'a #b' }}` is reported as unclosed, with a hint to quote the value. A CRLF workflow is read like an LF one.
  - A workflow GitHub fails to load is now reported: a duplicate key (compared without case; keys holding `${{` are skipped, as GitHub does), an alias to an undefined anchor, more than one document, a `---` or `...` line inside a quoted value or flow collection, an unclosed quote or bracket, a tab as indentation. It was passed silently before. Shapes GitHub's reader accepts are not reported: the parse is not strict, and a flow collection or quoted value continued below its parent's indent is read as GitHub reads it.

  </details>

- `@noctcore/eslint-plugin-react`: Add the opt-in `no-hardcoded-design-values` rule for design system and UI library packages that theme through tokens. ([#295](https://github.com/noctcore/eslint-plugins/pull/295))

  <details><summary>Details</summary>

  Add the opt-in `no-hardcoded-design-values` rule for design system and UI library packages that theme through tokens. It reports hardcoded colours, spacing, font sizes, font families, radii, shadows and motion in three places: class strings (`className` / `class` and every string passed to `cn`, `clsx`, `classnames`, `cx`, `cva`, `tv`, `twMerge`, `twJoin`), inline `style` objects, and CSS-in-JS tagged templates (`styled.*`, `styled(...)`, `css`, `keyframes`). In class strings it reports Tailwind palette utilities (`bg-blue-500`, `text-white`) and arbitrary values that hardcode a design value (`rounded-[6px]`, `text-[#fff]`, `p-[13px]`, `duration-[200ms]`, `font-['Inter']`). In styles and templates it reports a literal raw colour, non-zero length, shadow, font name, duration or `cubic-bezier()` curve on a property of those categories.

  Theme-scale utilities (`bg-primary`, `p-4`, `rounded-md`), arbitrary values for geometry (`w-[200px]`), `0`, percentages, `inherit`, `currentColor`, `transparent`, values the rule cannot read, SVG attributes, DOM query strings, and tests and stories (default `allowIn`) are left alone. Any CSS variable is a token unless `allowedVarPrefixes` is set; then other variables are reported, except `allowedVars` (by default the runtime geometry variables Base UI sets). Other options: `categories`, `allowedValues`, `fontNames`, `classAttributes`, `classFunctions`, `styleAttributes`, `checkStyleObjects`, `cssTags`.

  The rule is not in `recommended` or `strict`, so a project spreading either preset sees no new errors. Enable it for the component package with `'noctcore-react/no-hardcoded-design-values': 'error'`.

  Arithmetic on a token (`calc(var(--radius) - 2px)`, `min(var(--radius-md), 10px)`), `url(...)` references such as `url(#fade)`, and `//` comments in CSS templates are not reported.

  </details>

- `@noctcore/eslint-utils`: `NoctcoreRuleDocs` accepts three optional fields, `cwe` (CWE ids as `CWE-<n>`), `owasp` (OWASP Top 10 ids as `A<nn>:<year>`) and `securitySeverity` (a CVSS-like score from 0 to 10), so a rule built with `makeCreateRule` can declare the weakness it reports. ([#284](https://github.com/noctcore/eslint-plugins/pull/284))

  <details><summary>Details</summary>

  `NoctcoreRuleDocs` accepts three optional fields, `cwe` (CWE ids as `CWE-<n>`), `owasp` (OWASP Top 10 ids as `A<nn>:<year>`) and `securitySeverity` (a CVSS-like score from 0 to 10), so a rule built with `makeCreateRule` can declare the weakness it reports. Nothing reads them at lint time.

  </details>

- `@noctcore/eslint-plugin-security`: Every rule now names the weakness it reports: `meta.docs.cwe` (for example `['CWE-78']` on `no-shell-interpolation`), `meta.docs.owasp` (OWASP Top 10 2021, for example `['A03:2021']`) and `meta.docs.securitySeverity` (a CVSS-like score, for example `9.8`). ([#284](https://github.com/noctcore/eslint-plugins/pull/284))

  <details><summary>Details</summary>

  Every rule now names the weakness it reports: `meta.docs.cwe` (for example `['CWE-78']` on `no-shell-interpolation`), `meta.docs.owasp` (OWASP Top 10 2021, for example `['A03:2021']`) and `meta.docs.securitySeverity` (a CVSS-like score, for example `9.8`). The README lists the mapping.

  New entry point `@noctcore/eslint-plugin-security/sarif`: an ESLint formatter, with no dependency, that writes SARIF 2.1.0 (checked against the OASIS schema in the tests) with `security`, `external/cwe/cwe-NNN` and `external/owasp/...` tags and a `security-severity` on every rule that declares them, so GitHub code scanning and SARIF scorers can classify and rank findings. Paths are relative to the working directory under `SRCROOT` (`NOCTCORE_SARIF_ABSOLUTE_URIS=1` writes absolute URIs), `eslint-disable` suppressions are kept with their justification, and parse errors are reported as notifications that mark the run unsuccessful. Use it by path: `eslint -f ./node_modules/@noctcore/eslint-plugin-security/dist/sarif.js -o eslint.sarif .` (`dist/sarif.cjs` works too).

  No rule reports anything new, so a project spreading `recommended` sees no new errors.

  </details>

- `@noctcore/eslint-plugin-security`: `no-user-controlled-redirect` now checks the other ways a server sends a redirect: `res.location(url)` and `Response.redirect(url)` (added to the default `redirectCallees`), and `Location` header writes on a receiver in the new `responseObjects` option (default `res`, `response`, `reply`): `set` / `header` / `setHeader` / `append` / `appendHeader` with the header name in any case (also held in a binding, `const L = 'Location'`, or behind a computed method), `set({ Location })`, `reply.headers({ Location })`, `setHeaders(new Map(...))` and `writeHead(status, [message,] headers)` with an object, a computed key or Node's array forms (`['Location', url]`, `[['Location', url]]`). ([#287](https://github.com/noctcore/eslint-plugins/pull/287))

  <details><summary>Details</summary>

  `no-user-controlled-redirect` now checks the other ways a server sends a redirect: `res.location(url)` and `Response.redirect(url)` (added to the default `redirectCallees`), and `Location` header writes on a receiver in the new `responseObjects` option (default `res`, `response`, `reply`): `set` / `header` / `setHeader` / `append` / `appendHeader` with the header name in any case (also held in a binding, `const L = 'Location'`, or behind a computed method), `set({ Location })`, `reply.headers({ Location })`, `setHeaders(new Map(...))` and `writeHead(status, [message,] headers)` with an object, a computed key or Node's array forms (`['Location', url]`, `[['Location', url]]`). A headers holder built earlier in the file is read too (`headers.Location = url`, `headers.set(...)`, `headers.push(...)`, `Object.assign(headers, ...)`), and so are the `headers` of `new Response(body, init)` and `new NextResponse(body, init)`. A sink after response-returning calls is read: `res.status(302).set('Location', url)`, `reply.code(302).header(...)`, `res.status(302).redirect(url)`.

  It also stops reporting targets proven to stay on a site, read where the value is used (`ok ? target : '/'`, a `const` boolean standing for its test, a `const` holding the target):

  - a URL whose `new URL(url).hostname` (or `.host` / `.origin`) was checked by an exiting `if`, or an `if` around the redirect, against `includes` / `has` / `===` on literals or an anchored regex whose every alternative ends in a literal domain of at least two labels, bounded by `^`, a dot or (for an origin) a literal `://` (`^(app|docs)\.example\.com$`, `^(?:[a-z0-9-]+\.)*example\.com$`; not `^[a-z0-9.-]*example\.com$`, which accepts `evilexample.com`, or `^[a-z]+\.com$`), with no change to the URL after the read (`u.host = x`, `Object.assign(u, ...)`, `Reflect.set`, an alias write or a helper call cancel it). A `hostname` / `host` check counts only for a `Location` header a `responseObjects` receiver writes, which browsers never follow to a non-http(s) scheme; `redirect()`, `NextResponse.redirect`, `Response.redirect` and `new Response(...)` need an `origin` check, because `javascript://app.example.com/%0aalert(1)` has an allowlisted host;
  - a same-site path: `startsWith('/')` while refusing `//`, `/\`, a tab, a line feed and a carriage return, or a regex starting `^\/` whose next character cannot be `/`, `\`, a tab or a line break;
  - a value read from an in-file `const` table of literal destinations (`TABLE[key]`, `MAP.get(key)`), or checked against a literal allowlist (with a query or fragment suffix);
  - a literal origin with no path followed by a value that starts with `/`, and the path of a URL object compared to a literal origin with `//` paths refused.

  The fixed-origin check shared with `no-user-controlled-fetch-url` now reads literal text the way the URL parser does: a tab or line break is dropped (`'/\t' + x` is a lone `/`), leading spaces and control characters are dropped, and extra slashes after `https:` still open the authority (`'https:///' + host`). Both rules report these now.

  A project spreading `recommended` can see new errors where it sets a `Location` header to a runtime URL; each is an open redirect unless the target is checked as above.

  </details>

- `@noctcore/eslint-plugin-security`: `no-user-controlled-fetch-url` checks more HTTP clients by default: `axios(config)`, `axios(url, config)`, `axios.request(config)` and Node's `http.get`, `http.request`, `https.get` and `https.request`. ([#288](https://github.com/noctcore/eslint-plugins/pull/288))

  <details><summary>Details</summary>

  `no-user-controlled-fetch-url` checks more HTTP clients by default: `axios(config)`, `axios(url, config)`, `axios.request(config)` and Node's `http.get`, `http.request`, `https.get` and `https.request`. An options or config object is read when it is an object literal or an in-file `const` that nothing changes before the call; later keys win, and a spread or computed key the rule cannot read is reported, since it may set any key.

  Node's options are read the way Node picks the target: with `http.get(url, options)` the options override the URL, `hostname` wins over `host`, and `href` is not read on a plain options object. Every key that can move the request must be fixed: `hostname`, `host`, `port`, `defaultPort`, `protocol` and `socketPath`; a `path` must not start with `//` or hold a full URL from a runtime value; `agent`, `lookup` and `createConnection` must be author-written. An options object with none of these keys goes to localhost and passes.

  axios configs are read in every call form, including `axios.get(url, config)`, `axios.post(url, data, config)`, `axios.create(config)` and the methods of a `const api = axios.create(...)` instance: `url` and `baseURL` must have a fixed origin, `socketPath` must be fixed and `proxy` must be `false` or name a fixed host. `axios.defaults.baseURL = x` is checked too. A config the rule cannot read is reported: `axios.create(getConfig())`, `axios.create(req.body)` or `axios.create(cfg)` with a parameter is an error, like a first-argument URL it cannot see. Type wrappers (`as`, `satisfies`, `!`, `<T>`) are seen through wherever an options or config object is read.

  A new `socketCallees` option (default `net.connect`, `net.createConnection`, `tls.connect`) reports a socket whose host, port or IPC path is runtime, including an options object that overrides a positional host (`tls.connect(port, host, { host })`). Host reports use the message id `userControlledSocketHost`, and other target keys the new `userControlledRequestOption`.

  It also stops reporting a host-pinned URL: one whose `new URL(url).hostname` (or `.host` / `.origin`) was checked by an exiting `if`, or an `if` around the call, against `includes` / `has` / `===` on literals or an anchored regex whose every alternative ends in a literal domain, with no write to the URL after the read. `new URL(pinned).hostname` passed as a host counts as pinned. The host can also be checked inline (`HOSTS.includes(new URL(url).hostname)`) or on a parsed `const u = new URL(...)` passed as `u`, `u.href` or `u.toString()` and not changed after the check. A `hostname` pin leaves the port open and redirects are still followed; the rule docs say how to pin those too.

  A project spreading `recommended` can see new errors on `http` / `https` / `axios` calls and sockets with a runtime target; each is an SSRF sink unless the target is fixed or checked as above. A project that set `fetchCallees` keeps its own list (the new client defaults do not apply) but gets the socket check.

  </details>

- `@noctcore/eslint-plugin-security`: `require-path-containment` (opt-in) now follows request-shaped input into filesystem calls, not only into `path.join` / `path.resolve`. ([#289](https://github.com/noctcore/eslint-plugins/pull/289))

  <details><summary>Details</summary>

  `require-path-containment` (opt-in) now follows request-shaped input into filesystem calls, not only into `path.join` / `path.resolve`. The path argument of an `fs` call (`readFile`, `writeFile`, `unlink`, `rm`, `existsSync`, `watch`, `createReadStream` and the rest, sync, callback and promise forms), both paths of `rename` / `copyFile` / `cp` / `link` / `symlink`, and Express `res.sendFile` / `res.download`, is reported with the new message id `unguardedFsPath` when a `requestObjects` member reaches it through the function: bindings (every assignment), destructuring (also `const { query } = req` and a handler's destructured first parameter, `({ query }) => ...`), `for...of`, `+` and templates, member access, object and array literals (getters included), calls taking it, and `push` into an array. The fs module is recognised through static imports, `require`, dynamic `import()` (also inside a function), `import fs = require(...)`, aliases (`const p = fs.promises`), type wrappers and string keys. A local helper that passes its parameter to an fs path unchecked is reported at the call that hands it request input, with the new message id `unguardedFsHelper` (one call deep).

  The flow stops at `path.extname`, a read from an in-file `const` table of literals, a confined schema output, `Number` / `parseInt` / `parseFloat`, a callee in the new `sanitizers` option, a value checked before the call against an allowlist or an anchored regex that admits no `/`, `\` or `:` and cannot match `.` or `..`, and `path.basename` only when its result is refused as `.` and `..` before the call (`basename('..')` is `'..'`). Those checks hold only for the checked value read as it is: below a member read or a call not known to keep its arguments' text (a decoder, `replace`, `slice`, `path.parse(x).name`, `basename(x, ext)`, `new URL(x)`, a helper), they no longer cut the flow. A `g` or `y` deny regex counts as a dot check only when it is a literal written at the test, and a `y` one is read as anchored at the start (`/\.$/y` does not refuse `..`). A request member checked against a literal allowlist is clean unless something writes it or hands an object on its path to other code. `res.sendFile(p, { root })` is checked on the root, which Express confines; Fastify's `reply.sendFile` / `reply.download` are checked only on a root the call passes.

  The containment test is stricter, also for the existing join report: `startsWith` must compare with a base the requester does not pick that ends in a separator (`base + sep`), and a `path.relative` result must be refused both when it starts with `..` and when it is absolute. Before an fs call the test must run on every path to the call. A join with a direct `req.*` argument is still reported once, at the join.

  The rule is not in `recommended`, so a project spreading `recommended` sees no new errors. A project that enabled it can see new reports on fs calls whose path is built from request input, on a bare `basename`, and on `startsWith(base)` tests without a separator.

  </details>

- `@noctcore/eslint-plugin-security`: New opt-in rule `no-unescaped-html-response`, for server-side XSS. ([#290](https://github.com/noctcore/eslint-plugins/pull/290))

  <details><summary>Details</summary>

  New opt-in rule `no-unescaped-html-response`, for server-side XSS. It reports a runtime value written into HTML that is not safe where it lands: `res.send` / `res.end` / `res.write` (receivers in `responseObjects`, default `res` and `response`, also after chained calls), Fastify `reply.send` once an HTML content type is set (`replyObjects`), Koa `ctx.body =` (`contextObjects`), `new Response` / `NextResponse` with a literal HTML content type, the return value of a Nest handler with `@Header('Content-Type', 'text/html')`, and raw or misplaced outputs in nunjucks `renderString` and `ejs.render` with a literal template and context. It judges the HTML, not the value's source, so a database value counts like a request value.

  The body is followed through templates, `+`, `String.raw`, conditionals, `const` bindings, `let` accumulators (`html += row`), `join` and `map(...).join`, and in-file helpers that return markup. The author text before each value is tokenized like a browser would, so an escaped value is still reported at the start of a URL attribute, after `javascript:`, in an unquoted attribute, in an event handler or `style` attribute, and in `<script>` or `<style>`. In a script, serialize-javascript and htmlescape output counts only as a JS expression, not inside a string, template, comment or regex literal (a quote inside a regex opens no string).

  A value is safe when it is a constant, a number, the output of an escaper or sanitizer recognized by its import (`he`, `entities`, `escape-html`, `html-escaper`, `lodash`, `validator`, `xss`, `sanitize-html`, `dompurify`, `isomorphic-dompurify`, `react-dom/server`, `serialize-javascript`, `htmlescape`, plus the global `encodeURIComponent` and `escape`) used where its encoding holds and with options that keep the protection on, a configured escaper in `sanitizers` (default `escapeHtml`, `escapeHTML`, `htmlEscape`, `encodeHTML`; bare entries match bare calls only; trusted by name only when imported or not declared in the file, while a function declared in the file is judged by its body), a `.replace` chain whose global steps encode every occurrence of `&`, `<`, `>` and `"`, or a value checked before the response against a literal allowlist or an anchored regex that admits no character the place needs refused. `res.json`, non-HTML bodies and writes after a literal non-HTML content type set on every path are left alone.

  The shared `guards` module gains an `html-text` context, for a value in element text, where only `<` and `&` start markup.

  The rule is not in `recommended`, so a project spreading `recommended` sees no new errors. Enable it with `'noctcore-security/no-unescaped-html-response': 'error'`.

  </details>

- `@noctcore/eslint-plugin-three`: New opt-in rule `explicit-shadow-map-type`, gated on the three.js version the project uses. three.js r182 made `PCFShadowMap` filter softly and deprecated `PCFSoftShadowMap` for `WebGLRenderer`; from r183 that renderer logs a warning and swaps the type, and r186 removed the soft filter from `WebGPURenderer` as well. ([#377](https://github.com/noctcore/eslint-plugins/pull/377))

  <details><summary>Details</summary>

  New opt-in rule `explicit-shadow-map-type`, gated on the three.js version the project uses. three.js r182 made `PCFShadowMap` filter softly and deprecated `PCFSoftShadowMap` for `WebGLRenderer`; from r183 that renderer logs a warning and swaps the type, and r186 removed the soft filter from `WebGPURenderer` as well. The rule reports from r182, or from r186 in a file that imports `three/webgpu`, `three/tsl` or one of `extraModules` (a re-export may be either build):

  - every use of `PCFSoftShadowMap` imported from three.js (`renderer.shadowMap.type = PCFSoftShadowMap`, `THREE.PCFSoftShadowMap`, `<Canvas shadows={{ type: PCFSoftShadowMap }}>`);
  - `<Canvas shadows>`, `shadows={true}` and `shadows="soft"` when the project is known to run React Three Fiber below 10, where each of them selects `PCFSoftShadowMap`. React Three Fiber 10 maps them to `PCFShadowMap`, so they are not reported there.

  The versions come from the new `threeVersion` (a revision, `186`) and `fiberVersion` (a major, `9`) options or, when those are unset, from disk, looked up from the linted file's directory to the workspace root (without one, no further than the first directory with a `package.json`, and not at all when there is none). For three.js: the lowest version of the `three` range in the nearest `package.json` that declares it, then the installed copy under `node_modules` when the range is not a version range (`catalog:`, `workspace:`, a tag). A declared range that still allows a release below r182 (`>=0.170.0`) is not reported, whatever is installed. For React Three Fiber the whole declared range has to be below 10 (`^9.8.2`, `>=8 <10`); a range that is open upwards (`>=9`, `*`) or is not a version range falls to the installed copy. When the three.js version cannot be read the rule reports nothing, and when the project is not known to be below React Three Fiber 10 the `<Canvas shadows>` shapes are not reported.

  Not in `recommended`: the deprecated type still renders (as `PCFShadowMap`), so when to rename it is the project's call.

  </details>

- `@noctcore/eslint-plugin-three`: New opt-in rule `no-deprecated-clock`, gated on the three.js version the project uses. three.js r183 deprecated `Clock`, and its constructor logs a warning every time one is built. ([#377](https://github.com/noctcore/eslint-plugins/pull/377))

  <details><summary>Details</summary>

  New opt-in rule `no-deprecated-clock`, gated on the three.js version the project uses. three.js r183 deprecated `Clock`, and its constructor logs a warning every time one is built. On r183 or later the rule reports `new Clock()` and `new THREE.Clock()` where the class is imported from three.js, and points at `Timer` and its different contract (`timer.update()` once per frame, then `getDelta()` / `getElapsed()`).

  The version comes from the `threeVersion` option (a revision, `183`) or, when it is unset, from disk: the lowest version of the `three` range in the nearest `package.json` that declares it, then the installed `node_modules/three` when the range is not a version range (looked up from the linted file's directory to the workspace root, or, without one, no further than the first directory with a `package.json`, and not at all when there is none). When the version cannot be read the rule reports nothing. A clock the code does not construct is never reported, so React Three Fiber's `state.clock` and `useThree((state) => state.clock)` stay silent.

  Not in `recommended`: the deprecated class still works, so when to move to `Timer` is the project's call.

  </details>

- `@noctcore/eslint-plugin-three`: `no-allocation-in-frame-loop` now reports `.clone()` of a three.js object's transform fields inside a frame loop, which allocates a new math object on every frame the same way `new Vector3()` does: `mesh.current.position.clone().add(offset)`, `camera.quaternion.clone()`, `dummy.matrixWorld.clone()`. ([#377](https://github.com/noctcore/eslint-plugins/pull/377))

  <details><summary>Details</summary>

  `no-allocation-in-frame-loop` now reports `.clone()` of a three.js object's transform fields inside a frame loop, which allocates a new math object on every frame the same way `new Vector3()` does: `mesh.current.position.clone().add(offset)`, `camera.quaternion.clone()`, `dummy.matrixWorld.clone()`. The rule is in `recommended`, so these are new errors for a config that spreads the preset.

  Without type information any other `.clone()` could be anything, so only this subset is read:

  - the field is `position`, `quaternion`, `rotation`, `scale`, `up`, `matrix`, `matrixWorld`, `matrixWorldInverse`, `projectionMatrix` or `projectionMatrixInverse`;
  - the object is known to be a three.js one from the file's own declarations: built with `new` from a class imported from three.js (also in `useMemo`), typed as a three.js type, `ref.current` of a ref typed or initialised that way (`useRef<THREE.Mesh>()`), or the `camera` / `scene` React Three Fiber hands out through `useFrame` state and `useThree`. `keys.up.clone()`, an untyped prop or store value, `useRef(null)`, a `this.mesh` field and a field of a call result are not reported;
  - the call takes no arguments and runs on every frame the object exists. A clone under an `if`, a `? :`, the right side of `&&` / `||` / `??` or a `switch` case, or after an early return on such a condition, is not reported (a snapshot taken when something happens is not a per-frame cost). A check that only asks whether the cloned object is there (`if (!mesh.current) return;`, `if (mesh.current) { ... }`) is not a condition. A clone stored once (`home.current ??= mesh.current.position.clone()`) is not reported either.

  </details>

- `@noctcore/eslint-utils`: New `fsPathSinks` table, shared by the rules that follow a value into an `fs` path: `fsPathSink(name)` returns the row for an fs function name (`readFile`, `rmSync`, `rename`) or null when the function takes no path, with the indexes of its path arguments (`paths`), what the argument is (`takes`: `path`, the `prefix` of `mkdtemp`, the `pattern` of `glob`, with `fsArgumentLabel(row)` for a report), whether it acts on a directory as well as a file (`directory`), the operation it belongs to and the forms Node has under that name (`callback`, `sync`, `promises`). ([#385](https://github.com/noctcore/eslint-plugins/pull/385))

  <details><summary>Details</summary>

  New `fsPathSinks` table, shared by the rules that follow a value into an `fs` path: `fsPathSink(name)` returns the row for an fs function name (`readFile`, `rmSync`, `rename`) or null when the function takes no path, with the indexes of its path arguments (`paths`), what the argument is (`takes`: `path`, the `prefix` of `mkdtemp`, the `pattern` of `glob`, with `fsArgumentLabel(row)` for a report), whether it acts on a directory as well as a file (`directory`), the operation it belongs to and the forms Node has under that name (`callback`, `sync`, `promises`). `FS_PATH_SINKS` is the whole table, `FS_MODULE_SPECIFIERS` lists the module specifiers the functions come from (`fs`, `node:fs`, `original-fs`, `fs/promises`, `node:fs/promises`) with the namespace each one is, and `FS_PROMISES_MEMBER` names `fs.promises`. Also exported: the `FsPathSink`, `FsForm` and `FsArgumentKind` types. Only positional arguments are listed: the `cwd` option of `glob` is not. A lookup is by name alone: the forms are listed for reference, not checked against the namespace a call uses.

  </details>

- `@noctcore/eslint-utils`: New `isContainmentTestedResult(call, context)` in the `pathContainment` helpers: true when the result of a call (a `realpath`) is kept in a `const` of its own and a containment test of that binding decides something, either a later read of it that runs only when the test passed or an `if` that exits when the result is outside the base and follows the declaration as a statement of the same block. ([#385](https://github.com/noctcore/eslint-plugins/pull/385))

  <details><summary>Details</summary>

  New `isContainmentTestedResult(call, context)` in the `pathContainment` helpers: true when the result of a call (a `realpath`) is kept in a `const` of its own and a containment test of that binding decides something, either a later read of it that runs only when the test passed or an `if` that exits when the result is outside the base and follows the declaration as a statement of the same block. Every use of the result has to be a read the test guards, a read the test itself makes (`real.startsWith(...)`, `path.relative(base, real)`), or text in the message of the error thrown for a path outside (`throw new Error(`${real} escapes`)`); a use before the guard, in the branch that exits (`fs.rmSync(path.dirname(real))`, `console.error(real)`), or in another function fails it. The rules that read `realpath` as an fs sink use it to tell the call that checks a path against symbolic links from a use of the path. A result held in a `let`, destructured, built on (`realpath(p) + tail`) or tested only in another function gives false. New `isFixedValue(node, sourceCode, isUntrusted)`: true when a value is fixed text the author wrote, read through its bindings, so nothing an untrusted source produced can be in it. A fixed base is an allow-list: a string literal, a template, a `+`, a `?:`, `||`, `&&` or `??` of fixed parts, `process.cwd()`, `process.env.NAME` (under a fixed name, in a file that never writes, deletes or hands on a member of `process.env` or `process`), `__dirname`, `__filename`, `import.meta.dirname`, `path.sep`, `String(x)` and a function known to return a string whose callee is bound to the real module (`path.join`, `os.tmpdir`, `fileURLToPath`, Electron's `app.getPath`) with fixed arguments, a binding another module exports, read as it is (`import { ROOT } from './config'`, a default import, `const { ROOT } = require('./config')` at the top of the file with the global `require`; what that module puts in it is out of scope for this rule), a name whose one declaration is a plain `const` name (not a pattern) with a fixed initializer, and a member under a fixed key of a `const` object or array literal that is only ever read by member and writes that key once with a fixed value. Everything else is not fixed: a call of a local function, a class member, `this.x`, a global, a parameter, a member of an import (`ROOT.uploads`), a namespace import, a `let`, any other destructured binding (its default may be anything), and a holder that is exported, written (`cfg.root = x`, `b[0] = x`, `b.push(x)`), handed to a call (`Object.assign(cfg, o)`) or spread. The fs table also has a row for `mkdtempDisposable` (`fs.mkdtempDisposableSync`, `fsPromises.mkdtempDisposable`).

  </details>

- `@noctcore/eslint-utils`: New `pathContainment` helpers, shared by the rules that accept a checked path: `isContainedBefore` tells whether a containment test decides that a sink runs (an `if` that exits when the path is outside, or an `if`, `?:`, `&&` or `||` around the sink, read through `!` and `const` booleans, in the function that holds the sink), with `isGuardedByBranchBefore`, `isGuardedByLogicalBefore`, `isAssertedBefore`, `containmentGuard`, `failsOutside` and `holdsInside` as its parts. ([#366](https://github.com/noctcore/eslint-plugins/pull/366))

  <details><summary>Details</summary>

  New `pathContainment` helpers, shared by the rules that accept a checked path: `isContainedBefore` tells whether a containment test decides that a sink runs (an `if` that exits when the path is outside, or an `if`, `?:`, `&&` or `||` around the sink, read through `!` and `const` booleans, in the function that holds the sink), with `isGuardedByBranchBefore`, `isGuardedByLogicalBefore`, `isAssertedBefore`, `containmentGuard`, `failsOutside` and `holdsInside` as its parts. The tests are `startsWith` against a base that ends in a separator, a `path.relative` result refused when it climbs and when it is absolute, and a configured guard call (relative refusals pair up only when they read the same binding, or inline `path.relative(...)` calls with the same argument tokens (string text as written) whose arguments read no member, call, await or write nothing, and name no binding written after its declaration); a base every path is under (`'/'`, `''`, `'.'`, `path.sep`, `process.cwd()`, `path.resolve()`) is refused (`isBroadBase`). Also exported: `isExitGuard`, `PathContainmentContext`, `singleInitializer`, `isProcessCwd`, `endsInSeparator` and `isStartsWithBase`.

  </details>

- `@noctcore/lint-meta-rules`: Two new opt-in factories, both listed in `OPT_IN_RULE_IDS`, so a bare `createAllRules()` builds neither and projects see no new violations until they name them in `optIn` or call the factory: ([#297](https://github.com/noctcore/eslint-plugins/pull/297))

  <details><summary>Details</summary>

  - `createGithubActionsPackageCacheRule` (`github-actions-package-cache`): a job that installs with npm, pnpm or yarn must set the matching `cache:` on one of its `actions/setup-node` steps (inputs read as a block or a one-line flow mapping; npm with a `packageManager` field relies on the automatic cache of setup-node v6 and later), and a job that runs `bun install` must have an `actions/cache` step (the Bun setup action caches only the bun binary). Options `managers`, `setupActions`, `cacheActions`, `workflowGlobs`, `ciCritical`.
  - `createSharedToolVersionParityRule` (`shared-tool-version-parity`): workspace packages that declare the same dev tool (default `eslint`, `typescript`, `prettier`, `typescript-eslint`, `@eslint/js`, plus any `toolPrefixes`) must declare the same version, compared as written; a tool declared by one package is never reported, and `workspace:` and `catalog:` specifiers are skipped. Options `tools`, `toolPrefixes`, `workspaces` (default the root `workspaces` or `pnpm-workspace.yaml`), `includeRoot`, `fields`, `ciCritical`.

  The shared YAML comment stripper used by every workflow rule is now a linear scan, and it now also strips a trailing comment on a CRLF line (the old pattern left `cache: pnpm # note\r` whole), so workflow rules read values in CRLF workflows the same as in LF ones.

  </details>

- `@noctcore/lint-meta-rules`: Three new opt-in factories for Rust codebases, all text only (they never run cargo) and all listed in `OPT_IN_RULE_IDS`, so a bare `createAllRules()` builds none of them: ([#298](https://github.com/noctcore/eslint-plugins/pull/298))

  <details><summary>Details</summary>

  - `createRustModuleShapeRule` (`rust-module-shape`): no `.rs` file over `maxCodeLines` code lines (blank, comment and `#[cfg(test)]` module lines excluded), and every `mod.rs` only declares and re-exports modules. Optional ratchet baseline through `baselineDir` (keys `size:<file>` and `manifest:<file>`) that tightens itself like `file-size-ratchet` (`tightenRatio`), `advisoryCodeLines`, `manifestItems`, `exclude`.
  - `createRustLayerRankRule` (`rust-layer-rank`): a layer may depend only on strictly lower-ranked layers. `module` mode ranks the top-level modules of one crate from `crate::` paths (grouped imports included) and `super::` paths resolved from the file's module depth, with `facades`, `toleratedGroups`, `forbiddenEdges` and `exempt`; `crate` mode ranks the crates of a workspace from `<prefix>_<crate>` paths and `use` / `extern crate` declarations, and from `Cargo.toml` dependency tables (quoted keys, `[dependencies.<name>]` headers and renamed `package = "..."` entries included).
  - `createRustCommandPlacementRule` (`rust-command-placement`): a command handler attribute (default `#[tauri::command]` or `#[command]`) only inside `allowIn` and never inside `denyIn`.

  Comments, doc comments and string contents are never read, so documentation that names a banned edge or spells the attribute is not reported.

  </details>

- `@noctcore/eslint-plugin-nestjs`: Six new rules for apps on `@noctcore/jobs`, all on in `recommended`: ([#291](https://github.com/noctcore/eslint-plugins/pull/291))

  <details><summary>Details</summary>

  - `worker-extends-job-host`: a `@Worker(queue)` class from `@noctcore/jobs` must extend `JobHost` (directly or through a base class in the same file); in an app that uses the package, a NestJS `@Processor` / `WorkerHost` worker is reported too.
  - `no-dynamic-job-name`: the job name of `add()` on a jobs queue and the name of a `@Sweep()` must not be built at run time (template with substitutions, concatenation, call, `process.env` read).
  - `add-requires-dedupe`: every `add()` on a jobs queue passes `{ dedupe: ... }`; a raw `jobId` or `deduplication` in its options is reported.
  - `no-raw-bullmq-queue-add`: `.add()` / `.addBulk()` on a BullMQ queue (`queue.bull`, `new Queue(...)`, `@InjectQueue` from `@nestjs/bullmq`, a `Queue` annotation) is reported.
  - `queue-registration-through-define-queue`: `new Queue` / `new Worker` / `new QueueEvents` from `bullmq` and `BullModule.registerQueue(Async)` are reported; queues come from `defineQueue` and `JobsModule.forFeature`.
  - `no-direct-rate-limit`: BullMQ `rateLimit()` on a queue or worker, `Worker.RateLimitError()` and `new RateLimitError()` are reported; pause with `pauseQueue` / `pauseFor`.

  Each rule checks for the package itself. `worker-extends-job-host` (for `@Worker`), `no-dynamic-job-name` and `add-requires-dedupe` only read files that import `@noctcore/jobs`; the other three, and the `@Processor` half of `worker-extends-job-host`, also read files of a project whose `package.json` (from the file's directory up to the workspace root) declares it. A project that spreads `recommended` and does not use `@noctcore/jobs` sees no new errors. A project that does use it will see errors wherever BullMQ is used beside it by hand, which is what the rules are for; `allowIn` on the three BullMQ rules exempts files such as seed scripts and tests.

  `queue-add-requires-dedup-key` (opt-in) now skips files that import `@noctcore/jobs`, whose `JobQueue`s take `dedupe` and drop a `jobId`; there it could not be satisfied together with `add-requires-dedupe`. Outside such files nothing changes.

  </details>

- `@noctcore/eslint-plugin-three`: New package `@noctcore/eslint-plugin-three` for three.js and React Three Fiber code, starting at 0.1.0 with nine rules. ([#301](https://github.com/noctcore/eslint-plugins/pull/301))

  <details><summary>Details</summary>

  New package `@noctcore/eslint-plugin-three` for three.js and React Three Fiber code, starting at 0.1.0 with nine rules. They need no type information, and every rule except `capability-probe-performance-caveat` runs only in files that import `three`, a `three/*` subpath, `three-stdlib` or an `@react-three/*` package (add a project module that re-exports three.js through the `extraModules` option). A new install that spreads `recommended` turns on seven rules at `error`, so a scene with these defects fails lint from the first run:

  - `renderer-dpr-cap`: `setPixelRatio(window.devicePixelRatio)`, `Math.max(devicePixelRatio, n)`, and a literal ratio or `Math.min` cap above `maxDpr` (default 2), in `setPixelRatio()` and R3F `<Canvas dpr>`. A Canvas without `dpr` is fine, because R3F defaults to `[1, 2]`.
  - `require-dispose`: a geometry, material, texture or render target created in `useEffect` / `useLayoutEffect`, put in the scene or followed by a cleanup, and never disposed. Resources that leave the effect, or that the cleanup hands to a disposal helper, are left alone.
  - `no-resource-creation-in-render`: the same resources, and loaders, constructed directly in a component body. React's lazy ref idiom (`if (ref.current === null) ref.current = new X()`, `ref.current ??= new X()`) is allowed.
  - `no-allocation-in-frame-loop`: `new Vector3()` and the other math classes, or a GPU resource, inside `useFrame`, `setAnimationLoop` or a self-scheduling `requestAnimationFrame` function. Lazy initialisation, including behind an early return, is allowed.
  - `no-react-state-in-frame-loop`: a `useState` setter or `useReducer` dispatch called unconditionally in a frame loop (not under a condition or after an early return).
  - `update-projection-matrix-after-camera-change`: `fov`, `aspect`, `near`, `far`, `zoom` or an orthographic bound assigned on a camera with no `updateProjectionMatrix()` after it in the same function.
  - `instanced-mesh-needs-update`: `setMatrixAt()` / `setColorAt()` with no `instanceMatrix.needsUpdate` / `instanceColor.needsUpdate` in the same function.

  Two opt-in rules, left out of `recommended`:

  - `capability-probe-performance-caveat`: a WebGL `getContext()` support check without `failIfMajorPerformanceCaveat: true`, which passes on software renderers.
  - `shadow-map-size-cap`: a literal `shadow.mapSize` above `maxMapSize` (default 2048), in code or R3F `shadow-mapSize` props.

  </details>

### Fixes

- `@noctcore/eslint-plugin-security`: `no-user-controlled-fetch-url` has two opt-in options, both off by default. ([#364](https://github.com/noctcore/eslint-plugins/pull/364))

  <details><summary>Details</summary>

  `no-user-controlled-fetch-url` has two opt-in options, both off by default. `trustedSources`, meant for CLI and test code, names variables whose value the person running the program picks, such as a CLI config or flag (`trustedSources: ['config']`): the variable and every property read off it count as a trusted origin and a fixed host, unless the binding is a function parameter, is reassigned or has a property written (also through an alias such as `const c = config` or a global object), is handed to a call that may change it (`merge(config, req.body)`), or takes request data (`const config = req.body`, `res.locals`). Helpers are not followed, so handing the source to one ends the trust. `allowLoopback: true` trusts a URL whose author-written text names `localhost`, `127.0.0.1` or `[::1]` followed by a port the rule can see is a number (`http://127.0.0.1:${Number(port)}/health`). A runtime value is never trusted for looking like loopback.

  </details>

- `@noctcore/eslint-plugin-security`: `no-shell-interpolation` no longer reports a command whose every runtime part the function already proved harmless before the call, in the same function: a value checked by an exiting `if` (or an `if` around the call) against an allowlist of literals (`includes` on an array literal, `has` on a `new Set([...])`, `===` / `!==` against literals, `==` / `!=` against a string literal) or against a regex anchored at both ends, without the `m` flag, that admits no shell metacharacter and no whitespace, does not accept the empty string, and cannot start with `-` or `#` (a leading `-` or `#` is allowed only when the value is glued to text before it in the same word, such as `--author=${x}`, and that text does not end in `-` or `+`); the output of `schema.validate(x)` (with `if (error)` exiting) or `schema.parse(x)` when the schema chain only narrows and its `pattern` / `regex` is such a regex or it is a literal `valid` / `enum` / `literal`; or an in-file `const` literal. ([#285](https://github.com/noctcore/eslint-plugins/pull/285))

  <details><summary>Details</summary>

  `no-shell-interpolation` no longer reports a command whose every runtime part the function already proved harmless before the call, in the same function: a value checked by an exiting `if` (or an `if` around the call) against an allowlist of literals (`includes` on an array literal, `has` on a `new Set([...])`, `===` / `!==` against literals, `==` / `!=` against a string literal) or against a regex anchored at both ends, without the `m` flag, that admits no shell metacharacter and no whitespace, does not accept the empty string, and cannot start with `-` or `#` (a leading `-` or `#` is allowed only when the value is glued to text before it in the same word, such as `--author=${x}`, and that text does not end in `-` or `+`); the output of `schema.validate(x)` (with `if (error)` exiting) or `schema.parse(x)` when the schema chain only narrows and its `pattern` / `regex` is such a regex or it is a literal `valid` / `enum` / `literal`; or an in-file `const` literal. A value in a word that runs as a program is proven only by a literal allowlist, a literal schema set or a constant, never by a regex or schema pattern. That is the first word of a command (first in the string, after `;`, `&`, `|`, `(`, a backtick, a line break, `NAME=value` whatever its value (also when a value forms the name, `${name}=x`), bash's `NAME+=value` and `NAME[i]=value`, a redirect such as `2>/dev/null` or a reserved word, including a value glued to a path such as `/usr/bin/${tool}`), and every word after a wrapper up to the next separator, options included: `sudo`, `doas`, `env`, `nice`, `timeout`, `xargs`, `time`, `eval`, `source`, `.`, `sh -c` and the other shells, `ssh`, `npx`, `pnpm dlx`, `find -exec` and the rest of the list in the rule docs, matched by basename and with quotes stripped. Bash's `&>file` is read as `&` and then a redirect, as dash (Node's `/bin/sh` on Debian and Ubuntu) reads it; `2>&1` and `>&2` stay redirects. An in-file `const` string (`const SEP = ';'`) is read as its text. A value glued right after a `/` is a path segment and its regex must refuse `.` and `..`.

  The proof is strict: a list in a `const` counts only if it is never exported or changed; a write to the checked binding after the check, from a nested function, or an in-place change (`push`, `x[0] = y`, `Object.assign`, `Reflect.set`, or the same through an alias) cancels it, and so does handing a checked array or object the function built to another function; a binding declared outside the checking function counts only if it is never written after its `let` or `const` declaration; a list or `Set` changed through another `const` name for it does not count; a count written `{00}` is read as optional like `{0}`; a parameter of a sloppy-mode function that uses `arguments` is never trusted; a direct `eval(s)` after the check (or in a nested function, or behind `eval!` / `as` / `satisfies` / `<T>`) counts as a write; a global the config declares writable is never trusted; a schema `const` counts only if every use runs it (`parse`, `safeParse`, `validate`), builds on it, or passes it to a schema builder whose result follows the same rules, so `S.parse = ...`, `S._def.checks.pop()`, `const d = S._def`, `patch(S)` or `B.shape.m.parse = ...` on a schema holding it cancels it, and the zod / joi root may only be called; a check outside a callback or above a hoisted function does not count inside it; and a schema chain with `default`, `catch`, `failover`, `pipe` or a `pattern` options argument, or one that does not start at the zod or joi import, is not read; a parsed object or `safeParse` result that is changed anywhere (`result.data = x`, `Object.assign(result, x)`, an alias), or a field a spread or later key can replace, does not count; an imported binding, an exported regex or one whose `test` is replaced is never trusted.

  New option `trustEnvironment` (default `false`): leave values read from `process.env` with a fixed key alone. It is off by default because CI variables such as `GITHUB_HEAD_REF` hold outside input, so `` exec(`git checkout ${process.env.GITHUB_HEAD_REF}`) `` is still reported.

  The shared guard module the redirect and fetch rules will use (no rule in this release reads it yet) treats a same-site path check as complete only when it also refuses a tab or line break after the leading `/`, which browsers drop (`/<tab>/evil.com` goes to `evil.com`), and reads `\xHH` escapes and `{00}` counts correctly in a local-path regex. A bare `x.includes(c)` counts as a refusal only when the slash check also reads the bare `x` (which throws unless `x` is a string): with `String(x).startsWith('/')`, an array `x` (`?next[]=`) would refuse nothing. A regex proving a path segment must not accept `.`, `..` or the empty string, so `^[\w.-]+$` no longer counts.

  A project spreading `recommended` sees fewer errors, never new ones.

  </details>

- `@noctcore/eslint-plugin-observability`: Loading the plugin no longer loads `typescript`. ([#379](https://github.com/noctcore/eslint-plugins/pull/379))

  <details><summary>Details</summary>

  Loading the plugin no longer loads `typescript`. The compiler is now loaded the first time `typed-event-names` reads the event names module, so a config that does not enable that rule (or lints files with no event field) saves the load, roughly 150 to 200 ms and its memory per ESLint process and worker. The rule reports exactly what it did before, in both the ESM and the CommonJS build.

  `typescript` stays a required peer dependency. If it cannot be loaded, the plugin and its other rules still work, and `typed-event-names` stops the run with an error that names the rule and says to install `typescript`, where the plugin used to fail on import with a bare module-not-found error.

  </details>

- `@noctcore/eslint-plugin-prisma`: Loading the plugin no longer loads `typescript`. ([#379](https://github.com/noctcore/eslint-plugins/pull/379))

  <details><summary>Details</summary>

  Loading the plugin no longer loads `typescript`. Only `mutation-entry-must-reach-audit` uses the compiler, and it now loads it when it runs, so a config without that rule on a JavaScript parser saves the load, roughly 150 to 200 ms and its memory per ESLint process and worker. The rule reports exactly what it did before, in both the ESM and the CommonJS build.

  `typescript` stays a required peer dependency. If it cannot be loaded, the plugin and its other rules still work, and `mutation-entry-must-reach-audit` stops the run with an error that names the rule and says to install `typescript`.

  </details>

- `@noctcore/eslint-plugin-electron`: `no-renderer-setting-to-fs` reads its fs functions from the table in `@noctcore/eslint-utils` that `security/require-path-containment` and `llm/no-llm-output-to-sink` share, so a renderer-writable setting reaching a path argument is reported for more functions: `chown`, `lchown`, `lchmod`, `utimes`, `lutimes`, `exists`, `readlink`, `realpath`, `mkdtemp`, `mkdtempDisposable`, `statfs`, `openAsBlob`, `glob`, `watch`, `watchFile` and `unwatchFile` (with their `Sync` and promise forms where Node has them). ([#385](https://github.com/noctcore/eslint-plugins/pull/385))

  <details><summary>Details</summary>

  `no-renderer-setting-to-fs` reads its fs functions from the table in `@noctcore/eslint-utils` that `security/require-path-containment` and `llm/no-llm-output-to-sink` share, so a renderer-writable setting reaching a path argument is reported for more functions: `chown`, `lchown`, `lchmod`, `utimes`, `lutimes`, `exists`, `readlink`, `realpath`, `mkdtemp`, `mkdtempDisposable`, `statfs`, `openAsBlob`, `glob`, `watch`, `watchFile` and `unwatchFile` (with their `Sync` and promise forms where Node has them). `chown`, `lchown` and `lchmod` act on a directory, so `path.basename` does not contain a value that reaches them, as for `chmod`. One exception keeps the usual symbolic link check quiet: a `realpath` call whose result is kept in a `const` and tested for containment against a base the renderer cannot write is not reported; a `realpath` whose result is not tested is. The base has to be fixed text the author wrote, read through its bindings. A fixed base is an allow-list: a string literal, a template, a `+`, a `?:`, `||`, `&&` or `??` of fixed parts, `process.cwd()`, `process.env.NAME` (under a fixed name, in a file that never writes, deletes or hands on a member of `process.env` or `process`), `__dirname`, `__filename`, `import.meta.dirname`, `path.sep`, `String(x)` and a function known to return a string whose callee is bound to the real module (`path.join`, `os.tmpdir`, `fileURLToPath`, Electron's `app.getPath`) with fixed arguments, a binding another module exports, read as it is (`import { ROOT } from './config'`, a default import, `const { ROOT } = require('./config')` at the top of the file with the global `require`; what that module puts in it is out of scope for this rule), a name whose one declaration is a plain `const` name (not a pattern) with a fixed initializer, and a member under a fixed key of a `const` object or array literal that is only ever read by member and writes that key once with a fixed value. Everything else is not fixed, and the `realpath` call is reported: a call of a local function, a class member, `this.x`, a global, a parameter, a member of an import (`ROOT.uploads`), a namespace import, a `let`, any other destructured binding (its default may be anything), and a holder that is exported, written (`cfg.root = x`, `b[0] = x`, `b.push(x)`), handed to a call (`Object.assign(cfg, o)`) or spread. Every use of the result has to be a read the test guards, a read the test itself makes (`real.startsWith(...)`, `path.relative(base, real)`), or text in the message of the error thrown for a path outside (`throw new Error(`${real} escapes`)`); a use before the guard, in the branch that exits (`fs.rmSync(path.dirname(real))`, `console.error(real)`), or in another function fails it, and the call is reported. The report says "the prefix argument" for `mkdtemp` and "the pattern argument" for `glob`; the `cwd` option of `glob` is not read. No report is removed.

  </details>

- `@noctcore/eslint-plugin-llm`: `no-llm-output-to-sink` reads its fs functions from the table in `@noctcore/eslint-utils` that `security/require-path-containment` and `electron/no-renderer-setting-to-fs` share, so model output reaching a path argument is reported for more functions: `chown`, `lchown`, `lchmod`, `utimes`, `lutimes`, `exists`, `readlink`, `realpath`, `mkdtemp`, `mkdtempDisposable`, `statfs`, `openAsBlob`, `glob`, `watch`, `watchFile` and `unwatchFile` (with their `Sync` and promise forms where Node has them). ([#385](https://github.com/noctcore/eslint-plugins/pull/385))

  <details><summary>Details</summary>

  `no-llm-output-to-sink` reads its fs functions from the table in `@noctcore/eslint-utils` that `security/require-path-containment` and `electron/no-renderer-setting-to-fs` share, so model output reaching a path argument is reported for more functions: `chown`, `lchown`, `lchmod`, `utimes`, `lutimes`, `exists`, `readlink`, `realpath`, `mkdtemp`, `mkdtempDisposable`, `statfs`, `openAsBlob`, `glob`, `watch`, `watchFile` and `unwatchFile` (with their `Sync` and promise forms where Node has them). Electron's `original-fs` counts as `fs`. One exception keeps the usual symbolic link check quiet: a `realpath` call whose result is kept in a `const` and tested for containment against a base the model did not write (`if (!real.startsWith(base + path.sep)) throw ...`, or a `path.relative` result refused when it climbs and when it is absolute) is not reported; a `realpath` whose result is not tested is. The base has to be fixed text the author wrote, read through its bindings. A fixed base is an allow-list: a string literal, a template, a `+`, a `?:`, `||`, `&&` or `??` of fixed parts, `process.cwd()`, `process.env.NAME` (under a fixed name, in a file that never writes, deletes or hands on a member of `process.env` or `process`), `__dirname`, `__filename`, `import.meta.dirname`, `path.sep`, `String(x)` and a function known to return a string whose callee is bound to the real module (`path.join`, `os.tmpdir`, `fileURLToPath`, Electron's `app.getPath`) with fixed arguments, a binding another module exports, read as it is (`import { ROOT } from './config'`, a default import, `const { ROOT } = require('./config')` at the top of the file with the global `require`; what that module puts in it is out of scope for this rule), a name whose one declaration is a plain `const` name (not a pattern) with a fixed initializer, and a member under a fixed key of a `const` object or array literal that is only ever read by member and writes that key once with a fixed value. Everything else is not fixed, and the `realpath` call is reported: a call of a local function, a class member, `this.x`, a global, a parameter, a member of an import (`ROOT.uploads`), a namespace import, a `let`, any other destructured binding (its default may be anything), and a holder that is exported, written (`cfg.root = x`, `b[0] = x`, `b.push(x)`), handed to a call (`Object.assign(cfg, o)`) or spread. Every use of the result has to be a read the test guards, a read the test itself makes (`real.startsWith(...)`, `path.relative(base, real)`), or text in the message of the error thrown for a path outside (`throw new Error(`${real} escapes`)`); a use before the guard, in the branch that exits (`fs.rmSync(path.dirname(real))`, `console.error(real)`), or in another function fails it, and the call is reported. The report says "the prefix argument" for `mkdtemp` and "the pattern argument" for `glob`; the `cwd` option of `glob` is not read. No report is removed.

  </details>

- `@noctcore/eslint-plugin-security`: `require-path-containment` reads its fs functions from the table in `@noctcore/eslint-utils` that `llm/no-llm-output-to-sink` and `electron/no-renderer-setting-to-fs` now share. ([#385](https://github.com/noctcore/eslint-plugins/pull/385))

  <details><summary>Details</summary>

  `require-path-containment` reads its fs functions from the table in `@noctcore/eslint-utils` that `llm/no-llm-output-to-sink` and `electron/no-renderer-setting-to-fs` now share. Two things are new for this rule, both more reports: Electron's `original-fs` is an fs module (`import ofs from 'original-fs'; ofs.readFileSync(req.query.p)`, with `require`, named imports and `.promises` like the others), and `fs.mkdtempDisposableSync` / `fsPromises.mkdtempDisposable` are path sinks. No report is removed.

  </details>

- `@noctcore/eslint-plugin-electron`, `@noctcore/eslint-plugin-security`: `security/require-path-containment` and `electron/no-renderer-setting-to-fs` share one containment matcher, and a containment test now counts only when its result decides whether the path is used. ([#366](https://github.com/noctcore/eslint-plugins/pull/366))

  <details><summary>Details</summary>

  `security/require-path-containment` and `electron/no-renderer-setting-to-fs` share one containment matcher, and a containment test now counts only when its result decides whether the path is used. A test whose result is ignored (`full.startsWith(base + sep);`), one that guards some other statement (`if (inside) log()`), and one inside a nested function that may never run no longer silence either rule, also for the security rule's join report. `startsWith` needs a base that ends in a separator in both rules (`startsWith(BASE)` lets `/srv/app-evil` through), and a `path.relative` result must be refused both when it climbs and when it is absolute, against a base that is not `'/'`, `''`, `path.sep` or `process.cwd()`. Refusals pair only when they read the same result as far as the rule can see: one binding, or inline `path.relative(...)` calls with the same argument tokens (string text as written) whose arguments read no member, call, await or write nothing, and name no binding written after its declaration. `relative(BASE + '/sub', full) === '..'` does not pair with a check of `relative(BASE, full)`, and neither do calls on `o.b`, on a `let b` written in between, or on `'/srv/s ub'` and `'/srv/sub'`. Code that converts a value through its own `toString` or `valueOf` (one that returns a different base on each call) is not followed.

  New reports: the electron rule reports all of those shapes, which it accepted before (`if (full.startsWith(BASE)) fs.readFileSync(full)` included); the security rule reports them at the join, also when the joined value is not passed to an fs call, and reports `path.relative('/', full)` and `path.relative(process.cwd(), full)` checks.

  Reports removed from `security/require-path-containment` (both rules now read these as guarded): an fs call on the right of an `&&` or `||` whose left side is the containment test (`return full.startsWith(BASE + path.sep) && fs.readFileSync(full)`); a relative result refused as `rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)`; and a tested path read back unchanged before the fs call, through an array or object literal (`const items = [full]; fs.createReadStream(items[0])`, `{ value: full }.value`) or a local function that only returns its parameter (`forward(full)`, with plain parameters and never reassigned), or as one branch of `||`, `??` or `?:` whose other branch carries no request input (`fs.readFileSync(full || '/srv/data/x')`: the value is the tested path or a fixed one). Only the tested path itself counts: a path built from it after the test (`path.join(full, '..')`, `path.resolve(full, '..')`, `full + '/..'`, `` `${full}/..` ``, `[full, '..'].join('/')`, `p += '/..'`), or one passed through a decoder or any other call, still reports.

  </details>

- `@noctcore/eslint-plugin-security`: SARIF formatter fixes: ([#379](https://github.com/noctcore/eslint-plugins/pull/379))

  <details><summary>Details</summary>

  - Every result now names a rule. A problem ESLint reports with no rule id used to be written without `ruleId` and `ruleIndex`, which SARIF 2.1.0 does not allow a tool to do and code scanning cannot file. An unused `eslint-disable` or `eslint-enable` comment is now filed under `eslint/unused-disable-directive`, any other rule-less problem under `eslint/core`, and both are described in `tool.driver.rules`.
  - A folder named like a drive letter (`/repo/c:/x.js`) is written as `c%3A/x.js`. It used to be written as `c:/x.js`, which a URI parser reads as scheme `c`. Only the drive letter that starts an absolute Windows path keeps its colon.
  - Windows paths are compared with the working directory one segment at a time, without case for ASCII letters only. The old comparison lower-cased both paths and cut the file path at a length taken from the other string, so a name whose lower case has a different length (`İ`) could lose or gain a character in the URI. A folder name that differs from the working directory's by anything other than ASCII case (for example `ı` against `I`, which Windows keeps apart) is not treated as the same folder: the file gets an absolute URI, which still points at it.
  - A Windows extended-length path (`\\?\C:\repo\a.js`, `\\?\UNC\server\share\a.js`) is read as the path it names. It used to be written as `file://%3F/C%3A/repo/a.js`.
  - The README workflow uses `github/codeql-action/upload-sarif@v4`.

  </details>

- `@noctcore/eslint-plugin-three`: `instanced-mesh-needs-update` resolves `BatchedMesh` receivers more exactly, and the lazy-initialisation guards the frame-loop and render rules share read two more shapes. ([#377](https://github.com/noctcore/eslint-plugins/pull/377))

  <details><summary>Details</summary>

  No longer reported in `instanced-mesh-needs-update` (a `BatchedMesh` uploads by itself, so the fix in the message would throw):

  - a private field: `#mesh = new BatchedMesh()` with `this.#mesh.setMatrixAt()`;
  - a public field of a parent class declared in the same file (`class A extends B`, where `B` has `mesh = new BatchedMesh()` or writes `this.mesh = new BatchedMesh()`), at any depth, when the child class itself says nothing about the field;
  - a hook or factory named for the class, as the outermost call of the stored value, by exact name: `useBatchedMesh()` (the value), `useBatchedMeshRef()` (its `.current`), `createBatchedMesh()`, `makeBatchedMesh()` or `buildBatchedMesh()`;
  - a declaration typed as `BatchedMesh` itself (optionally `| null | undefined`): a variable, a parameter of a function around the loop, a class field, a constructor parameter property, and `RefObject<BatchedMesh>` / `MutableRefObject<BatchedMesh>` for `.current`. The type also speaks for values the rule cannot read (`const mesh: BatchedMesh = scene.getObjectByName('props')`);
  - a value cast to `BatchedMesh` where it is stored: `ref.current = scene.children[0] as BatchedMesh`.

  In each case every other declaration and write of the same variable or field must agree, and an `InstancedMesh` among them always wins, also over a type or a cast.

  Newly reported in `instanced-mesh-needs-update`, because the receiver is not known to be a `BatchedMesh`:

  - a declaration with two outcomes that do not agree: `flag ? new BatchedMesh() : new InstancedMesh()`, `useRef<BatchedMesh | InstancedMesh>()`;
  - the `InstancedMesh` property of an object literal that holds both (`meshes.swarm` in `{ props: new BatchedMesh(), swarm: new InstancedMesh() }`; `meshes.props` stays unreported), and any property of a literal with a spread;
  - a variable or field declared as a `BatchedMesh` and later written with an `InstancedMesh`, with a value the file says nothing about (`mesh = pool.pop()`), or by a write the rule cannot read (`[mesh] = pool`, `for (mesh of swarms)`, `mesh &&= next`);
  - a holder that is replaced or filled after the fact: `meshes = load()` for `meshes.props`, a computed key (`meshes[key] = ...`), `Object.assign(meshes, loaded)`, a direct alias such as `const holder = meshes`; and a holder that may already hold something else: `cached ?? { mesh: new BatchedMesh() }`, `state.mesh ??= new BatchedMesh()` on a holder the file cannot read;
  - state whose setter is used: `const [mesh, setMesh] = useState(() => new BatchedMesh())` with any use of `setMesh`;
  - a declaration that only mentions the class: in a string (`getObjectByName('BatchedMesh')`), in a callback (`find((c) => !(c instanceof BatchedMesh))`), in a call inside the arguments, or in a type that is not the class itself (`Exclude<AnyMesh, BatchedMesh>`);
  - a write whose mesh only looked handled: a variable of the same name built, returned or passed on in an inner block, or a nested class writing its own `this.mesh = new InstancedMesh()`. The "built here, returned or handed to a call" checks now follow the receiver's own variable or class.

  No longer reported in `no-allocation-in-frame-loop` and `no-resource-creation-in-render` (each is a once-only initialisation):

  - an assignment guarded by `typeof target === 'undefined'`, or after an early return on `typeof target !== 'undefined'`;
  - an assignment after an early return that sits in a bare block (`{ if (ref.current) return; } ref.current = new Vector3()`);
  - a private field guarded by its own name (`if (!this.#v) this.#v = new Vector3()`).

  No longer reported in `no-react-state-in-frame-loop`: a setter called after an early return that sits in a bare block (`{ if (done) return; } setDone(true)`), which is conditional like any other early return.

  Newly reported in `no-allocation-in-frame-loop` and `no-resource-creation-in-render`: a guarded initialisation whose target the same pass empties again after filling it (`if (v.current) return; v.current = new Vector3(); use(v.current); v.current = undefined;`, also `delete cache.v`, and `cache = {}` for `cache.v`). The guard does not make it once-only, so it allocates on every frame or render. Only a plain statement after the assignment counts, in its block or a block around it and before any `return`: an emptying under a branch (`if (!dragging) { start.current = null; return; }`), before the assignment or in a nested function runs on another pass and is not counted.

  No longer reported in `no-allocation-in-frame-loop`, `no-resource-creation-in-render` and `require-dispose`: `new X()` where a local class, variable or parameter named `X` (or a local `THREE`) shadows the three.js import at that point. The name is now resolved through scope to the import.

  </details>

- `@noctcore/eslint-plugin-security`: `no-shell-interpolation` no longer accepts a guard regex that admits `%`. ([#358](https://github.com/noctcore/eslint-plugins/pull/358))

  <details><summary>Details</summary>

  `no-shell-interpolation` no longer accepts a guard regex that admits `%`. On Windows, Node runs an `exec` command through `cmd.exe`, which expands `%VAR%` anywhere in a word before it reads `&` or `|`, so `` exec(`echo ${x}`) `` after `/^[\w%]+$/.test(x)` runs with `x = '%PATH%'` expanded. `!` and `^` (delayed expansion and the `cmd.exe` escape) were already refused.

  </details>

- `@noctcore/eslint-plugin-security`: `no-shell-interpolation` treats a leading `+` like a leading `-` at the start of a word: a guard regex that admits `+` must pin the first character to something else. ([#358](https://github.com/noctcore/eslint-plugins/pull/358))

  <details><summary>Details</summary>

  `no-shell-interpolation` treats a leading `+` like a leading `-` at the start of a word: a guard regex that admits `+` must pin the first character to something else. Some tools read `+` as an option prefix, so `` exec(`dig ${name} example.com`) `` after `/^[\w.+]+$/.test(name)` lets `name = '+short'` change the output (also `set +x`, `sort +1`, `more +/pattern`). A value glued to text before it (`--tag=${x}`) may still start with `+`.

  </details>

- `@noctcore/eslint-plugin-security`: `no-shell-interpolation` reads the args array of `spawn` / `spawnSync` / `execFile` / `execFileSync` when the options pass a `shell` value other than `false`. ([#358](https://github.com/noctcore/eslint-plugins/pull/358))

  <details><summary>Details</summary>

  `no-shell-interpolation` reads the args array of `spawn` / `spawnSync` / `execFile` / `execFileSync` when the options pass a `shell` value other than `false`. Node joins the program and the args with spaces into the command string the shell reads, so `spawn('ls', [req.query.dir], { shell: true })` (`dir = '; rm -rf ~'`) is now reported. Each element of an inline array is checked like an interpolated part, where it lands: `spawn('sudo', [tool], { shell: true })` needs `tool` proven as a program name, and `spawn('ls', [';', t], { shell: true })` runs `t` as one. An args value that is not an inline array (a binding, a call, a spread) is reported. Static args (`spawn('npm', ['install'], { shell: true })`) and the forms without a shell stay unreported.

  </details>

- `@noctcore/eslint-plugin-security`: `no-shell-interpolation` reads constant text written through a wrapper that keeps it (`String(';')`, `';' as string`, `';' satisfies string`, `const P = String('sudo')`) as text, and a constant reached through a `const` chain too deep to inline is read as the text its proof rests on. ([#358](https://github.com/noctcore/eslint-plugins/pull/358))

  <details><summary>Details</summary>

  `no-shell-interpolation` reads constant text written through a wrapper that keeps it (`String(';')`, `';' as string`, `';' satisfies string`, `const P = String('sudo')`) as text, and a constant reached through a `const` chain too deep to inline is read as the text its proof rests on. A separator or wrapper written that way now moves the words after it: `` exec(`ls ${String(";")} ${t}`) ``, `` exec(`${"sudo" as string} ${t}`) `` and `` exec(`${P} ${t}`) `` with `const P = String("sudo")` need `t` proven as a program name. A template behind `as` (`` `ls ${`-l ${t}` as string}` ``) is read as its parts instead of being reported whole.

  </details>

- `@noctcore/eslint-plugin-security`: `no-shell-interpolation` treats a program word that holds a shell parameter as a wrapper, so every value after it up to the next separator is a program word: `$SHELL -c ${t}`, `"$SHELL" -c "${t}"`, `W=sudo; $W ${t}`, `${SUDO:-sudo} ${t}` and bash's `$'env' ${t}` now need `t` proven by a literal allowlist or a constant, not a regex. ([#358](https://github.com/noctcore/eslint-plugins/pull/358))

- `@noctcore/eslint-plugin-security`: `no-shell-interpolation` reads a value glued right after a `/` (`` `rm -rf /srv/${x}` ``) as a path segment more strictly. ([#358](https://github.com/noctcore/eslint-plugins/pull/358))

  <details><summary>Details</summary>

  `no-shell-interpolation` reads a value glued right after a `/` (`` `rm -rf /srv/${x}` ``) as a path segment more strictly. Its guard regex must refuse `/` as well as `''`, `.` and `..`, and may admit `/` only when it admits no `.` and cannot start with `/`: `/^[a-z./]+[a-z]$/` (`x = '../../etc'`) and `/^[a-z]+(\/\.\.)?$/` (`x = 'a/..'`) no longer count, and neither does `/^[a-z/]+$/` (`x = '/'` removes `/srv`). The segment is also read through quotes (`` `/srv/"${x}"` ``, `` `'/srv/'${x}` ``), and a value glued right after another value (`/srv/${a}${b}`) must pass both as a path segment and as the start of a word.

  </details>

- `@noctcore/eslint-plugin-security`: `no-shell-interpolation` counts the backslashes before the `>` or `<` in front of an `&`. ([#358](https://github.com/noctcore/eslint-plugins/pull/358))

  <details><summary>Details</summary>

  `no-shell-interpolation` counts the backslashes before the `>` or `<` in front of an `&`. An escaped `\>` does not make `>&` a redirect, so `` exec(`echo \>&${t}`) `` (the shell runs `echo` in the background, then `t` as a program) now needs `t` proven as a program name, not just by a regex. An even run of backslashes (`\\>&${t}`) leaves the redirect as it was.

  </details>

- `@noctcore/eslint-plugin-security`: `no-shell-interpolation` reads a bash assignment before the program as one word through spaces inside its subscript brackets or quotes, and through nested brackets: `A[ 0 ]=x ${t}`, `A["x y"]=1 ${t}`, `A[a[0]]=x ${t}` and `A="x y" ${t}` run `t` as the program, so `t` now needs a program-name proof (a literal allowlist or a constant), not just a regex. ([#358](https://github.com/noctcore/eslint-plugins/pull/358))

- `@noctcore/eslint-plugin-security`: `no-shell-interpolation` reads a value proven by literals (an `includes` / `has` / `indexOf` allowlist, a `===` / `!==` comparison, a literal schema set, a constant reached through bindings) as the shell text it can hold, the way it already read in-file `const` strings. ([#358](https://github.com/noctcore/eslint-plugins/pull/358))

  <details><summary>Details</summary>

  `no-shell-interpolation` reads a value proven by literals (an `includes` / `has` / `indexOf` allowlist, a `===` / `!==` comparison, a literal schema set, a constant reached through bindings) as the shell text it can hold, the way it already read in-file `const` strings. The command is read once for each text, and every reading must hold. So `` execSync(`A${e}1 ${t}`) `` after `if (e !== '=') return` (an assignment, then `t` as the program), `` execSync(`${kv} ${t}`) `` with `kv` in `['A=1']`, `` exec(`${p} ${t}`) `` with `p` in `['sudo', 'ls']`, `` exec(`ls ${s} ${t}`) `` with `s` in `[';', '&&']`, and `` exec(`rm -rf ${base}${x}`) `` with `base` in `['/srv/', '/tmp/']` (`x` is then a path segment) now need `t` or `x` proven for where it really lands. An allowlist of plain names (`['ls', 'date']`, `['git', 'hg']` behind `/usr/bin/`) reads as before.

  A value proven in a way that does not show its text, a `process.env` value under `trustEnvironment`, may hold a separator or a wrapper: every value after it up to the next separator is now read as a program word, so `` exec(`${process.env.TOOL} ${t}`) `` and `` exec(`git -C ${process.env.REPO_DIR} log ${t}`) `` need `t` proven by a literal allowlist or a constant. A command with more than 64 readings treats its allowlisted values the same way.

  </details>

- `@noctcore/eslint-plugin-security`: `no-user-controlled-redirect` reads more `Location` sinks. ([#362](https://github.com/noctcore/eslint-plugins/pull/362))

  <details><summary>Details</summary>

  `no-user-controlled-redirect` reads more `Location` sinks. A conditional or logical headers holder (`res.writeHead(302, ok ? { Location: next } : {})`, `const hd = ok && { Location: next }`) is read in each branch. `r.headers.set('Location', next)` and `r.headers.append(...)` on a Fetch response (`new Response(...)`, `new NextResponse(...)`, `NextResponse.next()`, `Response.json(...)`, or a receiver in `responseObjects`) are now reported, also after `const h = r.headers` or `const { headers } = r`, matching a `new Headers()` holder passed into `new Response`. Also read: alias writes (`const a = hd; a.Location = next`, also for a `Map` or `Headers`), `Reflect.set`, `Object.defineProperty` with a `value` or a `get`, index writes of a pair (`hd[0] = ['Location', next]`), `Object.fromEntries`, a `get Location()` getter, a quoted or computed `headers` key in a `Response` init, the init of `Response.json` / `NextResponse.json`, `res.writeHead(302, { Location: next }, undefined)`, and a header name joined from fixed pieces (`'Loc' + 'ation'`).

  </details>

- `@noctcore/eslint-plugin-security`: `no-user-controlled-redirect` reads the location of SvelteKit's `redirect(status, location)`. ([#362](https://github.com/noctcore/eslint-plugins/pull/362))

  <details><summary>Details</summary>

  `no-user-controlled-redirect` reads the location of SvelteKit's `redirect(status, location)`. The default `redirect` sink read argument 0, so `redirect(302, next)` checked the status code and stayed silent. A call whose argument 0 is a number literal, or a `redirect` imported from `@sveltejs/kit` (also under another name or through `import * as kit`), is now read at argument 1. The one-argument `redirect(url)` of Next.js and Remix is read at argument 0 as before.

  </details>

- `@noctcore/eslint-plugin-security`: `no-user-controlled-redirect` and `no-user-controlled-fetch-url` no longer count a relative prefix made only of scheme characters as a fixed origin. ([#362](https://github.com/noctcore/eslint-plugins/pull/362))

  <details><summary>Details</summary>

  `no-user-controlled-redirect` and `no-user-controlled-fetch-url` no longer count a relative prefix made only of scheme characters as a fixed origin. The runtime part after it can finish it into a scheme, so `` res.redirect(`h${x}`) `` (`x = 'ttps://evil.com'`) and `` fetch(`java${x}`) `` (`x = 'script:alert(1)'`) are now reported. A prefix that holds a `/`, `?` or `#` (`` `home/${x}` ``, `` `page.html?${x}` ``) still pins the origin.

  </details>

- `@noctcore/eslint-plugin-security`: `no-user-controlled-redirect` and `no-user-controlled-fetch-url` no longer count a host regex that ends in a common public suffix as an allowlist. ([#364](https://github.com/noctcore/eslint-plugins/pull/364))

  <details><summary>Details</summary>

  `no-user-controlled-redirect` and `no-user-controlled-fetch-url` no longer count a host regex that ends in a common public suffix as an allowlist. Anyone can register a name under `vercel.app`, `github.io`, `netlify.app`, `pages.dev`, `co.uk` and similar suffixes, so `/^[a-z0-9-]+\.vercel\.app$/.test(new URL(next).hostname)` lets `evil.vercel.app` through. Such a regex now counts only with one more literal label before the suffix (`^[a-z0-9-]+\.myapp\.vercel\.app$`). The suffixes come from a short built-in list, which also covers hosting suffixes with a varying label such as `s3.amazonaws.com`, `s3.<region>.amazonaws.com` and `<region>.compute.amazonaws.com`. A project spreading `recommended` can see new errors where a preview-deploy allowlist matches any name under a shared hosting domain.

  </details>

- `@noctcore/eslint-plugin-security`: `no-user-controlled-fetch-url` now reports more ways to move a request: options after the URL that the requester supplies (`https.get(url, req.body)`) or that `Object.assign` builds from a source the rule cannot read, each branch of a conditional options object, a `__proto__` the rule cannot read (it supplies every key the object does not set), a hook such as `agent` held by a `const` that is not author-written, the axios form methods (`postForm`, `putForm`, `patchForm`), every write to `axios.defaults` (a computed key, `Object.assign(axios.defaults, ...)`, replacing it whole, keys such as `proxy`), and undici's `new Client(origin)` and `new Pool(origin)`. ([#364](https://github.com/noctcore/eslint-plugins/pull/364))

  <details><summary>Details</summary>

  `no-user-controlled-fetch-url` now reports more ways to move a request: options after the URL that the requester supplies (`https.get(url, req.body)`) or that `Object.assign` builds from a source the rule cannot read, each branch of a conditional options object, a `__proto__` the rule cannot read (it supplies every key the object does not set), a hook such as `agent` held by a `const` that is not author-written, the axios form methods (`postForm`, `putForm`, `patchForm`), every write to `axios.defaults` (a computed key, `Object.assign(axios.defaults, ...)`, replacing it whole, keys such as `proxy`), and undici's `new Client(origin)` and `new Pool(origin)`. Two hook shapes it reported before are now read as author-written, since the value is exact: an agent assigned to a `let` later (`let a; a = new Agent()`) and an agent handed to a single-parameter callback (`[new Agent()].forEach((agent) => https.get({ agent, ... }))`). One `Object.assign` shape is read as unchanged rather than reported: a fresh copy (`Object.assign({}, opts)`) passed straight into a call the rule reads (`https.get(url, Object.assign({}, opts))`), since no binding holds the copy and nothing can reach the nested values it shares with `opts`.

  </details>

- `@noctcore/eslint-plugin-security`: `no-user-controlled-fetch-url` no longer reads an exported `const` options object as fixed, since an importing module can change it (`as const` freezes only the type), and now sees `axios` and an `axios.create(...)` instance behind a type wrapper or an alias (`(axios as any).get(url)`, `const ax = axios`). ([#364](https://github.com/noctcore/eslint-plugins/pull/364))

- `@noctcore/eslint-plugin-security`: `require-path-containment` reports more path-traversal shapes: ([#366](https://github.com/noctcore/eslint-plugins/pull/366))

  <details><summary>Details</summary>

  - A `sendFile` / `download` root that confines nothing is not a root, and the served path is checked instead: `'/'`, `''`, `null`, `path.sep`, the working directory or `/` written another way (`'.'`, `'.//'`, `'/.'`, `process.cwd()`, `path.resolve()`, `path.resolve('.')`, `path.join(process.cwd())`), or an environment value that may be unset or empty (`process.env.FILES`, `process.env.FILES ?? '/srv'`; `process.env.FILES || '/srv'` counts as a root). A spread after the root (`{ root: BASE, ...req.body.opts }`) or a spread options object with no `root` (Fastify `reply.sendFile('a.txt', { ...req.query })`) is checked as a root, and so is a later key that sets `root` again (``{ root: '/srv', [`root`]: req.query.r }``).
  - Before a call that acts on a directory (`rm`, `rmdir`, `readdir`, `opendir`, `cp`, `rename`, `chmod`, `chown`, `symlink`, fs-extra `remove`, `emptyDir`, `copy`, `move`), a `path.basename` result must be refused as `''` as well as `.` and `..`: `basename('/')` is `''` and `join(BASE, '')` is `BASE`, so `rmSync(join(BASE, name), { recursive: true })` deleted the whole base.
  - `fs-extra` and `fs-extra/esm` are fs modules, with their own path functions (`outputFile`, `readJson`, `remove`, `emptyDir`, `copy`, `move` and the rest), and a nested destructure `const { promises: { readFile } } = require('fs')` is followed.
  - A helper with a destructured parameter (`function load({ name })`, `([name])`, by key for an object literal argument) or held in a `let` that is never reassigned is followed like one in a `const`.
  - A method keeps a checked value's proof only when the value is its receiver (`name.toLowerCase()`) or it is `join` / `concat` on a literal (`[name, 'txt'].join('.')`): `qs.join(name)`, `lib.concat(name)` and `x.toString(name)` are new text. `String`, `encodeURI` and `encodeURIComponent` keep it only when they are the globals, not a local binding of that name. `new URL` and `fileURLToPath` are listed as decoders.
  - An fs call that takes its path through a spread is read by position: `writeFile(...[dest], data)` checks `dest`. After a spread of unknown length every later argument may sit at a path position, so each is checked (`readFile(...args, name)`, `copyFile(...a, dest)`).

  Reports removed: `writeFile(...[dest], data)` used to check `data` as the path, so request data written to a fixed path was reported; it is not now. These request-taint changes also apply to `no-user-controlled-fetch-url`, which shares them: a check on a URL part now holds through a local function that only returns its parameter (plain parameters, never reassigned; fewer reports), and no longer holds through `qs.join(part)`-style methods or a local `String` (more reports).

  </details>

- `@noctcore/eslint-plugin-security`: `no-unescaped-html-response` now reports sanitizers weakened by shared config or by options it used to miss. ([#368](https://github.com/noctcore/eslint-plugins/pull/368))

  <details><summary>Details</summary>

  `no-unescaped-html-response` now reports sanitizers weakened by shared config or by options it used to miss. A `setConfig` on the default export of `dompurify` or `isomorphic-dompurify` (also through a `const` alias, the named `setConfig` export, and `.call` or `.apply` on either) whose config fails the checks or cannot be read makes every `sanitize` of that module untrusted in the file, the named `sanitize` export included; so does handing that module binding to a call or writing one of its members. A write to `sanitizeHtml.defaults` or `xss.whiteList` (assignment, `push`, `Object.assign`, a changed `const` alias, or the module handed to a call) makes every call of that module untrusted. DOMPurify `ADD_URI_SAFE_ATTR` with a URL attribute, `ADD_DATA_URI_TAGS` with a tag other than `img`, `audio`, `video`, `source`, `image` or `track`, a `NAMESPACE` other than XHTML and a `PARSER_MEDIA_TYPE` other than `text/html` count as unsafe, as do a sanitize-html attribute glob that matches `on*` or `srcdoc` (`o*`, `s*`), a `data:` scheme in `allowedSchemesByTag` for a tag other than those media tags, and a `data:` scheme in `allowedSchemes` with `iframe` or `frame` allowed.

  `renderToString` and `renderToStaticMarkup` count as safe only when the rendered element, read with every component, element and object it names in the file, sets no `dangerouslySetInnerHTML` whose `__html` is unsafe as element text. A body that is only a render (`res.send(renderToString(<Page />))`, `ctx.body = renderToString(...)`) is read as markup too, with no author tag around it.

  `ejs.render` now reads its options: a literal third argument (or a `const` holding one), or the data object when there is none. Replacing `escape` or `escapeFunction` makes `<%=` raw, and `delimiter`, `openDelimiter`, `closeDelimiter` and `localsName` change how the template is read. Options that cannot be read in full (a spread or computed key included, in the data too when there is no options argument), or a file that writes a setting on `ejs` or hands it to a call, make every value in the data object count as raw element text.

  A configured `sanitizers` entry stops counting once the file may change it: a write to the name other than its declaration (`let utils = require('./utils'); utils = ...`), to a member on the way to the callee (`utils.escapeHtml = ...`, `utils[k] = ...`, also as a destructuring target: `[utils.escapeHtml] = ...`, `({ x: utils.escapeHtml } = ...)`), or `Object.assign` / `Object.defineProperty` / `Reflect.set` on one of them; the same through an alias (`const u = utils; u.escapeHtml = ...`) or, for a name the file does not declare, through the global object (`globalThis.utils = ...`); or the object handed on to a call (`patch(utils)`; `Object.*` and `Reflect.*` reads aside, except for a deeper callee such as `utils.html.escape`, whose `utils.html` a shallow copy or `Object.values` shares), a property, a return or an export. Not followed: an alias of the global object (`const g = globalThis; g.utils = ...`), and `Reflect.apply` or another `Object.*` / `Reflect.*` method that calls a function with the object as `this`. A reassigned `require` of an escaping module (`let esc = require('escape-html'); esc = ...`) no longer counts as that module.

  Report removed: an EJS `<%-` output is no longer reported when the options (or the data, with no options argument) set another `delimiter`, `openDelimiter` or `closeDelimiter`, since EJS does not read it as a tag then.

  </details>

- `@noctcore/eslint-plugin-security`: `no-unescaped-html-response` reads markup it used to skip. ([#368](https://github.com/noctcore/eslint-plugins/pull/368))

  <details><summary>Details</summary>

  `no-unescaped-html-response` reads markup it used to skip. A constant template filled by `.replace` / `.replaceAll` at a string or plain regex placeholder is read with the value in place when `.replace` writes it as it is (a replacer function of the file, a constant without `$`, a number, `encodeURIComponent` output); any other replacement may apply `$` patterns that copy author text into its place, so it must be safe in a tag (an escaped value reports with a message that names the `$` patterns and suggests a replacer function), and a later replacement is also judged where an earlier value may hold its placeholder. `.concat`, array accumulators (`rows.push(row)` then `rows.join('')`), every `return` of a `.map` callback or an in-file helper, and helper parameters (only while the helper does not write them) are read too.

  A call or template tag from elsewhere (``layout(`<h1>${q}</h1>`)``, `dedent`, the common-tags `html` tag, a decoder) or a string method called on markup (`.slice`, `.padStart`, `.split`, `.trim`, a `.replace` that is not a placeholder fill) stays an opaque value, as before, but the markup it is given is now read where it stands, so an unsafe value in it is reported even with no author tag around the call, and every other value it is given must be safe in a tag. The call itself is reported where it lands when nothing inside it is. A string method called on markup counts as markup with no author tag around it.

  New sinks: the return value of a Nest route handler (`@Get`, `@Post`, ..., also `@common.Get()` on a namespace import) without a non-HTML `Content-Type` header, `@Render`, `@Redirect`, `@Sse` or `@Res()`, since the Express platform sends a returned string as `text/html` (also reported on Fastify, which the rule cannot tell apart); the return value of a Fastify async handler once `reply.type('text/html')` is set; `new Response` whose headers are a `const` object or a `Headers` instance with `.set` / `.append`; a Koa body that starts with `<` on any branch of `?:`, `||` or `??`; and a write after `res.removeHeader('Content-Type')` or `ctx.remove('Content-Type')`.

  The tokenizer now ends a comment at `<!-->`, `<!--->` and `--!>`, decodes character references before reading a URL scheme (`&#106;avascript:`, `javascript&colon;`) and reads it past any run of spaces, tabs and newlines (a URL start it cannot shorten below 256 characters counts as a script URL), counts a `data:` URL in an `iframe`, `frame` or `embed` `src` or an `object` `data` as code, and reads a URL in a meta refresh `content` (after an `http-equiv="refresh"`) and in SVG `animate` / `set` `to`, `from`, `by` and `values`. EJS `<%- locals["bio"] %>` and nunjucks `{% set b = bio | safe %}{{ b }}` are looked up like plain paths.

  Reports removed: an array accumulator's `join`, and a `.map` callback or helper with several returns, are no longer reported as a whole when the markup they hold or return is safe (`rows.push('<li>' + escapeHtml(r.name) + '</li>')` then `'<ul>' + rows.join('') + '</ul>'` used to report the `join` call). When that markup is unsafe, the report moves from the whole call to the value inside it. The same goes for an opaque call: an unsafe value in the markup it is given, or another value it is given that may land anywhere, is reported instead of the call. Also, a value after `<!-->`, `<!--->` or `--!>` is judged as element text, where it is, rather than as comment text.

  </details>

- `@noctcore/eslint-plugin-security`: `no-unescaped-html-response` reads more of what decides a value's place in a script. ([#368](https://github.com/noctcore/eslint-plugins/pull/368))

  <details><summary>Details</summary>

  `no-unescaped-html-response` reads more of what decides a value's place in a script. In-file `const` text with no tag in it is now read as author text, so a quote in `const OPEN = "JSON.parse('"` opens a string before a serialized value. The script lexer ends a word at a comment (`1// n` then `typeof /'/`), reads a spread `...` as an operator and the dot of `1.` as part of the number, never takes a private name (`this.#in`) or a name with a `\u` escape for a keyword, reads every identifier character (combining marks, ZWNJ, `·`), and knows `default` and `extends` as words a regex may follow. The HTML escape states of a script are followed: after `<!--<script>`, a `</script>` no longer ends the element.

  A dotted `sanitizers` entry (`utils.escapeHtml`) is now trusted by the binding it starts from, as bare entries are: only when imported, `require`d or not declared in the file. An object, class or parameter of the file proves nothing. A helper that returns a parameter it also writes no longer counts as returning the argument.

  Report removed: a `<script>` whose first `type` attribute is a literal JSON or plain text type (`application/json`, `application/ld+json` and other `+json` types, `text/json`, `text/plain`) is a data block no script runs. Its content is judged like `<textarea>` content, so serialize-javascript output inside a quote there, and escaper output in markup there (``<script type="text/plain"><p>${escapeHtml(q)}</p></script>``), are no longer reported; JSON.stringify output, which can write `</script>`, still is. Every other type stays script, including `text/babel`, `text/x-template`, a type with parameters (`text/javascript; charset=utf-8`) and a type written with a character reference (`text&#47;javascript`).

  Reports removed: a `/` that the lexer now reads as division no longer makes it stop reading the script, so a serialized value inside a string after it is no longer reported: after the dot of a number (`1./'/`), after a private name (`this.#in /'/`), and after a name holding `·`, a combining mark or ZWNJ (`a· /'/`, or `typeof` with a ZWNJ after it). A serialized value that in-file `const` text puts back in code position (`const C = "'"` then `` `<script>var s = '${C}; var t = ${serialize(q)}</script>` ``) is no longer reported either.

  </details>

- `@noctcore/eslint-plugin-security`: A check now counts when it is made on a value that holds the checked one, when its result passes through a helper or a callback, and when a checked URL object is read by destructuring. ([#391](https://github.com/noctcore/eslint-plugins/pull/391))

  <details><summary>Details</summary>

  A check now counts when it is made on a value that holds the checked one, when its result passes through a helper or a callback, and when a checked URL object is read by destructuring. The readings live in the shared guard module, so they hold for `no-user-controlled-redirect`, `no-user-controlled-fetch-url`, `no-shell-interpolation`, `require-path-containment` and `no-unescaped-html-response` alike.

  Reports removed (each of these was reported before and is now read as checked):

  - **A check on a carrier of the value.** `const relay = next; if (!LOCAL.test(relay)) return; res.redirect(next)`, and the same with `forward(next)` for a local function that returns its parameter unchanged, an entry of a `const` object or array literal that is only read (`{ value: next }.value`, `[next][0]`), a `const` destructuring of such a literal, the one element an inline callback receives (`[next].forEach((relay) => ...)`), and `String(relay)`. This holds for every check that names the checked binding (`includes`, `has`, `===`, `indexOf`, a regex test, `startsWith`, and the `.`, `..` and empty-name refusals of the path rule after `path.basename`). It counts only when no binding on the way is ever written after its declaration and the checked binding is not a `var` (a move written above a `var`'s initializer reads `undefined`). A `let` that is written again, a reassigned parameter, a helper that returns another parameter or changes the value, a holder that is written, a key computed at run time, a destructuring default and a chain longer than eight moves keep the report.
  - **A check result through a helper or a callback.** `forward(ok) ? next : '/'` and `if (!forward(ok)) return`, where `ok` is a `const` holding the check and `forward` returns its parameter unchanged; and a result that reaches the sink inside a callback run where it is passed, `[ok].forEach((relay) => { res.redirect(relay ? next : '/'); })` or `Promise.resolve(ok).then((relay) => ...)`, with one parameter and not `async`. Inside the callback this counts only for a checked binding that is never written or changed after its declaration.
  - **A checked URL object read by destructuring.** `const { href } = u; res.redirect(href)` (or `fetch(href)`) for a URL object whose host passed an allowlist, and `const { pathname, search } = u; res.redirect(pathname + search)` for one compared to a literal origin with `//` paths refused. The key must be fixed and have no default value.
  - **A URL object destructured into string fields after its check.** `const { protocol } = u; fetch(u)` is no longer taken as a change to `u`, when `u` is only ever given `new URL(...)` and the pattern binds nothing but `href`, `origin`, `protocol`, `username`, `password`, `host`, `hostname`, `port`, `pathname`, `search` or `hash` to plain names. A pattern with `searchParams`, a rest element or a default value still counts as a change.

  New reports (these were silent and unchecked):

  - text read from a URL object before the object was changed and then checked: `const h = u.href; u.host = 'app.example.com'; if (!HOSTS.has(u.hostname)) return; res.redirect(h)`, and `const p = u.pathname; u.pathname = '/'` before an origin check. The check judged the changed URL, not the text that was read. A change to the URL after its text was read into a binding now cancels the check, wherever it sits.

  Still reported: a check whose result reaches the sink inside an `async` callback, a callback with more than one parameter or one passed by name; a result read inside a callback without being handed to it as its one parameter (`[1].forEach((v) => { if (!ok) return; ... })`, or a holder of the result read there); a check on a method result of a holder entry (`holder.value.startsWith('/')`); a spread in the test (`LOCAL.test(...[next])`); and, inside a callback, a check on a `let` that is assigned after its declaration.

  </details>

- `@noctcore/eslint-plugin-security`: `require-path-containment` follows request input through more shapes. All of these are new reports; none is removed. ([#385](https://github.com/noctcore/eslint-plugins/pull/385))

  <details><summary>Details</summary>

  - The join check reads a request value through destructuring (`const { name } = req.params`, `const { params: { name } } = req`, a default, a rest element, an array pattern, the one pattern assignment `({ name } = req.params)`), through a member of a binding that holds a request value (`const q = req.query; q.name`), through a member of a spread copy (`const copy = { ...req.params }; copy.name`) and through a `let` or `var` that is never written again. Such a value is reported at the join (`unguardedPathJoin`) and still at the fs call the joined path reaches (`unguardedFsPath`) when the two are separate statements, so one flow can give two reports; a join written inside the fs call (`fs.readFileSync(path.join(dir, name))`) or inside the argument of a helper that passes it to one (`load(path.join(dir, name))`) is reported once, by the fs or helper check, as before; a `req.*` member passed straight into the join is reported once, at the join, as before.
  - A callback's element parameter is followed back to the array the callback is handed to: `req.body.names.forEach((n) => fs.unlinkSync(path.join(dir, n)))`, and the same for `map`, `flatMap`, `filter`, `find`, `findLast`, `findIndex`, `findLastIndex`, `some`, `every`, both parameters of a `sort` / `toSorted` comparator, the accumulator and the element of `reduce` / `reduceRight`, the parameter that receives the array itself (`(n, i, all) => all[i]`), a rest parameter over these (`(...args) => args[0]`), and the value of `promise.then((value) => ...)`. Not followed: the index, a value read off `arguments`, the second handler of `then`. An element of an array literal written in place is that element as it is, so a path checked before `[full, other].forEach(...)` stays checked inside the callback; an element of anything else (a binding that holds an array, the result of another array method) carries what that value carries, like the binding of `for...of`, so `[full].map((v) => v + '/..').forEach((u) => fs.readdirSync(u))` is reported even when `full` was tested.
  - A helper is found when it is called another way: under another name (`const read = load`), written in place and called, through `call`, `apply` and `bind` (bound arguments in front), with spread arguments (after a spread of unknown length every later argument is checked), passed by name to an array method or to `then` (`names.forEach(load)`), as a function property of an object literal held in a `const` (`files.load(x)`), as a static method (`Files.load(x)`) and as a method of the class around the call (`this.load(x)`).
  - A helper that hands its parameter on to another local function that passes it to an fs path is followed, through as many local functions as the file has; functions that call each other are read again until nothing new is found, and a helper is followed through any number of other names. A check before the value moves on ends the chain.

  Known false alarms that come with the callback reading: a checked path read off a rest parameter (`[full].forEach((...args) => fs.unlinkSync(args[0]))`) is reported, since a rest parameter is read as a part of the array and not as the element itself. Also an array filtered against an allowlist before it is walked (`names.filter((n) => ALLOWED.includes(n)).forEach(...)`) and a checked path kept in an array that is held in a binding (`const files = [full]; files.forEach(...)`) are reported, as the matching `for...of` loops already were. Check the value inside the callback. Still not followed: a method of another object (`new Files().load(x)`, an injected service), a helper that takes the callback it runs, a value stored in a `Map` or on `res.locals`, and anything in another module.

  `no-user-controlled-fetch-url` shares the request-taint module and is unchanged: the callback reading is switched on by the path rule alone.

  </details>

- `@noctcore/eslint-plugin-security`: Fewer false alarms where a checked or escaped value is only moved by a `const` destructuring. Two kinds of report go away, and nothing else changes: ([#388](https://github.com/noctcore/eslint-plugins/pull/388))

  <details><summary>Details</summary>

  - `no-unescaped-html-response` reads a count bound by a `const` destructuring as a number when the file shows the value destructured to be an array, a string, a `Map` or a `Set`: `const { length } = rows.filter(Boolean)`, `const { size: n } = new Set(ids)`. The binding must sit at the top of the pattern and have no default value, and the source must be an array, string or template literal, `Array.from(...)`, `Array.of(...)`, `new Array(...)`, the result of `.map(...)`, `.filter(...)` or `.split(...)`, `new Map(...)` / `new Set(...)`, or a `const` declared once and bound to one of these. Every other source stays reported, because an object the request fills can hold a string under `length` or `size`: a parameter, a member (`const { size } = req.body`, `ctx.request.body`), any other call or awaited value (`const { length } = await load()`, `JSON.parse(x)`), `||` / `??` / `?:`, an import, a `let`. A type annotation or a cast is not proof (`const tags: string[] = req.body.tags`): only the initializer counts.
  - Every rule that follows a value through a `const` object or array literal (`no-unescaped-html-response`, `require-sanitized-html`, `no-shell-interpolation`, `no-user-controlled-fetch-url`, `no-user-controlled-redirect`, `require-path-containment`, `auth-cookie-flags`) now counts a `const` destructuring declaration of fixed keys as a read of that literal. `const safe = { name: escapeHtml(q) }; const { name } = safe;` leaves `safe` trusted and `name` escaped, and `const C = { httpOnly: true, secure: true, sameSite: 'lax' }; const { secure } = C;` leaves `C` readable as cookie flags. Before, any destructuring of the holder ended its trust, so every value read from it was reported. The pattern must only name fixed keys the literal holds, with no default value, no rest element, no computed key and no `__proto__`, `constructor` or `prototype`; a name it binds to a nested object or array of the literal is held to the same rule as the holder (read by fixed keys only, never written, never handed to a call, not exported), and a regex bound to a name ends the trust. Everything else about a holder is unchanged: a write anywhere in the file, a call given the holder, an export, a method or getter in it, or an `eval` that can reach it still ends the trust, and a moved value is still judged for the place it lands in.

  </details>

- `@noctcore/eslint-plugin-security`: `no-shell-interpolation` reads a command wherever it reaches `exec`, a runner with a `shell` option, a shell program or a local runner, the way it already did for `sh -c`: through a `const` (`const cmd = `cat ${file}`; execSync(cmd)`), a holder, an element, destructuring, a local identity function, a callback or `Promise.resolve(cmd).then(...)`; in each branch of a `?:`, `||`, `&&` or `??`; and in every value written to a `let`, a `var` or a parameter (`let cmd = 'git log'; if (author) cmd += ` --author=${author}``). ([#382](https://github.com/noctcore/eslint-plugins/pull/382))

  <details><summary>Details</summary>

  `no-shell-interpolation` reads a command wherever it reaches `exec`, a runner with a `shell` option, a shell program or a local runner, the way it already did for `sh -c`: through a `const` (`const cmd = `cat ${file}`; execSync(cmd)`), a holder, an element, destructuring, a local identity function, a callback or `Promise.resolve(cmd).then(...)`; in each branch of a `?:`, `||`, `&&` or `??`; and in every value written to a `let`, a `var` or a parameter (`let cmd = 'git log'; if (author) cmd += ` --author=${author}``). A member of `require('child_process')` is a runner (`require('child_process').exec(cmd)`, `promisify(require('child_process').exec)`), and `quote([...])` from shell-quote as the whole command is read as built text. These are new reports. Text written to a binding more than once must be proven where it is written, and text added with `+=` or built from the binding itself only by a literal allowlist or a constant, since the text before it is not known there. Every value written to such a binding is read at every call, except a write that can only run after the call read it: later in the text, to a `let`, a `const` or a parameter that no closure uses, with no loop around both (`let cmd = 'ps'; exec(cmd); cmd = `cat ${file}`;` reports nothing for the first call). Past eight branches or bindings a value is read as it stands, which reports unless it is fixed text in every branch or proven itself.

  One kind of report goes away, on `sh -c` only (the other runners did not read a held command before). A command that reached the call along an exact move, with nothing read after it, is now also proven where its text was built, because a string does not change after it is built: `if (!/^[a-z.]+$/.test(d)) return; const cmd = `dig ${d}`; later(() => spawn('sh', ['-c', cmd]))` was reported, since the check sits outside the callback, and is quiet now. The same holds for the parameter of a `.then` callback on `Promise.resolve(cmd)`, which is followed as an exact move for built text also when the callback is `async`, under these conditions: the callback is an arrow or a function expression without a name, written in place as the only argument of `.then`, not a generator, with exactly that one plain parameter, which it never writes, and (unless it is an arrow) no mention of `arguments`; and the file leaves the global `Promise` as it is (every use of the name calls a member by a fixed name, is `new Promise(...)` or is a type; no string mentions it; the file names no way to a prototype, so no `prototype`, `__proto__`, `getPrototypeOf` or `setPrototypeOf`, and does not read the `constructor` member of any value; and the file does not name `globalThis`, `global`, `window`, `self`, `eval`, `Function` or `createRequire`, use a loose `this`, use `module` for anything but `module.exports`, or load a module by a runtime name). A named callback (it can call itself or be handed on), a second parameter, a second argument to `.then`, `Promise.resolve = f`, a `let` written again, a check after the text was built in another function, a write to the checked binding in between and text read after the command (`cmd /c` words) keep the report.

  </details>

- `@noctcore/eslint-plugin-security`: `no-shell-interpolation` treats a function in the file that hands its parameter to a shell as a runner: a function declaration that is never reassigned, or a `const` arrow or function expression, whose plain, never written parameter is the whole command of a runner call in its body (`const sh = (cmd) => execSync(cmd)`, also inside a `new Promise` callback or through an exact move such as `const c = cmd; execSync(c)`) or a word of it that runs as a program (`` execAsync(`powershell.exe -Command "${cmd}"`) ``). ([#382](https://github.com/noctcore/eslint-plugins/pull/382))

  <details><summary>Details</summary>

  `no-shell-interpolation` treats a function in the file that hands its parameter to a shell as a runner: a function declaration that is never reassigned, or a `const` arrow or function expression, whose plain, never written parameter is the whole command of a runner call in its body (`const sh = (cmd) => execSync(cmd)`, also inside a `new Promise` callback or through an exact move such as `const c = cmd; execSync(c)`) or a word of it that runs as a program (`` execAsync(`powershell.exe -Command "${cmd}"`) ``). A call that passes such a function text built from runtime parts is reported like `exec` (``sh(`git describe ${ref}`)``), unless the parts are proven. Only one level is followed, methods and functions kept in objects are not, and a runner in another module still needs `extraCallees`.

  </details>

- `@noctcore/eslint-plugin-security`: `no-shell-interpolation` reads PowerShell and more of `cmd.exe`. ([#382](https://github.com/noctcore/eslint-plugins/pull/382))

  <details><summary>Details</summary>

  `no-shell-interpolation` reads PowerShell and more of `cmd.exe`. As the program of `spawn` / `execFile` without a shell option, `powershell` and `pwsh` are read with `-Command` (cut short down to `-c`, with `-` or `/`, in any case; every word after it is command text) and `-CommandWithArgs` (the next word only), and a Windows program is also matched by the last part of a backslash path (`C:\Windows\System32\cmd.exe`). A spread after `cmd /c` or `-Command` is runtime text (`execFileSync('cmd.exe', ['/c', npmPath, ...args])`). Inside a command string, `powershell` and `pwsh` are wrappers, and so is `cmd` once it is given `/c` or `/k`: the words after them run as a command, so no regex proves a value there (``exec(`cmd /c ${tool}`)`` with a regex-checked `tool` is now reported). PowerShell without `-Command` and `-EncodedCommand` are not read.

  </details>

- `@noctcore/eslint-plugin-security`: `no-user-controlled-redirect` reads two more shapes of a redirect on a response object, both silent before: ([#391](https://github.com/noctcore/eslint-plugins/pull/391))

  <details><summary>Details</summary>

  - **The target named first.** A callee read by its last argument (`res.redirect`, `response.redirect`, or a configured callee with `urlArgument: 'last'`) reads its first argument instead when the last one is a number or boolean literal and the first is not a number literal: `res.redirect(req.query.next, 302)` and `response.redirect(request.input('next'), true, 301)`. Before, the trailing literal was read as the target and the call passed.
  - **The redirect builder.** `response.redirect().toPath(url)`, also after `.status(...)`, `.withQs(...)` and `.clearQs()`. The builder is the call with no argument of a redirect callee whose receiver is in `responseObjects`; a `toPath` on anything else is not read, and `back()` and `toRoute(...)` take no URL.

  No report is removed.

  </details>

- `@noctcore/eslint-plugin-security`: Docs only: the rule pages of `no-user-controlled-redirect`, `no-user-controlled-fetch-url`, `require-path-containment` and `require-sanitized-html` now list the checks each rule cannot read, with the reason and what to do instead. ([#391](https://github.com/noctcore/eslint-plugins/pull/391))

  <details><summary>Details</summary>

  Docs only: the rule pages of `no-user-controlled-redirect`, `no-user-controlled-fetch-url`, `require-path-containment` and `require-sanitized-html` now list the checks each rule cannot read, with the reason and what to do instead. No rule changes behaviour.

  - Redirect and fetch: a check made by a function (imported or local) that only answers yes or no, a value validated against data the file does not hold, a comparison with the request's own origin, a blocklist of private addresses or a DNS guard, a host label confined by a regex, and a client or response method the rule cannot tie to a framework (`this.redirect(...)` inside a framework's own response object, a request function injected through a constructor).
  - Path: a local helper that resolves the path, checks containment and returns it, and a sanitizer imported from another module.
  - HTML: a write to the `innerHTML` of a detached, inert document.

  </details>

- `@noctcore/eslint-plugin-security`: The security rules stop trusting a value that another classic script or another module can change, and follow a bare `await`: ([#394](https://github.com/noctcore/eslint-plugins/pull/394))

  <details><summary>Details</summary>

  - A binding declared at the top level of a classic script lives in the global scope every other classic script shares. A file counts as a classic script when its configured source type is `script` (`languageOptions.sourceType`, or `parserOptions.sourceType` when set); a file configured as `commonjs` keeps its own scope even under typescript-eslint, which parses it with a global scope. Reading `require`, `module` or `exports` does not make a script a CommonJS module, so a browser script with a `typeof module !== 'undefined'` export footer is still a script, and so is a plainly CommonJS file configured as `script` (or linted under a legacy `.eslintrc` setup, where ESLint assumes `script`). An object, array, regex, schema or lookup table held there is no longer read as unchanged, so `res.cookie(name, value, { ...COOKIE })`, `` exec(`run ${cfg.cmd}`) ``, `fetch(LINKS.to)`, `el.innerHTML = M.h`, `res.redirect(T.to)`, an allowlist such as `ALLOWED.includes(x)` and a fetch options object read from such a `const` are reported. A `let`, `var` or function declared there is treated as one another script may write: a value taken from it is checked where it was taken, a check on it does not hold at a later sink, and the function is not read as a helper that returns its parameter. The same refusal covers the `const` tables, entity maps and lists `no-unescaped-html-response` and `require-sanitized-html` read, and a copy of a request URL kept in such a binding counts as handed out, as an exported copy already did.
  - A `const` regex, schema, table, allowlist or HTML table named in an `export { ... }` list is refused like one declared with `export const`.
  - `await x` is followed like `await Promise.resolve(x)`: a check on `x` holds for the awaited value, and when `x` is written after the `await` (`const v = await u; u = other; if (ok(u)) fetch(v)`) the check on the new `u` does not count for `v`. Neither form is followed as a proof in a file that can reach a prototype: one that names it in any form (`prototype`, `__proto__`, `defineProperty`, `defineProperties`, `setPrototypeOf`, `getPrototypeOf`, also inside a string or a template), or reads a member by a name it does not spell (the same reads the `@IsIn` DTO check refuses), since a `then` added there makes every plain value a thenable.
  - A helper is read as returning its parameter unchanged only when every parameter is a plain name with no default and no destructuring: a default runs at the call and can change the argument (`(x, y = (x.secure = false)) => x`).
  - `require-sanitized-html` reads a `{ __html }` object held in a `const` only while nothing can change it, under the same rules as every other container: it is not exported or declared at the top level of a classic script, holds plain data, and every use reads a fixed key, apart from the `dangerouslySetInnerHTML` being judged on a plain element (`<div>`, not a component or a custom element such as `<x-card>`). A write (`markup.__html = raw`), an alias that is written, `Object.assign(markup, x)`, a hand-off to a function, a component or a custom element, the same object rendered on a second element (which holds it, and can be written through `el.props`), an `eval` that can reach it or an export now gets the object reported. `no-unescaped-html-response` reads the `{ __html }` object of a server-rendered element the same way (`renderToString(<Page />)` with `markup.__html = raw` in `Page` is reported); a `const` markup object handed to `createElement('div', { dangerouslySetInnerHTML: markup })` is now reported too. A write through the element being judged itself (`const el = <div dangerouslySetInnerHTML={markup} />; el.props.dangerouslySetInnerHTML.__html = raw`) is not seen; the rule docs list it as a limit.

  Two reports are removed:

  - `auth-cookie-flags` reads the flags of an options object spread in from an awaited object literal (`{ ...(await { secure: true, httpOnly: true, sameSite: 'lax' }) }`, also through a `const` or a `let` written once that holds it, when that binding has no other use). Awaiting an object gives the object itself unless it has a callable `then`: only a primitive literal is allowed under `then`, and a file that can reach a prototype keeps the report: one that names a prototype, or reads a member by a name it does not spell (a runtime key, `Reflect`, `eval`, `Function`, an `Object` read beyond `keys`, `freeze`, `isFrozen`, `is`, `hasOwn` and `fromEntries`). A `then` another module adds to `Object.prototype` (`import './polluter'`) is not seen, and the rule docs list it as a limit.
  - `no-unescaped-html-response` reads a server-rendered `{ __html }` object reached through the exact moves the other containers use: a local function that returns its parameter, with every parameter a plain name with no default (`forward({ __html: DOMPurify.sanitize(x) })`), or a `let` written once before the read (`let markup; markup = { __html: DOMPurify.sanitize(x) };`). Before, only the literal itself or a `const` holding it was read and these were reported.

  Code that was quiet before is reported where the value or object really can be changed elsewhere.

  </details>

- `@noctcore/eslint-plugin-security`: `no-shell-interpolation` reports three more shapes. ([#367](https://github.com/noctcore/eslint-plugins/pull/367))

  <details><summary>Details</summary>

  `no-shell-interpolation` reports three more shapes. A literal in a joi or zod chain that changes case is read as each case it can take, so after `Joi.string().valid('SUDO').lowercase()` the value may be the wrapper `sudo`. `spawn`, `spawnSync`, `execFile` and `execFileSync` with no `shell` option now read a shell program told to run a command: `spawn('sh', ['-c', cmd])` (also `bash -lc`, `/bin/sh -e -c`, `sh -o pipefail -c`, `bash --rcfile file -c`, `cmd.exe /c`, a shell started through `env` as in `spawn('/usr/bin/env', ['sh', '-c', cmd])`, and args held in a binding as in `const args = ['-c', cmd]; spawn('sh', args)`, reported whatever its elements when the binding may change before the call, as in `args[1] = x`, `args.push(x)` or `fill(args)`, while reads that cannot change it, such as `args.length`, `console.log(args)` (when the file names `console` only to call its methods, so not `console.log = f` or `const { console: c } = globalThis`; a name built from split text such as `globalThis['con' + 'sole']` is not followed) or `args.join(' ')`, and fixed text added with `args.push('literal')` keep its fixed command known) checks the built command like `exec`, also when the command reaches the array through a holder, an element, destructuring, a local function that returns its parameter or a callback. A word built from a proven value that can spell a `find` action (`find . -${x}`) or a package runner's subcommand (`npm ${x} ${t}`) is read as one, so the words after it run as a program.

  </details>

- `@noctcore/lint-meta-rules`: `github-actions-expression-syntax` no longer reports a valid workflow as not valid YAML when an under-indented flow collection holds a quoted value after an anchor or tag (`&a "x #y]"`, `!!str "x"`) or right after a `:` (`"os":"{ubuntu"`). ([#367](https://github.com/noctcore/eslint-plugins/pull/367))

  <details><summary>Details</summary>

  `github-actions-expression-syntax` no longer reports a valid workflow as not valid YAML when an under-indented flow collection holds a quoted value after an anchor or tag (`&a "x #y]"`, `!!str "x"`) or right after a `:` (`"os":"{ubuntu"`). The repair of such a collection read the `[`, `{` or ` #` inside the quote as structure, re-indented the rest of the file and hid any real expression error behind a false load failure. When a whole-collection repair still leaves the file unparsed, it is now read again one line at a time, so a repair alone never makes a valid file fail. A comment written right after a flow indicator (`[x,#c`) is now spaced at every site in one pass instead of one parse each.

  </details>

- `@noctcore/eslint-plugin-llm`: `no-llm-output-to-sink` reads the text before model output in a `fetch` URL the way the URL parser does. ([#367](https://github.com/noctcore/eslint-plugins/pull/367))

  <details><summary>Details</summary>

  `no-llm-output-to-sink` reads the text before model output in a `fetch` URL the way the URL parser does. Output after only spaces or control characters (`` fetch(` ${text}`) ``), after a lone `/` followed by a tab or a line break, after `https:///` or `////` with no host closed yet, or after relative text it can finish into a scheme that leaves the origin, runs script or opens an operating system protocol handler (`` fetch(`h${text}`) `` with `text = 'ttps://evil.com'`, `` fetch(`ms-${text}`) ``) is now reported.

  </details>

- `@noctcore/eslint-plugin-security`: `no-user-controlled-redirect` counts a header name as `Location` when a runtime piece can finish it into one (`res.set('Loc' + n, url)`) or when it is joined from more than 16 possible texts that could each still be part of `Location`, which it used to skip (a text no join can turn into `Location`, such as `X-Trace` or `-B`, is left out of the count). ([#367](https://github.com/noctcore/eslint-plugins/pull/367))

  <details><summary>Details</summary>

  `no-user-controlled-redirect` counts a header name as `Location` when a runtime piece can finish it into one (`res.set('Loc' + n, url)`) or when it is joined from more than 16 possible texts that could each still be part of `Location`, which it used to skip (a text no join can turn into `Location`, such as `X-Trace` or `-B`, is left out of the count). A header name that is runtime as a whole (`res.setHeader(name, url)`) is still not read. Header names and headers holders reached through bindings that refer to each other in a cycle are now each read once, so a file with a few dozen such aliases no longer makes the rule run for minutes. A name passed down a chain of aliases is read whole however deep the chain is and whatever order its bindings are read in, so `const L = 'Location'` passed through six `const` aliases into `let N`, then `N = V`, is reported at `res.set(N, url)` and `res.writeHead(302, { [N]: url })`; past 256 aliases in one chain the name counts as `Location`. Bindings in a cycle that joins text (`let r = ''; let x2 = r; x2 = 'Location'; r = x2 + '-B'`) are computed together to a fixed point, so each keeps every name its writes allow: `res.set(x2, url)`, `res.set(r + x2, url)` and an alias written from both are reported, and so is a binding written from a cycle member twice (`a = 'Location' + b; b = a + '-'; b = a`), in any write order. A cycle that keeps adding text no join can turn into `Location` (`h = h + '-1'`) stays quiet.

  </details>

- `@noctcore/eslint-plugin-security`: `no-user-controlled-redirect` reads argument 0 of a `redirect` imported from `@sveltejs/kit` when it is the only argument or argument 1 is a number literal, so `throw redirect(url.searchParams.get('next'))` and `redirect(next, 302)` are reported again. ([#367](https://github.com/noctcore/eslint-plugins/pull/367))

  <details><summary>Details</summary>

  `no-user-controlled-redirect` reads argument 0 of a `redirect` imported from `@sveltejs/kit` when it is the only argument or argument 1 is a number literal, so `throw redirect(url.searchParams.get('next'))` and `redirect(next, 302)` are reported again. A kit call with a second argument that is not a number literal still reads argument 1.

  </details>

- `@noctcore/eslint-plugin-security`: `no-user-controlled-redirect` and `no-user-controlled-fetch-url` no longer report a runtime value after relative text that no scheme leaving the origin or running script starts with. ([#367](https://github.com/noctcore/eslint-plugins/pull/367))

  <details><summary>Details</summary>

  `no-user-controlled-redirect` and `no-user-controlled-fetch-url` no longer report a runtime value after relative text that no scheme leaving the origin or running script starts with. `` res.redirect(`page${x}`) ``, `` res.redirect(`users${id}`) `` and `` fetch(`api${x}`) `` were reported since the scheme prefix change and now pass. Text that can still grow into such a scheme, or into one that opens an operating system protocol handler (`h`, `java`, `dat`, `vb`, `ws`, `fil`, `m`, `ms-`, `se`, `vs`, in any case), is still reported. Removed reports: a relative prefix made only of scheme characters that is not the start of http, https, ws, wss, ftp, ftps, sftp, file, data, blob, filesystem, javascript, vbscript, livescript, view-source, jar, intent, gopher, ldap, ldaps, dict, tftp, telnet, smb, ms-msdt, ms-officecmd, ms-word, ms-excel, ms-powerpoint, ms-visio, ms-access, ms-appinstaller, ms-settings, ms-cxh, ms-cxh-full, ms-its, ms-help, search-ms, search, mhtml, mk, hcp, itms-services, itms-apps, vscode or vscode-insiders.

  </details>

- `@noctcore/eslint-plugin-security`: `no-user-controlled-fetch-url` stops trusting a `trustedSources` binding in more cases, so these are reported again with the option on. ([#367](https://github.com/noctcore/eslint-plugins/pull/367))

  <details><summary>Details</summary>

  `no-user-controlled-fetch-url` stops trusting a `trustedSources` binding in more cases, so these are reported again with the option on. A copy of the source or of anything under it in a local binding is followed and a write through it counts (`const c = config; c.url = x`, `const { sub } = config; sub.url = x`, `const m = config.mirrors; m[0] = x`, `for (const m of config.mirrors) m.url = x`, a callback parameter of `config.mirrors.forEach`, `config.mirrors.at(0).url = x`). Handing the source to any call other than the rule's own request calls and a few known readers ends the trust (`merge(config, req.body)`, `_.set(config, 'url', x)`, a destructured `defineProperty(config, ...)`, `Object.assign({}, config)`), and so does returning, throwing or exporting it (`export const c = config`, `export { config }`). `JSON.stringify` counts as a reader only with no replacer function, and the result of `Object.values` or `Object.entries` keeps to the same rules as the source (`Object.values(config.mirrors).forEach((m) => { m.url = x; })` ends the trust). For an undeclared global, a write through `globalThis`, `global`, `window` or `self` counts (`globalThis.config = req.body`), and a source read off a handler's response (`const config = res.locals.cfg`) is not trusted. Without the option nothing changes.

  </details>

- `@noctcore/eslint-plugin-security`: `no-unescaped-html-response` reports a decoder, or a function read from the request, that is given markup and is the whole response body. These are new reports; none is removed. ([#388](https://github.com/noctcore/eslint-plugins/pull/388))

  <details><summary>Details</summary>

  - A decoder turns the escaped text in the markup back into markup, so ``res.send(he.decode(`<p>${escapeHtml(q)}</p>`))`` and `ctx.body = unescape(page)` are reported at the call. The decoders are the global `decodeURIComponent`, `decodeURI`, `unescape` and `atob` (when nothing shadows them, also as a member of `globalThis`, `window`, `self` or `global`), and, by their import or `require` under any local name or as a `const` bound to one: `he` `decode` / `unescape`, the `entities` decoders (`decode`, `decodeStrict`, `decodeHTML`, `decodeHTMLStrict`, `decodeHTMLAttribute`, `decodeHTML4`, `decodeHTML4Strict`, `decodeHTML5`, `decodeHTML5Strict`, `decodeXML`, `decodeXMLStrict`), html-entities `decode` / `decodeEntity`, `unescape` of lodash, lodash-es, underscore, validator and html-escaper (`lodash.unescape`, `lodash/unescape`, `lodash-es/unescape` and `validator/lib/unescape` as the whole module), and escape-goat `htmlUnescape`.
  - A function read from the request may return anything, so it is reported the same way: a member of `req`, `request` or `ctx` under `query`, `params`, `body`, `headers`, `cookies`, `files` or `file` (`req.query.render(page)`), a Nest `@Body()` / `@Query()` / `@Param()` / `@Headers()` parameter or a member of one, or a `const` bound to one of these.
  - The result of such a call is followed on to the body through a `const`, `String(...)`, a string method (`.trim()`, `.toString()`), `+` and a template: `const out = he.decode(page) + ''; res.send(out.trim())`.
  - The markup argument is found written in place, held in a `const`, or moved from one of those through a property or element of a literal, a destructuring, a spread of an array literal, a TypeScript cast, `await Promise.resolve(page)`, a callback run in place, a `let` assigned once or a function of the file that returns its parameter.

  An unsafe value inside the markup is reported as before, and then the call is not reported as well; other values given to the call (an options object) are not judged. Not reported, as before: a decoder given only fixed text (`res.send(decodeURIComponent('<p>static</p>'))`); a decoder given no markup built in the file (`res.send(he.decode(q))`, `res.send(unescape(escapeHtml(q)))`), which is a body with no author markup like `res.send(q)`; a value decoded first and escaped afterwards (`` `<p>${escapeHtml(he.decode(q))}</p>` ``); and any other call from elsewhere that is the whole body (`res.send(layout(page))`), where only the values in the markup are judged.

  </details>

- `@noctcore/eslint-plugin-llm`: `no-llm-output-to-sink` knows more protocol handlers for the URL of `fetch`: application handlers such as `steam`, `zoommtg`, `jnlp`, `microsoft-edge`, `slack`, `mailto`, `tel`, `ssh` and `vnc`, and every scheme that starts with `ms-`. ([#382](https://github.com/noctcore/eslint-plugins/pull/382))

  <details><summary>Details</summary>

  `no-llm-output-to-sink` knows more protocol handlers for the URL of `fetch`: application handlers such as `steam`, `zoommtg`, `jnlp`, `microsoft-edge`, `slack`, `mailto`, `tel`, `ssh` and `vnc`, and every scheme that starts with `ms-`. Relative text the model output can finish into one of them (`` fetch(`steam${text}`) ``) is now reported. The list is the one `@noctcore/eslint-plugin-security` uses.

  </details>

- `@noctcore/eslint-plugin-security`: `no-shell-interpolation` stops reporting two kinds of text that hold nothing from the request, on every runner. ([#382](https://github.com/noctcore/eslint-plugins/pull/382))

  <details><summary>Details</summary>

  `path.join(...)` whose every argument is fixed text (a literal or an in-file `const` string) is read as the text it gives, once as POSIX joins it and once as Windows does, so `'ls ' + path.join(SAFE_DIR, 'x')` is quiet under `exec` and under `sh -c` (both reported it). The joined text is read like written text: `path.join('/usr/bin', 'sudo')` makes the next value a program. `path` must be the `path` or `node:path` module, bound by an import or a `require` and used only to read its members (or `join` imported by name). A runtime argument, a spread, `path.posix.join`, `path.resolve`, a `path` that is a parameter, another module or written to keep the report.

  `quote([a, b])` from the `shell-quote` package (an inline array, no spread) is read as its words with a space between them, as if they were not quoted. The quoting is not counted as a proof, since it leaves a leading `-` alone and `cmd.exe` does not read it, so ``exec(`curl ${quote([url])}`)`` is still reported. What goes away is a report on words whose parts are all proven without the quoting (`` `rsync ${quote([`host:${target}`])}` `` after a regex check on `target`) or fixed (`quote(['-la', '/srv'])`): reading the words unquoted is never less strict than what the shell sees.

  </details>

- `@noctcore/eslint-plugin-security`: `no-user-controlled-redirect` and `no-user-controlled-fetch-url` know more protocol handlers, so relative text that a runtime value can finish into one of them no longer pins the origin: application handlers (`steam`, `zoommtg`, `zoomus`, `jnlp`, `microsoft-edge`, `msteams`, `slack`, `discord`, `tg`, `skype`, `mailto`, `tel`, `sms`, `sip`, `facetime`, `ssh`, `vnc`, `rdp`, `git`, `svn`, `nfs`, `afp`, `dav`, `webcal`, `magnet`, `irc`, `rtsp`, `itms`, `macappstore`, `shortcuts`, `x-apple.systempreferences`, `x-man-page`, `apt`, `snap`, `cursor`, `vscodium`, `jetbrains`, `idea`, `github-desktop`, `x-github-client`, `notion`, `obsidian`, `spotify`, `whatsapp` and a few more) and every scheme that starts with `ms-` (`ms-teams`, `ms-screenclip` and whatever Windows adds). ([#382](https://github.com/noctcore/eslint-plugins/pull/382))

  <details><summary>Details</summary>

  `no-user-controlled-redirect` and `no-user-controlled-fetch-url` know more protocol handlers, so relative text that a runtime value can finish into one of them no longer pins the origin: application handlers (`steam`, `zoommtg`, `zoomus`, `jnlp`, `microsoft-edge`, `msteams`, `slack`, `discord`, `tg`, `skype`, `mailto`, `tel`, `sms`, `sip`, `facetime`, `ssh`, `vnc`, `rdp`, `git`, `svn`, `nfs`, `afp`, `dav`, `webcal`, `magnet`, `irc`, `rtsp`, `itms`, `macappstore`, `shortcuts`, `x-apple.systempreferences`, `x-man-page`, `apt`, `snap`, `cursor`, `vscodium`, `jetbrains`, `idea`, `github-desktop`, `x-github-client`, `notion`, `obsidian`, `spotify`, `whatsapp` and a few more) and every scheme that starts with `ms-` (`ms-teams`, `ms-screenclip` and whatever Windows adds). `` res.redirect(`steam${x}`) `` and `` fetch(`ms-teams${x}`) `` are now reported. It is still a list: a handler it does not name is not seen.

  </details>

- `@noctcore/eslint-plugin-electron`: `no-renderer-setting-to-fs` shares its containment matcher with `security/require-path-containment` (`@noctcore/eslint-utils`), which now reads the base of a test more strictly. ([#385](https://github.com/noctcore/eslint-plugins/pull/385))

  <details><summary>Details</summary>

  `no-renderer-setting-to-fs` shares its containment matcher with `security/require-path-containment` (`@noctcore/eslint-utils`), which now reads the base of a test more strictly. More reports: inline `path.relative(base, full)` refusals no longer pair when the base is a name converted on the way that is not known to hold a primitive (`` `${o}` `` with an object whose `toString` may answer differently each time, a parameter, an import of unknown type or a call result not known to return a string in a template), when it is a global the file writes through the global object (`globalThis.BASE = x`), or when the binding is declared twice; and a base built only from parts that confine nothing is refused (`path.join()`, `` `${process.cwd()}` ``, `process.cwd() + '/'`, `path.resolve('.')`, `'./'`), as is a `let` base whose initializer is one of those and that is only written after the test.

  Reports removed: a write to a base binding that can only run after the test no longer makes the rule report: `let b = BASE; if (<the three refusals of path.relative(b, full)>) return; fs.readFileSync(full); b = 'x';` is accepted. Text order is not run order (a later `case` test runs before an earlier `default` body), so a write to a base binding counts as later only when it sits in a later statement of the block (or program) that holds the statement with the test, in the same function and not in a closure, with no loop around that block, in a function that names no `eval`, `with` or `arguments`, and the binding is declared in that function. Every other write is still reported.

  </details>

- `@noctcore/eslint-utils`: The `pathContainment` matcher reads the base of a containment test more strictly, and one case less strictly: ([#385](https://github.com/noctcore/eslint-plugins/pull/385))

  <details><summary>Details</summary>

  - Inline `path.relative(base, full)` refusals pair up only when the call cannot differ from one evaluation to the next. A name that is converted on the way (`` `${base}/sub` ``, `base + '/sub'`, `[base]`, `-base`) has to hold a primitive: a `const` (or a `let` never written) initialised to a literal that is not a regex, a template, an operator result, `String(x)`, `process.cwd()`, `path.sep`, a `path` function that returns a string or a boolean, `__dirname`, `__filename` or `import.meta.dirname`. `process.env.NAME` (also with `||` or `??` and a string) and the result of a function known to return a string whose callee is bound to the real module by an import or a `require` (`path.*`, `os.tmpdir()`, `os.homedir()`, `fileURLToPath(...)`, Electron's `app.getPath(...)`) count too. An object's `toString` or `valueOf` is author code that may answer differently each time, and a parameter, an import of unknown type, any other call result or an undeclared name is not known to be a primitive, so those no longer pair. A name handed to `path.relative` as it is needs no such proof, since `path.relative` throws on anything but a string.
  - A global (an undeclared name, a name the environment declares, or a `var` or function at the top of a script) also counts as written when the file writes it through the global object: `globalThis.NAME = x`, `window.NAME++`, `delete global.NAME`, a destructuring into it, a write under a key that is not fixed (`globalThis[key] = x`), and every use of `globalThis`, `global`, `window`, `self` or `frames` that is not on a short list of reads: handed to a call, spread or stored (`Object.assign(globalThis, o)`, `Object.defineProperty(window, name, d)`), one side of `||`, `??` or `?:` (`(w || globalThis).NAME = x`), a default value (`g = globalThis`). A file that names the global `eval` or `Function` may write any global too (`(0, eval)('this').NAME = x`). The reads that write nothing: a member under a fixed key that is not written (`window.location`, `globalThis.fetch(url)`), `typeof window`, a comparison, and a `const` that holds the global object, which is followed the same way (`const g = globalThis; g.NAME = x`). A function counts as bound to the real module only through the global `require` (not a local function of that name) or an import, and not when the file writes a member of that module binding (`os.tmpdir = () => x`). A `this` outside a class may be the global object: its member writes count, also through `const self = this`, but handing it on (`EventEmitter.call(this)`) does not.
  - A binding declared more than once counts as written.
  - `isBroadBase` also refuses a base built only from broad parts: a template or a `+` of them (`` `${process.cwd()}` ``, `process.cwd() + '/'`), `path.join()`, `path.join` / `path.resolve` / `path.normalize` of them (`path.resolve('.')`, `path.join(process.cwd())`), and text whose every segment is empty or `.` (`'./'`, `'/.'`). It takes an optional fourth argument, the expression the base is read in: a `let` whose other writes can only run after that expression (as defined under "Reports removed") is then read through its initializer, so `let base = '/'` written again after the test is still `'/'` when the test runs.

  Reports removed: a write to a base binding that can only run after the test no longer stops inline refusals from pairing: `let b = BASE; if (<three refusals of path.relative(b, full)>) return; read(full); b = 'x';` is now accepted. Text order is not run order (a later `case` test runs before an earlier `default` body, an initializer before the pattern default beside it), so a write to a base binding counts as later only when it sits in a later statement of the block (or program) that holds the statement with the test, in the same function and not in a closure, with no loop around that block, in a function that names no `eval`, `with` or `arguments`, and the binding is declared in that function. Every other write still counts: before or inside the statement of the test, in a `case` test or among the statements of a `case`, in a `finally`, in another branch, in a closure, in a loop, to a binding of an outer function or of a script's global scope.

  </details>

- `@noctcore/eslint-plugin-security`: `require-path-containment`, follow-ups to the containment matcher (shared with `electron/no-renderer-setting-to-fs` through `@noctcore/eslint-utils`): ([#385](https://github.com/noctcore/eslint-plugins/pull/385))

  <details><summary>Details</summary>

  - Inline `path.relative(base, full)` refusals pair up only when the base cannot differ from one call to the next. A name converted on the way (`` `${o}` ``, `BASE + o`) has to hold a primitive (a `const` initialised to a string, a number, a template, an operator result, `String(x)`, `process.cwd()`, `process.env.NAME` also with `||` or `??` and a string, `__dirname`, or the result of `path.*`, `os.tmpdir()`, `os.homedir()`, `fileURLToPath(...)` or Electron's `app.getPath(...)` when the callee is bound to the real module by an import or the global `require`, and the file writes no member of that module binding); a `const` object whose `toString` returns another base on each call no longer counts as a stable base, and neither does a parameter, an import of unknown type or any other call result inside a template. A name handed to `path.relative` as it is still pairs.
  - A global base written through the global object (`globalThis.BASE = x`, `window[key] = x`, `Object.assign(globalThis, o)`, `Object.defineProperty(globalThis, 'BASE', d)`, a `this.BASE = x` outside a class, also through `const g = globalThis` or `const self = this`) counts as written, also for a `var` at the top of a script. So does any use of the global object that is not a plain read: one side of `||`, `??` or `?:` (`(w || globalThis).BASE = x`), a default value, a stored copy. Reading a member under a fixed key, `typeof window !== 'undefined'`, a comparison, and handing `this` on (`EventEmitter.call(this)`) write nothing. A binding declared twice counts as written.
  - A root or base that confines nothing is also recognised when it is built from parts: `path.join()` (which is `'.'`), `` `${process.cwd()}` ``, `process.cwd() + '/'`, `'' + process.cwd()`, `''.concat(process.cwd())`, `` `${'/'}` `` as a `sendFile` / `download` root, and the same plus `path.resolve('.')`, `path.normalize('.')`, `path.join(process.cwd())` and `'./'` as the base of a `startsWith` or `path.relative` test. Weak parts that add up to `..` are called weak too, which only adds a report.
  - A `let` base written only after the test is read through its initializer, so `let base = '/'` is refused as a base even when it is assigned again later.

  Reports removed: a write to a base binding that can only run after the test no longer makes the rule report. `let b = BASE; if (path.relative(b, full) === '..' || path.relative(b, full).startsWith('..' + path.sep) || path.isAbsolute(path.relative(b, full))) return; fs.readFileSync(full); b = 'x';` was reported because `b` is written somewhere; it is accepted now. Text order is not run order (a later `case` test runs before an earlier `default` body), so a write to a base binding counts as later only when it sits in a later statement of the block (or program) that holds the statement with the test, in the same function and not in a closure, with no loop around that block, in a function that names no `eval`, `with` or `arguments`, and the binding is declared in that function. Every other write is still reported: before or inside the statement of the test, in a `case` test or among the statements of a `case`, in a `finally`, in another branch, in a closure, in a loop, to a binding declared outside the function.

  </details>

- `@noctcore/eslint-plugin-security`: `no-unescaped-html-response` reads a dotted `sanitizers` entry (`utils.escapeHtml`) more exactly, in both directions. ([#388](https://github.com/noctcore/eslint-plugins/pull/388))

  <details><summary>Details</summary>

  `no-unescaped-html-response` reads a dotted `sanitizers` entry (`utils.escapeHtml`) more exactly, in both directions. The option, its default and bare entries (`escapeHtml`) keep their meaning, apart from the global object lines below.

  New reports (the entry stops being trusted, so its calls are reported):

  - a reach for the prototype of the object or of a member on the way: `Object.getPrototypeOf(utils).escapeHtml = f`, `Reflect.getPrototypeOf(utils)`, `utils.__proto__`, `utils.constructor`, `utils.prototype`, `Reflect.get(utils, key)`, `Object.create(utils)`, a destructured `__proto__` or `constructor`, `__defineGetter__` / `__defineSetter__`, also spelled as a string key;
  - a member read under a key computed at run time that is used for anything but calling it or a member of it, a `typeof`, a comparison or a test (`utils[k].escapeHtml = f`, `patch(utils[k])`): the key may name the prototype;
  - the object as `this` of a call through `Reflect.apply(fn, utils, [])`; any `Object.*` / `Reflect.*` method that is not one of the reads listed in the rule docs, or whose name is computed at run time (`Object[k](utils)`); a tagged template given the object; `Object.keys(...list, utils)` and other calls with a spread before the object;
  - a write to a value that may be the object: `Object.assign(utils || {}, x)`, `Object.assign(utils ?? {}, x)`, `Object.assign(c ? utils : {}, x)`, `Object.defineProperty(utils || {}, ...)`, `Reflect.set(utils ?? {}, ...)`. The result of `||`, `&&`, `??`, `?:`, `await` and the last item of a sequence is walked as the object itself;
  - the result of a call that returns the object: `Object.seal(utils).escapeHtml = f`, `Object.freeze(utils).html.escape = f`, `const u = Object.preventExtensions(utils); u.escapeHtml = f`, `outside(Object.freeze(utils))`;
  - a second import or `require` of the module the entry's name comes from, followed like an alias: `import u2 from './utils'; u2.escapeHtml = f`, `ns.utils.escapeHtml = f` through a namespace import beside a named one, `patch(u2)`;
  - an alias of the global object: `const g = globalThis; g.utils = ...`, `(globalThis || window).utils`, `globalThis.window.utils`. For a name the file does not declare (a dotted or a bare entry), the trust also ends when the global object is used for anything but a member read or write, an alias that is never reassigned, `||` / `&&` / `??` / `?:`, `typeof`, `!`, `void`, a comparison, `in`, `instanceof` or an `if` test (`patch(globalThis)`), and when the file has `this` outside every function and class, `eval`, `Function` or a `with` statement;
  - `globalThis.escapeHtml = f` (and the same through an alias) for a bare entry the file does not declare, which was missed.

  Reports that go away. Each of these is a read of the object, and before made every call of the entry in the file report:

  - `console.log(utils)` and any other `console.*` call given the object. `console` must be the global, and the file must leave it alone: every reference to it calls it, reads a member under a fixed key or takes its `typeof`; no member named `console` is read on any other object (`this.console`, `globalThis.console`); the file does not import or `require` `console` / `node:console` or a module whose name is computed at run time; the global object is not handed on; and the file has no `this` outside every function, no `eval`, `Function` or `with`. The same conditions now apply to the reading `Object.*` / `Reflect.*` methods, which were reads already;
  - a destructuring declaration: `const { escapeHtml: e } = utils`. A member on the way bound by the pattern (`const { html } = utils` for `utils.html.escape`) is followed as an alias, so a write through it still ends the trust; a rest element, a computed key and `__proto__` / `constructor` in the pattern are not reads;
  - an export, `export { utils }` or `export default utils`, in a file that cannot import it back: no `import`, `export ... from`, `require` or `import()` of a relative path that resolves to the file itself or of a path computed at run time, no `import()` at all, and no direct write to a member through an imported or `require`d binding (`other.utils.escapeHtml = f`; a write one step further from another import is not seen, with or without the export). Other modules reach the object without the export, and what they do to it is not read (as before);
  - a store in a property, as a statement of its own, in a file that cannot read it back: `app.locals.utils = utils`, `exports.utils = utils`, `module.exports = { utils }`. The rule does not try to follow every route to the slot. It keeps the report unless the whole file has no enumeration or reflection on any object (`Object.keys`, `values`, `entries`, `getOwnPropertyNames`, `getOwnPropertySymbols`, `getOwnPropertyDescriptor(s)`, `Reflect.ownKeys`, `Reflect.get`, `Object.assign` from anything but an object literal, `for...in`, an object spread of anything but a literal, a rest element in an object pattern, `Object` or `Reflect` used other than to call a method of them); no member read or destructuring under a key computed at run time, and none on any other object (`this` included) named like a key on the way to the slot (`locals` and `utils` in `app.locals.utils`, so `req.app.locals` and `res.locals` count), like a key of the stored literal or, for the export object, `exports`; `this` only read by a member under a fixed key; no `eval`, `Function` or `with`. The value stored may not start from a parameter. The target must be a chain of fixed keys starting from an import, a `const` bound to the result of a call (`const app = express()`) or a name the file does not declare and does not reach through the global object, and every other use of that name must read another member under a fixed key (`app.get(...)`), be an export, a `typeof` or a comparison, or store the name the same way (`module.exports = app`). For `module.exports` / `exports` (read together) the file must also load no relative path that resolves to itself and no path computed at run time, read no member of `require` (`require.main`, `require.cache`), use `require` only to call it, and read no member of `module` other than `exports`;
  - `await utils` as a statement, and `await`, `||`, `&&`, `??`, `?:` whose result is only read: the result is walked as the object, so `const u = await utils; u.escapeHtml = f` still ends the trust;
  - an argument of a function of this file (a declaration never reassigned, or a `const` bound to a function), whose parameter is followed like an alias. Every parameter of the function must be a plain name (no rest, default or destructuring parameter), the call must spread nothing, the function must not read `arguments`, a parameter must take the argument (an argument past the last parameter is a read only for an arrow function), and the file must have no `eval`, `Function` or `with`. Inside the function the parameter may only be read by a member (`u.version`, `u.escapeHtml(x)`); any other use of it (an alias, a destructuring, a store, a `return`, a test, `console.log(u)`, another call given it, a write) keeps the report. `fn.call(null, utils)` is not followed.

  One kind of read changed without removing a report: `Object.freeze`, `Object.seal` and `Object.preventExtensions` are no longer in the list of reads. As a statement of their own they still leave the entry trusted, but their result is the object, so anything done with the result counts.

  Still reported, on purpose: a call from elsewhere given the object (`patch(utils)`, `render(utils, data)`, `res.render('page', { utils })`, `_.merge(utils, x)`), since the rule cannot tell a renderer from a function that replaces a member; `new Renderer(utils)`; `fn.call(utils)`, `fn.apply(utils)`, `fn.bind(utils)`; a `return`; an array or object literal that is not stored as above; a store on `this` or on a parameter.

  Not read, now said plainly in the rule docs: a configured escaper, or the object a dotted entry starts from, that is written in another module, or in this file through a value code from elsewhere returns (`getHelpers().escapeHtml = f`).

  </details>

- `@noctcore/eslint-plugin-security`: `no-user-controlled-fetch-url`: with `trustedSources`, `JSON.stringify(config, void 0)` no longer ends the trust. ([#382](https://github.com/noctcore/eslint-plugins/pull/382))

  <details><summary>Details</summary>

  `no-user-controlled-fetch-url`: with `trustedSources`, `JSON.stringify(config, void 0)` no longer ends the trust. `void` of a literal is `undefined` whatever is in scope, so it cannot be a replacer function. Any other expression in that place (`void 0 || replacer`, a name, a function) still ends it.

  </details>

- `@noctcore/eslint-plugin-security`: `no-shell-interpolation` reads more shapes of the args of a shell program (`spawn('sh', args)`): a holder under several fixed keys (`h.o.args`), each branch of a `?:`, `||`, `&&` or `??` (`const args = fast ? ['-c', a] : ['-c', `dig ${d}`]`), and a spread of an array literal or of a binding that holds one (`spawn('sh', [...args])`), which is read in place. ([#382](https://github.com/noctcore/eslint-plugins/pull/382))

  <details><summary>Details</summary>

  `no-shell-interpolation` reads more shapes of the args of a shell program (`spawn('sh', args)`): a holder under several fixed keys (`h.o.args`), each branch of a `?:`, `||`, `&&` or `??` (`const args = fast ? ['-c', a] : ['-c', `dig ${d}`]`), and a spread of an array literal or of a binding that holds one (`spawn('sh', [...args])`), which is read in place. A spread the rule cannot read may hold options, so the words after it are still read (`[...flags, '-c', cmd]`). These are new reports.

  One report goes away: for a holder with the same key at two depths, `const h = { args: ['-c', cmd], o: { args: ['-c', 'ls'] } }; spawn('sh', h.o.args)`, the rule read the outer `args` and reported; it now reads the list the call names. Under two or more keys that list is read from the literals alone, so the report stays whenever the list could be something else: each object on the way must be an object literal, written in place or held in a `const` whose only uses are its declaration and this read (`const base = {...}; const h = { o: base }; base.args[1] = cmd` reports, and so does any other use of `h`), and each key must be written once in its literal as a plain property, with no spread, computed key, getter, setter, method or second property of that name in the literal. A key on the way that is not a fixed name (`h[k].args`, `h[1].args`) under a `const` object literal reports as well, and any other path is read as before, by the last key of the chain in the top object, so every path that reading reported still reports except the one the literals pin.

  `Number(x)` in an `sh -c` command is reported, as it is under `exec`: a number can be negative, and a leading `-` is an option.

  </details>

- `@noctcore/eslint-plugin-security`: `no-shell-interpolation` decides more exactly whether logging `sh -c` args with `console` can change them. ([#382](https://github.com/noctcore/eslint-plugins/pull/382))

  <details><summary>Details</summary>

  `no-shell-interpolation` decides more exactly whether logging `sh -c` args with `console` can change them. A file that can reach `console` without naming it now counts as one that may change it, so a name built from split text is covered (`globalThis['con' + 'sole'].log = f`): the file names `globalThis`, `global`, `window`, `self`, `eval`, `Function` or `createRequire`, reads the `constructor` member of any value, uses `this` outside every function or in a plain function, uses `module` for anything but `module.exports`, or loads a module whose name is not a string literal (`require(name)`, `import(name)`). These are new reports.

  One report goes away: a string or template that mentions `console` no longer counts when a `console` call just prints it (`console.log('console output follows', args)`), whole or joined with `+` or a template, because printed text cannot name anything. A string anywhere else still counts (a key, a module name, text handed to another function).

  </details>

- `@noctcore/eslint-plugin-security`: `no-shell-interpolation` reads a NestJS request DTO field that `class-validator` restricts to literals as each literal it can hold, so `` `dig +short ${dto.domain} A` `` with `@IsIn(['a.example.com', 'b.example.com']) domain` under `@Body(new ValidationPipe())` is no longer reported. ([#382](https://github.com/noctcore/eslint-plugins/pull/382))

  <details><summary>Details</summary>

  `no-shell-interpolation` reads a NestJS request DTO field that `class-validator` restricts to literals as each literal it can hold, so `` `dig +short ${dto.domain} A` `` with `@IsIn(['a.example.com', 'b.example.com']) domain` under `@Body(new ValidationPipe())` is no longer reported. This removes a report, so every step is read from an allow-list and anything else keeps it:

  - the value is `dto.field` or `field` from `const { field } = dto`, where `dto` is a plain parameter that is never written and whose every use reads a field by a fixed name or is destructured by a `const`;
  - the parameter's type is a class declared in the file before the controller, with no superclass and no decorator, named nowhere else but in types, that declares the field once with `@IsIn([...])` holding only string literals and no options, next to nothing but `@IsString()`, `@IsNotEmpty()` or `@IsDefined()` without arguments (`@ValidateIf`, `@IsOptional`, `each` and `groups` keep the report);
  - its only decorator is `@Body`, `@Query` or `@Param` whose arguments are all `new ValidationPipe(...)`, every `@UsePipes` on the method and the class holds only `ValidationPipe` or `new ValidationPipe(...)`, and at least one pipe is in place;
  - each pipe has no options, or only literal `whitelist`, `forbidNonWhitelisted`, `transform`, `disableErrorMessages`, `errorHttpStatusCode`, `stopAtFirstError`, `dismissDefaultMessages` or `enableDebugMessages` (`groups`, `skipMissingProperties`, `expectedType` and any other option keep the report);
  - the method has exactly one route decorator and otherwise only `@HttpCode`, `@Header`, `@Version`, `@UseGuards` or `@UsePipes`, in a class declaration with one `@Controller` and otherwise only `@UseGuards` or `@UsePipes` (`@OnEvent`, `@Cron` or any other decorator keeps the report: it may have the method called without the pipes);
  - nothing else in the file names the method, reads a member by a runtime name on any object (`c[k]`), uses `this` other than to read a member by a fixed name, or uses the controller class other than in the `controllers: [...]` of a `@Module({...})` decorator from `@nestjs/common` (`new`, `extends`, a type, an alias and any other object with a `controllers` key keep the report), and the handler does not mention `arguments`;
  - every other parameter of the handler takes one named value of the request by a key that is not empty (`@Param('id')`, `@Query('page')`, `@Body('note')`, `@Headers('x')`). Without `transform` the pipe returns the request's own object, so `@Req()` or a second `@Body()` would be another name for the checked object;
  - every decorator and `ValidationPipe` is bound by an import of `class-validator` or `@nestjs/common`.

  The literals are read as text: after `@IsIn(['sudo', 'ls'])` the next value is a program. The rule cannot see a pipe registered with `app.useGlobalPipes` that changes the value after the validation, a caller of the handler in another file, or a build without `emitDecoratorMetadata`.

  </details>

- `@noctcore/eslint-plugin-security`: `no-shell-interpolation` closes two ways to change a value without spelling the name the rule looks for: ([#394](https://github.com/noctcore/eslint-plugins/pull/394))

  <details><summary>Details</summary>

  - `Promise.resolve(cmd).then((c) => ...)` is followed as an exact move only when the file leaves `Promise` as it is. A destructuring key now counts like a member read, so `const { constructor: C } = value` cancels it as `value.constructor` does (also for `console` and the other globals the rule checks the same way), and so does a member or destructuring key computed at run time (`value['__pro' + 'to__']`, `value[k]`, `const { [k]: p } = value`) and any use of `Reflect`, since such a key can spell `__proto__` or `constructor`. A file that reads members by a runtime key keeps the report on such a `.then` callback.
  - The `@IsIn` DTO reading is now also cancelled by these ways of reading a controller method by a name the file does not spell, besides `c[k]`: a destructuring key computed at run time (`const { [k]: f } = c`), any use of `Reflect` (`Reflect.get(c, k)`), `eval`, `Function` or a name of the global object (`globalThis`, `global`, `window`, `self`), and `Object` other than calling `Object.keys`, `freeze`, `isFrozen`, `is`, `hasOwn` or `fromEntries` on the global itself (`Object.values(c)`, `Object.entries(c)`, `Object.getOwnPropertyDescriptor(p, k)`, `const O = Object` and `const { values } = Object` all cancel it). A library helper that takes the object and the name as separate arguments (lodash `invoke(c, k, v)` or `get(c, k).call(c, v)`) is still not seen; the rule docs list it as a limit.

  No report is removed.

  </details>

- `@noctcore/eslint-plugin-architecture`: Rule messages no longer use em dashes; the wording is otherwise unchanged. ([#306](https://github.com/noctcore/eslint-plugins/pull/306))

- `@noctcore/eslint-plugin-async-safety`: Rule messages no longer use em dashes; the wording is otherwise unchanged. ([#306](https://github.com/noctcore/eslint-plugins/pull/306))

- `@noctcore/eslint-plugin-contracts`: Rule messages no longer use em dashes; the wording is otherwise unchanged. ([#306](https://github.com/noctcore/eslint-plugins/pull/306))

- `@noctcore/lint-meta-rules`: Rule messages no longer use em dashes; the wording is otherwise unchanged. ([#306](https://github.com/noctcore/eslint-plugins/pull/306))

- `@noctcore/eslint-plugin-monorepo`: Rule messages no longer use em dashes; the wording is otherwise unchanged. ([#306](https://github.com/noctcore/eslint-plugins/pull/306))

- `@noctcore/eslint-plugin-observability`: Rule messages no longer use em dashes; the wording is otherwise unchanged. ([#306](https://github.com/noctcore/eslint-plugins/pull/306))

- `@noctcore/eslint-plugin-react`: Rule messages no longer use em dashes; the wording is otherwise unchanged. ([#306](https://github.com/noctcore/eslint-plugins/pull/306))

- `@noctcore/eslint-plugin-security`: Rule messages no longer use em dashes; the wording is otherwise unchanged. ([#306](https://github.com/noctcore/eslint-plugins/pull/306))

- `@noctcore/eslint-plugin-security`: The security rules now judge a value the same way when the code only moves it around inside one file. ([#355](https://github.com/noctcore/eslint-plugins/pull/355))

  <details><summary>Details</summary>

  The security rules now judge a value the same way when the code only moves it around inside one file. A value handed through an identity helper (`forward(x)`), an object or array literal (`{ value: x }.value`, `[x][0]`), a destructuring of a literal, a spread of an array literal (`fetch(...[url])`), `await x`, `await Promise.resolve(x)`, `Promise.resolve(x).then((v) => ...)`, a callback run in place (`[x].forEach((v) => ...)`), a `let` written once, or `x as string` / `x!` keeps both what makes it dangerous and the checks that made it safe. The moves are followed up to eight steps, only through code in the same file. A check that makes a value safe is carried across a move only when the rule can show nothing changed the value on the way: an identity helper only when every parameter is a plain name with no default; an object or array is trusted only as a `const` literal that is not exported, is not declared at the top level of a classic script, holds plain data (fixed keys, no method, getter, setter or function value, no `__proto__`, `constructor` or `prototype` key, and only a literal under `toString`, `valueOf`, `toJSON`, `toLocaleString` or `then`), and whose every use besides its declaration reads a fixed key in a place that runs no code on it (an object spread, an untagged template, `===`, `!==`, `in` with the container on the right, `typeof`, `!`, `void`, a test), is destructured by a `const` of fixed keys, or is a `const` alias held to the same rule, so any other write or use anywhere in the file ends the trust; a `let` only when its one write surely runs before the read; a callback value only for a callback with one parameter that is neither `async` nor a generator. A value taken from a binding that is written again later (`const box = [u]; u = other`) is checked where it was taken, not where it is used, and no check relies on a binding that an `eval` can reach: one named in the scope that declares the binding or in any scope inside it.

  This closes false alarms on checked values and finds missed cases:

  - `no-shell-interpolation` sees a runner imported under another name (`import { execSync as run }`) and a command built with `'cmd '.concat(x)`, and keeps an allowlist check on a value that was moved before the call.
  - `no-user-controlled-redirect` finds the response of a route handler by its place (`app.get(path, (a, b) => b.redirect(...))`, a Nest `@Res()` parameter, an `http.createServer` handler), not only by the name `res`, and reads the target through a spread argument and through a guard boolean that was moved.
  - `no-user-controlled-fetch-url` sees `axios` or `node:https` imported under another name, the default export of `node-fetch` under any name, and a URL passed as `...[url]`, and keeps a host check across the moves above.
  - `require-path-containment` finds the request of a route handler by its place, follows a request value into a callback run in place, and keeps an allowlist check across the moves above. A Koa `(ctx, next)` handler is not mistaken for `(req, res)`.
  - `auth-cookie-flags` reads the value passed as `...[value]` and the flags of an options object spread in from an object literal or a `const` holding one.
  - `no-unescaped-html-response` keeps an encoder's result safe across the moves above, including `he.encode(...[x])`, and reads `'<p>'.concat(...)` like `+`.
  - `require-sanitized-html` sees DOMPurify or sanitize-html imported under another name, reads `'<b>'.concat(...)` like `+`, and follows a `{ __html }` object written once inside a callback.

  Some code that was quiet before is now reported, where the moved value really is unchecked.

  </details>

### Docs

- Docs only: the architecture rule docs move to the rule page template and gain diagrams. No package code changes and nothing to release. ([#300](https://github.com/noctcore/eslint-plugins/pull/300))

## 2026-11-17

Published `@noctcore/eslint-plugin-contracts` 1.2.0, `@noctcore/eslint-plugin-nestjs` 0.3.0, `@noctcore/eslint-plugin-query` 0.3.0, `@noctcore/eslint-plugin-security` 1.1.0 and `@noctcore/lint-meta-rules` 1.2.0.

### New

- `@noctcore/eslint-plugin-security`: Add the opt-in `bcrypt-rounds-min` rule. ([#243](https://github.com/noctcore/eslint-plugins/pull/243))

  <details><summary>Details</summary>

  Add the opt-in `bcrypt-rounds-min` rule. It reports a numeric literal cost below `minRounds` passed to bcrypt: the second argument of `hash` / `hashSync` and the first of `genSalt` / `genSaltSync`. The call must be bound to `bcrypt` or `bcryptjs` through a default, namespace or named import (aliased or not), `const bcrypt = require('bcrypt')` or `const { hash } = require('bcrypt')`; a shadowing local, an unbound global and a cost that is not a numeric literal (an env value, a salt string) are left alone. `minRounds` defaults to 10, and only a cost strictly below it is reported. `bcryptModules` defaults to `['bcrypt', 'bcryptjs']`, and a configured list replaces the default rather than adding to it, so `['@node-rs/bcrypt']` tracks only that module.

  The rule is not in `recommended`, so a project spreading `recommended` sees no new errors. Enable it with `'noctcore-security/bcrypt-rounds-min': 'error'`, or with your own minimum.

  </details>

- `@noctcore/lint-meta-rules`: Add the `eslint-rules-not-weakened` rule and its factory `createEslintRulesNotWeakenedRule`, exported from `@noctcore/lint-meta-rules/resolved-config` beside `eslint-config-no-warn`. ([#238](https://github.com/noctcore/eslint-plugins/pull/238))

  <details><summary>Details</summary>

  Add the `eslint-rules-not-weakened` rule and its factory `createEslintRulesNotWeakenedRule`, exported from `@noctcore/lint-meta-rules/resolved-config` beside `eslint-config-no-warn`. It takes a `pinned` map of rule id to the minimum the rule must hold, as a severity (`'error'`) or a severity plus option keys that must match (`['error', { assertionStyle: 'never' }]`), resolves each package's effective flat config per probe file through ESLint, and reports a pinned rule that is absent, off, below its pinned severity, or carries a different value for a pinned option key. Option keys the pin does not list are free. Because it reads the resolved config, it catches a spread preset or a later override block that weakens a pin, which a text scan of the config cannot see. `exemptProbes` (globs over the probe paths, such as `**/*.test.ts`) skips file shapes that relax a rule on purpose, and `packages`, `configFiles`, `probes` and `ciCritical` share the defaults of `eslint-config-no-warn`. Like that rule it fails closed when a config cannot be resolved, and it needs the optional `eslint` peer.

  The factory is not part of `RULE_FACTORIES` or `createAllRules()`, and it does nothing without `pinned`, so no existing caller sees new violations. lint-meta has no `recommended` preset.

  </details>

- `@noctcore/eslint-plugin-contracts`: Add `route-params-validated`, an opt-in rule that reports a route call (`get`, `post`, `put`, `patch`, `delete` or `all` with a literal path) on a router the file proves, `new Hono()` or a `const` bound to one, when the path declares `:name` parameters and no argument in the chain is a param validator. ([#245](https://github.com/noctcore/eslint-plugins/pull/245))

  <details><summary>Details</summary>

  Add `route-params-validated`, an opt-in rule that reports a route call (`get`, `post`, `put`, `patch`, `delete` or `all` with a literal path) on a router the file proves, `new Hono()` or a `const` bound to one, when the path declares `:name` parameters and no argument in the chain is a param validator. A call to a name in `validators` (default `param`, so `v.param(Schema)` counts) or to a name in `validatorFactories` (default `zValidator` and `validator`) whose first argument is `'param'` counts as one; `routerNames` (default none) adds identifier names treated as routers. A `.use(...)` call carrying a param validator on the same router binding silences its routes. The rule is in neither `recommended` nor `strict`, so a project spreading either preset sees no new errors.

  </details>

- `@noctcore/eslint-plugin-contracts`: Add `route-handler-order`, an opt-in rule that reports an argument of a route method call (`get`, `post`, `put`, `patch`, `delete`, `all` with a literal path) that comes after an argument of a later group, so an auth check cannot sit behind a body validator and a docs middleware cannot sit behind the handler. ([#240](https://github.com/noctcore/eslint-plugins/pull/240))

  <details><summary>Details</summary>

  Add `route-handler-order`, an opt-in rule that reports an argument of a route method call (`get`, `post`, `put`, `patch`, `delete`, `all` with a literal path) that comes after an argument of a later group, so an auth check cannot sit behind a body validator and a docs middleware cannot sit behind the handler. It needs `groups`, an ordered list of `{ name, callees }`, and does nothing without it; the last argument is the handler and is never classified. The rule is in neither `recommended` nor `strict`, so a project spreading either preset sees no new errors.

  </details>

- `@noctcore/eslint-plugin-contracts`: Add `describe-auth-matches-middleware`, an opt-in rule that reads the docs call of a route method call (`describe({ auth: 'session' })`, with `get`, `post`, `put`, `patch`, `delete` or `all` and a literal path) and checks it against the chain: it reports a declared kind whose middleware is missing, middleware that is mapped only to another kind, and a declared kind that is not a key of `map`. ([#244](https://github.com/noctcore/eslint-plugins/pull/244))

  <details><summary>Details</summary>

  Add `describe-auth-matches-middleware`, an opt-in rule that reads the docs call of a route method call (`describe({ auth: 'session' })`, with `get`, `post`, `put`, `patch`, `delete` or `all` and a literal path) and checks it against the chain: it reports a declared kind whose middleware is missing, middleware that is mapped only to another kind, and a declared kind that is not a key of `map`. It needs `map`, from each auth kind to the middleware names that satisfy it, and does nothing without it; `docsCallee` and `authProperty` change which call and property are read. The rule is in neither `recommended` nor `strict`, so a project spreading either preset sees no new errors.

  </details>

- `@noctcore/eslint-plugin-nestjs`: Add `job-options-must-set-attempts`, an opt-in rule that reports a BullMQ `<queue>.add(name, data, options)` or `<queue>.addBulk([...])` job whose options and queue defaults set no `attempts`, so a single transient failure would lose the job. ([#246](https://github.com/noctcore/eslint-plugins/pull/246))

  <details><summary>Details</summary>

  Add `job-options-must-set-attempts`, an opt-in rule that reports a BullMQ `<queue>.add(name, data, options)` or `<queue>.addBulk([...])` job whose options and queue defaults set no `attempts`, so a single transient failure would lose the job. The call's options are laid over the `defaultJobOptions` of a `new Queue(...)` imported from `bullmq` and stored in the same binding in the same file; defaults set anywhere else are not seen. With `requireBackoff` (default `true`), a number `attempts` other than `1` must also come with a `backoff`. Options or `addBulk` jobs that are not object literals, a spread that may hold the missing key, an `attempts` that is not a number literal and any `FlowProducer` call are skipped; in `addBulk`, only the elements of the list (or what a `map` / `flatMap` callback returns) count as jobs; `queuePattern` picks which receivers count as queues, as in the other queue rules. The rule is not in `recommended`, so it adds no errors to a project spreading `recommended`.

  The shared `this` resolver no longer throws on a `this` at the top level of a file, which crashed `worker-must-listen-failed` on code such as `this.worker.on('failed', handler)` outside a class. Such a file now lints instead of failing with a crash, so `worker-must-listen-failed` can report it as it would any other file, for example `missingListener` on a top-level `this.worker = new Worker(...)` with no `failed` listener.

  </details>

- `@noctcore/eslint-plugin-nestjs`: Add `queue-options-must-set-retention`, an opt-in rule that reports a BullMQ `<queue>.add(name, data, options)` job whose options and queue defaults leave out `removeOnComplete` or `removeOnFail`, so finished jobs would pile up in Redis. ([#247](https://github.com/noctcore/eslint-plugins/pull/247))

  <details><summary>Details</summary>

  Add `queue-options-must-set-retention`, an opt-in rule that reports a BullMQ `<queue>.add(name, data, options)` job whose options and queue defaults leave out `removeOnComplete` or `removeOnFail`, so finished jobs would pile up in Redis. One report per call names every missing key, and the `require` option (default both keys) narrows which keys are checked. A literal `false` counts as set, since keeping finished jobs on purpose is a valid choice; only a missing key, or a value of `undefined`, is reported. The call's options are laid over the `defaultJobOptions` of a `new Queue(...)` imported from `bullmq` and stored in the same binding in the same file; defaults set anywhere else (`BullModule.registerQueue`, another file) are not seen. Options or `defaultJobOptions` that are not object literals, a spread that may hold the key, `addBulk` calls and flow objects passed to `add` are skipped; `queuePattern` picks which receivers count as queues, as in the other queue rules. The rule is not in `recommended`, so a project spreading `recommended` sees no new errors.

  </details>

- `@noctcore/eslint-plugin-nestjs`: Add `worker-concurrency`, an opt-in rule that reports a literal BullMQ worker `concurrency` of 0 or below (`0`, `-0`, `-1`) or that is not a whole number (`2.5`), in the options of a `new Worker(name, processor, options)` imported from `bullmq` (renamed imports count, a `Worker` from elsewhere does not) and in the second argument of `@Processor(queue, options)`. ([#248](https://github.com/noctcore/eslint-plugins/pull/248))

  <details><summary>Details</summary>

  Add `worker-concurrency`, an opt-in rule that reports a literal BullMQ worker `concurrency` of 0 or below (`0`, `-0`, `-1`) or that is not a whole number (`2.5`), in the options of a `new Worker(name, processor, options)` imported from `bullmq` (renamed imports count, a `Worker` from elsewhere does not) and in the second argument of `@Processor(queue, options)`. With `requireExplicit` (default `false`), a worker whose options literal has no `concurrency` key, or that has no options, is reported too. Values that are not number literals (identifiers, member accesses, calls, strings), options passed by name, a spread that may hold the key, `new bullmq.Worker(...)` through a namespace import, the `worker.concurrency = n` setter and the first-argument object of `@Processor({ name, ... })` are skipped. The rule is not in `recommended`, so a project spreading `recommended` sees no new errors; turn it on with `'noctcore-nestjs/worker-concurrency': 'error'`.

  </details>

- `@noctcore/eslint-plugin-nestjs`: Add `redis-client-from-factory`, an opt-in rule that reports a `new Redis(...)` or `new IORedis(...)`, and the inline `connection: { ... }` object of a BullMQ `new Queue(name, options)` or `new Worker(name, processor, options)`, whose options do not come from a configured factory call. ([#249](https://github.com/noctcore/eslint-plugins/pull/249))

  <details><summary>Details</summary>

  Add `redis-client-from-factory`, an opt-in rule that reports a `new Redis(...)` or `new IORedis(...)`, and the inline `connection: { ... }` object of a BullMQ `new Queue(name, options)` or `new Worker(name, processor, options)`, whose options do not come from a configured factory call. A factory call is accepted directly or as a spread inside an object literal (`new Redis(getRedisOptions())`, `new Redis({ ...getRedisOptions(), db: 1 })`). A client with no argument, a literal or template literal, a call to an unlisted function, or an object literal with no factory spread is reported; an identifier or member expression is not followed and not reported. `Queue` and `Worker` are recognised by their `bullmq` import, renamed or not. The rule needs `factoryFunctions` (the names of your options factories) and does nothing until it is set; `clientClasses` replaces the default `Redis`, `IORedis`, and `allowIn` replaces the default of test files, so add the module that defines the factory to it. The rule is not in `recommended`, so a project spreading `recommended` sees no new errors.

  </details>

- `@noctcore/eslint-plugin-security`: Add the opt-in `auth-cookie-flags` rule. ([#250](https://github.com/noctcore/eslint-plugins/pull/250))

  <details><summary>Details</summary>

  Add the opt-in `auth-cookie-flags` rule. It reports an auth cookie written without safe flags, in five call shapes: `cookie.<name>.set(opts)`, a bare `set(name, value, opts)`, `<any>.setCookie(name, value, opts)` (Fastify), `<any>.cookie(name, value, opts)` (Express) and `cookies().set(name, value, opts)` (Next.js, awaited or not). The cookie name must be a static string. `httpOnly` passes only as literal `true`; `secure` passes as literal `true` or any non-literal (such as `isProd`); `sameSite` passes as `'lax'`, `'strict'` or `'none'` in any case, or as a non-literal, and `sameSite: 'none'` also needs literal `secure: true`. Each missing or wrong flag draws its own report naming the flag; a non-auth name, a non-literal name and a `set` on any other receiver (such as a `Map`) are left alone.

  Four options: `require` (default all three flags) narrows the flags checked; `authCookieNames` (default `['auth_token', 'session', 'sid', 'authToken']`, exact match) is replaced, not extended, by a configured list; `authCookiePattern` (unset by default) is a regular-expression source whose matches are checked in addition to `authCookieNames`; `trustedConfigNames` (default `[]`) names shared cookie configs, so a spread of one, or a whole options argument named there, counts as setting every flag the object does not write itself, while a flag written next to it (such as `httpOnly: false`) is still reported.

  The rule is not in `recommended`, so a project spreading `recommended` sees no new errors. Enable it with `'noctcore-security/auth-cookie-flags': 'error'`, or with your own options.

  </details>

- `@noctcore/lint-meta-rules`: Add the `github-actions-security-no-cancel` rule and its factory `createGithubActionsSecurityNoCancelRule`. ([#251](https://github.com/noctcore/eslint-plugins/pull/251))

  <details><summary>Details</summary>

  Add the `github-actions-security-no-cancel` rule and its factory `createGithubActionsSecurityNoCancelRule`. It reports a literal `cancel-in-progress: true` (`true`, `True` or `TRUE`, quoted or not) in a workflow-level or job-level `concurrency`, written as a block or as a flow mapping, in a security scan workflow, because a newer run then cancels the scan part way and a commit can merge with no finished scan. Only workflows whose file base name matches `securityWorkflowPattern` (default `/security|sast|secrets|codeql|scan/iu`) are read. An expression value, the string form `concurrency: ${{ github.workflow }}`, and `cancel-in-progress` text outside a `concurrency` mapping are left alone. It takes `workflowGlobs` (default `.github/workflows/*.y(a)ml`), `securityWorkflowPattern` and `ciCritical` (default `true`). lint-meta has no `recommended` preset, and a caller that picks factories one by one sees nothing new. The factory is part of `RULE_FACTORIES`, so `createAllRules()` now includes it: a caller of `createAllRules()` sees a new violation only on a security-named workflow that sets `cancel-in-progress: true`.

  </details>

- `@noctcore/lint-meta-rules`: Add the `github-actions-concurrency-explicit` rule and its factory `createGithubActionsConcurrencyExplicitRule`. ([#252](https://github.com/noctcore/eslint-plugins/pull/252))

  <details><summary>Details</summary>

  Add the `github-actions-concurrency-explicit` rule and its factory `createGithubActionsConcurrencyExplicitRule`. It reports a workflow-level or job-level `concurrency` mapping, written as a block or as a flow mapping, that has no `cancel-in-progress`, because whether a newer run cancels the running one is then left to GitHub's default instead of a stated choice. A `cancel-in-progress` with any value (`true`, `false`, or a `${{ }}` expression), a `concurrency` key nested deeper than a job's own keys, and a flow mapping that wraps over several lines are left alone. The string form `concurrency: ${{ github.workflow }}-${{ github.ref }}` passes by default and is reported at both levels when `requireMappingForm: true`. It takes `workflowGlobs` (default `.github/workflows/*.y(a)ml`), `requireMappingForm` (default `false`) and `ciCritical` (default `true`). lint-meta has no `recommended` preset, and a caller that picks factories one by one sees nothing new. The factory is part of `RULE_FACTORIES`, so `createAllRules()` now includes it: a caller of `createAllRules()` sees new violations on any `concurrency` mapping without `cancel-in-progress`. `github-actions-security-no-cancel` now reads `concurrency` through a shared reader, with no change in what it reports.

  </details>

- `@noctcore/lint-meta-rules`: Add the `github-actions-pip-install-pinned` rule and its factory `createGithubActionsPipInstallPinnedRule`. ([#253](https://github.com/noctcore/eslint-plugins/pull/253))

  <details><summary>Details</summary>

  Add the `github-actions-pip-install-pinned` rule and its factory `createGithubActionsPipInstallPinnedRule`. It reports each bare package of a `pip install`, `pip3 install`, `python -m pip install`, `python3 -m pip install`, `uv pip install` or `pipx install` in a workflow `run:` step, inline or in a block, and a `>=` or `~=` range with a message that asks for `==`, because an unpinned install resolves to whatever release is newest on the day CI runs. `\` line continuations are joined, and a command stops at `&&`, `||`, `;` and `|`. Flags, the value of a flag that takes one (`-r`, `-c`, `-i`, `--index-url`, `-t` and the like), tokens with `/`, `.txt` arguments, `.`, `-e .`, and a package that is a shell variable or a `${{ }}` expression are left alone, and `pkg[extra]==1.0` and `pkg==${VAR}` count as pinned. It takes `workflowGlobs` (default `.github/workflows/*.y(a)ml`), `installers` (replaces the default list) and `ciCritical` (default `false`). lint-meta has no `recommended` preset, and a caller that picks factories one by one sees nothing new. The factory is part of `RULE_FACTORIES`, so `createAllRules()` now runs it, but with `ciCritical` false by default its findings print as `[info]` lines and no project sees a new CI failure unless it passes `ciCritical: true`.

  </details>

- `@noctcore/lint-meta-rules`: Add the `github-actions-paths-filter-permissions` rule and its factory `createGithubActionsPathsFilterPermissionsRule`.

  <details><summary>Details</summary>

  Add the `github-actions-paths-filter-permissions` rule and its factory `createGithubActionsPathsFilterPermissionsRule`. It reports a job that runs a paths-filter action (`dorny/paths-filter` by default, matched on the action name before `@`) when the job's effective `permissions:` does not grant `pull-requests` at `read` or `write`, the grant that action needs to read a pull request's changed files; without it the job fails with "Resource not accessible by integration". Permissions are resolved per job: a job-level block replaces the workflow-level one entirely, so a job that adds `contents: read` for itself loses a workflow-level `pull-requests: read`. Block mappings, single-line flow mappings, `{}`, `read-all` and `write-all` are read; a job with no `permissions:` at either level is reported as falling back to the repository default permissions. A flow mapping that wraps over several lines is left alone. It takes `filterActions` (default `['dorny/paths-filter']`), `workflowGlobs` (default `.github/workflows/*.y(a)ml`) and `ciCritical` (default `true`). lint-meta has no `recommended` preset, and a caller that picks factories one by one sees nothing new. The factory is part of `RULE_FACTORIES`, so `createAllRules()` now includes it: a caller of `createAllRules()` sees new violations on any filter job without `pull-requests: read`. The workflow reader also gains a per-job permissions reader, with no change in what the existing rules report.

  </details>

- `@noctcore/lint-meta-rules`: Add the `github-actions-self-hosted-fork-guard` rule and its factory `createGithubActionsSelfHostedForkGuardRule`. ([#255](https://github.com/noctcore/eslint-plugins/pull/255))

  <details><summary>Details</summary>

  Add the `github-actions-self-hosted-fork-guard` rule and its factory `createGithubActionsSelfHostedForkGuardRule`. It reports a `runs-on` that selects the `self-hosted` label (as a scalar, a flow list, a block list, a `labels:` mapping, or a quoted literal inside an expression), or an expression listed in `selfHostedExpressions`, in a workflow triggered by `pull_request` (as `on: pull_request`, a list, or a mapping key), when the `runs-on` value does not contain the fork guard, because a pull request from a fork would then run its code on the self-hosted runner. The guard is matched as a substring of `runs-on`, ignoring whitespace. A `pull_request_target` trigger, a GitHub-hosted label, an unlisted expression and a guarded `runs-on` are left alone, and a job-level `if:` guard does not count as the guard. It takes `workflowGlobs` (default `.github/workflows/*.y(a)ml`), `selfHostedExpressions` (default `[]`), `forkGuard` (default `!github.event.pull_request.head.repo.fork`) and `ciCritical` (default `true`). lint-meta has no `recommended` preset, and a caller that picks factories one by one sees nothing new. The factory is part of `RULE_FACTORIES`, so `createAllRules()` now includes it: a caller of `createAllRules()` sees a new violation on a `pull_request` workflow that runs on a self-hosted runner without the fork guard.

  </details>

- `@noctcore/eslint-plugin-query`: Add the opt-in `prefix-query-key-must-use-set-queries-data` rule. ([#256](https://github.com/noctcore/eslint-plugins/pull/256))

  <details><summary>Details</summary>

  Add the opt-in `prefix-query-key-must-use-set-queries-data` rule. In a file where a query hook (`useQuery`, `useInfiniteQuery`, `useSuspenseQuery`, `useSuspenseInfiniteQuery` or `queryOptions`) builds its key as `[...PREFIX, extra]`, it reports `setQueryData(PREFIX, ...)` and `getQueryData(PREFIX)`, which address an exact key no hook reads, and suggests `setQueriesData` / `getQueriesData`. The rule stays silent when the bare `PREFIX` is itself the `queryKey` of a hook in the file, and it never reports `cancelQueries`, `removeQueries`, `resetQueries` or `invalidateQueries`. The analysis is per file and lexical, which the rule doc states. `methods` replaces the default exact-key methods and `queryHooks` adds hook names.

  The rule is not in `recommended`, so a project spreading `recommended` sees no new errors. Enable it with `'noctcore-query/prefix-query-key-must-use-set-queries-data': 'error'`.

  </details>

- `@noctcore/eslint-plugin-query`: Add the opt-in `query-fn-must-not-swallow-error` rule. ([#257](https://github.com/noctcore/eslint-plugins/pull/257))

  <details><summary>Details</summary>

  Add the opt-in `query-fn-must-not-swallow-error` rule. It reports a `return <value>` inside a `catch` clause of an inline `queryFn`, and a `.catch(() => value)` handler that returns a value on the promise the `queryFn` returns, because either turns a failed request into cached data: the query reports success, never reaches its error state and never retries. It reads `useQuery`, `useInfiniteQuery`, `useSuspenseQuery`, `useSuspenseInfiniteQuery`, `queryOptions` and each element of `useQueries({ queries: [...] })`. A rethrow, `Promise.reject(...)`, a bare or `undefined` return, a return inside a nested function, and a `queryFn` given by name are left alone.

  `allowComment` (default `allow-silent`) sets the escape marker: a `// allow-silent: <reason>` comment with a non-empty reason on the line directly above the reported node silences it. `queryFnProperties` (default `['queryFn']`) lists the option keys that are checked, and a configured list replaces the default rather than adding to it.

  The rule is not in `recommended`, so a project spreading `recommended` sees no new errors. Enable it with `'noctcore-query/query-fn-must-not-swallow-error': 'error'`.

  </details>

- `@noctcore/lint-meta-rules`: Add the opt-in `test-files-require-source-sibling` rule and its factory `createTestFilesRequireSourceSiblingRule`, the complement of `test-sibling-enforcement`. ([#258](https://github.com/noctcore/eslint-plugins/pull/258))

  <details><summary>Details</summary>

  Add the opt-in `test-files-require-source-sibling` rule and its factory `createTestFilesRequireSourceSiblingRule`, the complement of `test-sibling-enforcement`. It reports a colocated test whose source is missing: for each test under `roots`, the longest matching entry of `testSuffixes` is removed to get the base, and the test is reported when no `<base><ext>` exists for any entry of `sourceExtensions` and, with `directoryModules`, no `<base>/index<ext>` either. A folder with no `index` file does not count as the source. Tests outside every root, names with a suffix that is not listed (`.spec.ts` by default), paths under `node_modules` or `dist`, and tests matched by `ignore` are left alone. It takes `roots` (default `['src']`, globs such as `packages/*/src` allowed), `testSuffixes` (default `['.test.ts', '.test.tsx']`), `sourceExtensions` (default `['.ts', '.tsx', '.mts', '.cts', '.js']`), `ignore` (default `[]`), `directoryModules` (default `true`) and `ciCritical` (default `true`).

  The factory is part of `RULE_FACTORIES` and is listed in the new `OPT_IN_RULE_IDS` export. `createAllRules()` takes a new optional argument, `createAllRules({ optIn: ['test-files-require-source-sibling'] })`, that adds named opt-in rules; a bare `createAllRules()` skips every id in `OPT_IN_RULE_IDS` and returns the same rules as before. lint-meta has no `recommended` preset. A bare `createAllRules()` call and a caller that picks factories one by one see no new violations. Code that builds the catalog by iterating `RULE_FACTORIES` or `RULE_IDS` itself (for example to drop one rule) now also builds this rule, which fails CI by default and reports any test in `src` with no source beside it, such as `src/__tests__/foo.test.ts`: filter out `OPT_IN_RULE_IDS` in that loop to keep the previous set.

  </details>

### Fixes

- `@noctcore/lint-meta-rules`: Require `@noctcore/harness` `^0.6.0` (was `^0.3.0`), so a consumer that also installs the harness gets one copy instead of a second, older one nested under this package. ([#261](https://github.com/noctcore/eslint-plugins/pull/261))

  <details><summary>Details</summary>

  Require `@noctcore/harness` `^0.6.0` (was `^0.3.0`), so a consumer that also installs the harness gets one copy instead of a second, older one nested under this package. Every harness import in the package (`IMetaRule`, `IMetaCtx`, `IViolation`, `DEFAULT_BASELINE_DIR`, `isGrandfathered`, `loadBaseline`) is unchanged in 0.6.0. The one visible change is that the default baseline directory of `file-size-ratchet` follows the harness constant, which is now `.noctcore/lint-meta/baselines`: a baseline that still lives under `.nightcore/lint-meta/baselines` is read with a deprecation warning until harness 1.0, and one present in both places is an error. Set `baselineDir` to pin a location. The README, the site and the rule description now name `.noctcore/`.

  </details>

## 2026-11-12

Published `@noctcore/eslint-plugin-architecture` 1.1.0, `@noctcore/eslint-plugin-contracts` 1.1.0, `@noctcore/eslint-plugin-nestjs` 0.2.0, `@noctcore/eslint-plugin-query` 0.2.0, `@noctcore/eslint-plugin-react` 1.1.0 and `@noctcore/lint-meta-rules` 1.1.0.

### New

- `@noctcore/eslint-plugin-nestjs`: Add two BullMQ worker rules, both on in `recommended` at `error`. A project spreading `recommended` will see new errors. ([#234](https://github.com/noctcore/eslint-plugins/pull/234))

  <details><summary>Details</summary>

  `worker-must-listen-failed` reports a `new Worker(...)` imported from `bullmq` (renamed imports included) that has no `.on('failed', ...)` listener in the same file, and a `new Worker(...)` written as a bare statement with nothing chained on it. A listener chained on the constructor or attached through the same binding (`worker.on(...)`, `this.worker.on(...)`, `addListener` and `prependListener` too) anywhere in the file counts, and so does a worker that is returned, passed to a function or stored in another binding. Bindings are resolved through scope, so two workers named `worker` in different functions are checked apart, while `this.worker` is shared with a base class or subclass declared in the same file, so a base service that wires the listeners covers its subclass's worker. A worker held in a field of a class whose base comes from another module is not reported, since that base may listen. A listener whose event name is not a static string (an enum member, a loop variable) counts for every event. NestJS `@Processor` classes extending `WorkerHost` are not affected. To fix a report, add `worker.on('failed', (job, err) => logger.error({ jobId: job?.id, err }))` or chain it on the constructor. The `requiredEvents` option (default `['failed']`) can ask for more events.

  `worker-must-implement-close` reports a class that creates a `bullmq` `Worker` in an instance field (a field initialiser, or `this.worker = new Worker(...)` in a method) when none of its close methods calls `this.worker.close()`, directly, through a local alias (`const self = this` included) or through a helper method it calls on `this` or `super`. A worker the close method passes to a function (`closeQuietly(this.worker)`) or puts in an array literal counts as closed there. A close method inherited from a base class in the same file counts; a class extending a base from another module or a `declare class`, or with an abstract close method, is not reported. The default close methods are `close`, `shutdown`, `dispose`, `onModuleDestroy`, `onApplicationShutdown` and `beforeApplicationShutdown`; `closeMethodNames` replaces the list. To fix a report, add `async onModuleDestroy() { await this.worker.close(); }`.

  To keep the old behaviour, turn either rule off after spreading the preset: `'noctcore-nestjs/worker-must-listen-failed': 'off'` or `'noctcore-nestjs/worker-must-implement-close': 'off'`.

  </details>

- `@noctcore/lint-meta-rules`: Add the `github-actions-expression-syntax` rule and its factory `createGithubActionsExpressionSyntaxRule`. ([#235](https://github.com/noctcore/eslint-plugins/pull/235))

  <details><summary>Details</summary>

  Add the `github-actions-expression-syntax` rule and its factory `createGithubActionsExpressionSyntaxRule`. It reports a `${{` immediately followed by another `{` (the `${{{name}}}` slip in an f-string or script) and a `${{` with no closing `}}`, which make GitHub reject the whole workflow before any job runs. A folded, literal, plain or quoted scalar that wraps over several lines is read as one unit, so an expression may close on a later line of the same scalar, a quoted `}}` inside an expression is string text, and a `${{` in a YAML comment is checked like any other text. It takes `workflowGlobs` (default `.github/workflows/*.y(a)ml`) and `ciCritical` (default `true`). The factory is part of `RULE_FACTORIES`, so `createAllRules()` now includes it: a caller of `createAllRules()` will see new violations on a workflow with a malformed `${{`. lint-meta has no `recommended` preset, and a caller that picks factories one by one sees nothing new.

  </details>

- `@noctcore/eslint-plugin-query`: Add the opt-in rule `query-key-must-be-constant`. ([#209](https://github.com/noctcore/eslint-plugins/pull/209))

  <details><summary>Details</summary>

  Add the opt-in rule `query-key-must-be-constant`. It flags an inline key array that starts with a string or template literal, in the `queryKey` or `mutationKey` of `useQuery`, `useInfiniteQuery`, `useSuspenseQuery`, `useSuspenseInfiniteQuery`, `useMutation`, `queryOptions` and each element of `useQueries({ queries })`, and in `invalidateQueries`, `setQueryData`, `removeQueries`, `getQueryData` and `prefetchQuery`, both as a filter object and as a positional first argument. Constants, key factory calls, arrays that start with a spread and test files are left alone; `keyHookNames`, `clientMethodNames` and `allowIn` adjust the scope. The rule is not in `recommended`, so a project spreading `recommended` sees no new errors.

  </details>

- `@noctcore/eslint-plugin-contracts`: `no-direct-process-env` gains a `sources` option. ([#208](https://github.com/noctcore/eslint-plugins/pull/208))

  <details><summary>Details</summary>

  `no-direct-process-env` gains a `sources` option. Its values are `process.env` and `import.meta.env`, and it defaults to `['process.env']`, so existing configs behave exactly as before. With `import.meta.env` listed, the rule reports dot access, `import.meta['env']`, destructuring and bare reads, and never reports Vite's build constants `MODE`, `DEV`, `PROD`, `SSR` and `BASE_URL`. The report message now names the source that was read, with identical text under the default. A project spreading `recommended` sees no new errors.

  </details>

- `@noctcore/eslint-plugin-contracts`: Add `zod-field-describe`, an opt-in rule that reports a property of a `z.object` (or an `.extend` shape) whose schema has no `.describe('...')` and no `.meta({ description })`, so generated JSON Schema, tool definitions and API docs have text for every field. ([#210](https://github.com/noctcore/eslint-plugins/pull/210))

  <details><summary>Details</summary>

  Add `zod-field-describe`, an opt-in rule that reports a property of a `z.object` (or an `.extend` shape) whose schema has no `.describe('...')` and no `.meta({ description })`, so generated JSON Schema, tool definitions and API docs have text for every field. It takes `zodIdentifiers` and `allowSchemaReferences` (default `true`, which leaves a field that is another schema, such as `user: UserSchema`, to that schema's own description). The rule is in neither `recommended` nor `strict`, so a project spreading either preset sees no new errors; enable it under a `files` glob for your schema modules.

  </details>

- `@noctcore/eslint-plugin-contracts`: `schema-enum-field-consistency` gains a `compareEnumValues` option (default `false`). ([#207](https://github.com/noctcore/eslint-plugins/pull/207))

  <details><summary>Details</summary>

  `schema-enum-field-consistency` gains a `compareEnumValues` option (default `false`). When on, it reports a field whose `z.enum` value lists differ between two schemas of one file. Only literal lists are compared: an inline array, or a same-file `const` array or `const` enum schema. A project spreading `recommended` or `strict` sees no new errors, because the option is off by default.

  </details>

- `@noctcore/eslint-plugin-architecture`: Add the opt-in `file-naming-pattern` rule. ([#214](https://github.com/noctcore/eslint-plugins/pull/214))

  <details><summary>Details</summary>

  Add the opt-in `file-naming-pattern` rule. In folders matched by `folders`, a file's basename must match `pattern`, a regular expression in which every `{folder}` stands for the file's immediate parent folder name (escaped), so `account/account.routes.ts` passes `^{folder}(\.[a-z-]+)?\.ts$` and `account/routes.ts` is reported with the expected pattern in the message. Files whose parent folder does not match, and files matched by `allowIn`, are never reported, and an invalid `pattern` is reported as a configuration problem instead of throwing. The rule does nothing until `folders` and `pattern` are set and is in neither preset, so a project spreading `recommended` or `strict` sees no new errors.

  </details>

- `@noctcore/eslint-plugin-architecture`: `single-semantic-module` gains a `schemaFactories` option, for example `['errorOf']`. ([#206](https://github.com/noctcore/eslint-plugins/pull/206))

  <details><summary>Details</summary>

  `single-semantic-module` gains a `schemaFactories` option, for example `['errorOf']`. A call rooted at a listed name, such as `export const NotFound = errorOf('not-found')`, counts as `schema` instead of `constant`, so a schemas-only module built with a local helper is no longer reported as mixing kinds. The default is an empty list, so existing configs behave exactly as before. The rule ships `off` in `recommended`, so a project spreading `recommended` sees no new errors.

  </details>

- `@noctcore/eslint-plugin-react`: New rule `max-state-per-hook`, on in `strict` at `error` and left out of `recommended`. ([#190](https://github.com/noctcore/eslint-plugins/pull/190))

  <details><summary>Details</summary>

  In hook files (`*.hooks.ts` and `*.hooks.tsx` by default), it caps the `useState` / `useReducer`
  slots one `use*` hook keeps (`max`, default 4; a private sub-hook has its own budget, and a frozen
  `const [x] = useState(init)` is skipped unless `countFrozen` is set), and the distinct `useState`
  setters one function nested in a hook calls (`maxSettersPerFunction`, default 3, `0` turns it off).
  `useRef`, query and mutation hooks, `dispatch`, and setters from props or context are not counted.
  The file gate is `hookFileSuffixes`, also accepted as `fileSuffixes` (the name `max-hooks-per-file`
  uses); when both are set they are combined.

  A project that spreads `recommended` sees no change. A project that spreads `strict` can see new
  errors on hooks that keep more than four pieces of state or set more than three of them in one
  handler; raise the options or turn the rule off to keep the previous behaviour.

  </details>

### Fixes

- `@noctcore/eslint-plugin-contracts`: Fix two gaps in `zod-field-describe`: a field built from a member chain on the zod namespace (`z.coerce.string().min(1)`, `z.iso.date()`) was skipped and now needs a description, and a description inside the first argument of `z.optional(...)` or `z.nullable(...)` is now found instead of reported as missing. ([#233](https://github.com/noctcore/eslint-plugins/pull/233))

  <details><summary>Details</summary>

  Fix two gaps in `zod-field-describe`: a field built from a member chain on the zod namespace (`z.coerce.string().min(1)`, `z.iso.date()`) was skipped and now needs a description, and a description inside the first argument of `z.optional(...)` or `z.nullable(...)` is now found instead of reported as missing. The rule is in no preset, so a project spreading `recommended` sees no new errors; a project that enabled it may see new reports on undescribed `z.coerce` fields.

  </details>

## 2026-11-10

Published `@noctcore/eslint-plugin-architecture` 1.0.0, `@noctcore/eslint-plugin-async-safety` 1.0.0, `@noctcore/eslint-plugin-code-quality` 1.0.0, `@noctcore/eslint-plugin-contracts` 1.0.0, `@noctcore/eslint-plugin-dates` 0.1.0, `@noctcore/eslint-plugin-electron` 0.1.0, `@noctcore/eslint-plugin-llm` 0.1.3, `@noctcore/eslint-plugin-monorepo` 1.0.0, `@noctcore/eslint-plugin-nestjs` 0.1.0, `@noctcore/eslint-plugin-observability` 1.0.0, `@noctcore/eslint-plugin-prisma` 1.0.0, `@noctcore/eslint-plugin-query` 0.1.0, `@noctcore/eslint-plugin-react` 1.0.0, `@noctcore/eslint-plugin-rsc` 0.1.3, `@noctcore/eslint-plugin-security` 1.0.0, `@noctcore/eslint-utils` 0.2.0 and `@noctcore/lint-meta-rules` 1.0.0.

### Behaviour changes and actions needed

- `@noctcore/eslint-plugin-architecture`, `@noctcore/eslint-plugin-async-safety`, `@noctcore/eslint-plugin-code-quality`, `@noctcore/eslint-plugin-contracts`, `@noctcore/eslint-plugin-monorepo`, `@noctcore/eslint-plugin-observability`, `@noctcore/eslint-plugin-prisma`, `@noctcore/eslint-plugin-react`, `@noctcore/eslint-plugin-security`, `@noctcore/lint-meta-rules`: First stable release. ([#185](https://github.com/noctcore/eslint-plugins/pull/185))

  <details><summary>Details</summary>

  First stable release. These plugins are used by real projects and their presets follow the settled policy: `recommended` holds rules that are safe for any repo, and house conventions moved to `strict` in the plugins that have them (architecture, code-quality, contracts, react). From 1.0 on, a rule entering `recommended` or a rule's default becoming stricter is a major change, so a caret range on 1.x keeps getting fixes and new opt-in rules without surprise errors.

  Peer ranges stay at `eslint >=9.0.0 <11` and `typescript >=5.0.0 <7`. Renamed options and merged rules keep their old names as deprecated aliases through 1.x.

  </details>

### New

- `@noctcore/eslint-plugin-architecture`, `@noctcore/eslint-plugin-contracts`, `@noctcore/eslint-plugin-prisma`, `@noctcore/eslint-utils`: File exemptions are now called `allowIn` in every plugin, like the rules that already used that name (code-quality, react, dates, electron, prisma `tenant-scoped-tables-require-where` and `soft-deletable-tables-require-deleted-at`). ([#180](https://github.com/noctcore/eslint-plugins/pull/180))

  <details><summary>Details</summary>

  | Rule | New option | Deprecated alias |
  | --- | --- | --- |
  | architecture `barrel-purity` | `allowIn` | `allow` |
  | architecture `colocated-test-required` | `allowIn` | `ignore` |
  | architecture `component-folder-structure` | `allowIn` (default `['**/ui/**']`) | `ignorePaths` |
  | architecture `filename-matches-export` | `allowIn` | `ignore` |
  | architecture `index-must-reexport-default` | `allowIn` | `ignorePaths` |
  | contracts `money-must-be-decimal` | `allowIn` | `allowedFiles` |
  | contracts `no-direct-process-env` | `allowIn` | `allowedFiles` |
  | prisma `no-raw-sql-outside-allowlist` | `allowIn` | `allowedFiles` |
  | prisma `no-unscoped-prisma-outside-allowlist` | `allowIn` | `allowedFiles` |

  Nothing breaks: the old names keep working through 1.x. When both the old name and `allowIn` are set, their globs are combined; when neither is set, the rule's default list applies as before. Scope options that turn a rule on (`include`, `files`) and prisma `restrict-model-writes` `restrictions[].allowedFiles` (who may write a model) keep their names.

  `@noctcore/eslint-utils` adds `resolveAllowIn(options, aliases, defaults)` and `allowInAliasDescription(alias)` for rules that read the option.

  </details>

- `@noctcore/eslint-plugin-architecture`: Add `no-restricted-imports-layered`: import bans declared once as named sets and assigned to file layers. ([#171](https://github.com/noctcore/eslint-plugins/pull/171))

  <details><summary>Details</summary>

  Add `no-restricted-imports-layered`: import bans declared once as named sets and assigned to file layers. Every matching layer adds its sets, so bans merge per file instead of the last config block winning, and static imports, re-exports and dynamic `import()` are all covered. Opt-in, it needs options.

  `component-folder-structure` gains a `requireOwnFolder` option that reports a component file sitting loose in a feature folder instead of in its own `<Name>/<Name>.tsx` folder. Its reports now point at the first line of the file instead of the whole file.

  </details>

- `@noctcore/eslint-plugin-architecture`: **Breaking for configs that spread `recommended`.** New `configs.strict` preset (`noctcore-architecture/strict`): `recommended` plus the house rules. ([#179](https://github.com/noctcore/eslint-plugins/pull/179))

  <details><summary>Details</summary>

  **Breaking for configs that spread `recommended`.** New `configs.strict` preset (`noctcore-architecture/strict`): `recommended` plus the house rules. Every architecture rule encodes a layout convention, so all six rules that `recommended` turned on move to `strict`, and `recommended` now turns nothing on (`single-semantic-module` stays listed at `off`).

  Hits are from linting `apps/*/src` and `packages/*/src` of four consumer monorepos (about 1,800 to 2,500 files each) with the current rules and no inline disables, listed as A / B / C / D.

  - `filename-matches-export`: 527 / 605 / 499 / 428
  - `no-cross-feature-imports`: 252 / 119 / 156 / 29
  - `max-import-depth`: 113 / 1 / 28 / 13
  - `barrel-purity`: 53 / 36 / 0 / 2
  - `index-must-reexport-default`: 0 / 0 / 0 / 197
  - `component-folder-structure`: 0 / 0 / 0 / 0 (pure folder shape)

  To keep linting as before, spread `architecture.configs.strict` where you spread `architecture.configs.recommended`, or enable the rules one by one. A config that sets these rules by name is unaffected.

  </details>

- `@noctcore/eslint-plugin-async-safety`: `no-shared-mutable-module-state` (opt-in, needs `include`) now checks methods of exported classes, which is a new report, so this is a minor bump. ([#162](https://github.com/noctcore/eslint-plugins/pull/162))

  <details><summary>Details</summary>

  - Every method of an exported class is an entry point, async or not: in a DI framework (a NestJS `@Injectable()`) one instance serves every request. `let cache = {}; export class S { set(k, v) { cache[k] = v; } }` is reported. The constructor is skipped (it runs at wiring time), and `this.x` instance state is not a module binding and is not checked. Class expressions, arrow-function properties and private methods count.
  - A function or class exported by a later `export { name }` or `export default name` is checked like an inline export.
  - Internal: the rules walk the parser's visitor keys through `@noctcore/eslint-utils` instead of their own `Object.keys` walker, and `no-leaky-race-timeout` uses the shared `enclosingFunction`. No report changes from that.

  </details>

- `@noctcore/eslint-plugin-async-safety`: Fix false positives and false negatives in five rules. ([#78](https://github.com/noctcore/eslint-plugins/pull/78))

  <details><summary>Details</summary>

  **A project that spreads `recommended` sees new errors from two rules it already runs**, which is why this is a minor bump:

  - `require-fetch-timeout` now reports `fetch(url)` when `url` is a variable. The first argument of `fetch` is the resource, never the options, so the old "it may be an options bag" exemption hid almost every real call. A `Request` built in view (`fetch(new Request(url, { signal }))`, or a `const` initialised that way) is still exempt. `timeout` no longer counts as a bound for the global `fetch`, because `fetch` has no such option: `fetch('/api', { timeout: 5 })` is reported. It still counts for wrappers named in `callees`, and a wrapper's lone non-string argument (`axios(config)`) is still skipped.
  - `no-leaky-race-timeout` now follows a timeout promise held in a `const`: `const timeout = new Promise((_, r) => setTimeout(r, ms)); Promise.race([work, timeout])` is reported like the inline form.

  **Reports less:**

  - `no-concurrent-shared-mutation` reports only when an `await` sits between the read and the write: `total += await size(i)` and `total = await add(total, i)`. `await save(i); done++;` and `const n = await size(i); total += n;` read and write in one synchronous step, cannot lose an update, and are no longer reported. `x++` is never reported.
  - `forward-abort-signal` no longer takes a parameter named `signal` as an `AbortSignal` when its type annotation says otherwise (`process.on('SIGTERM', async (signal: NodeJS.Signals) => ...)`). An untyped `signal` and any annotation that mentions `AbortSignal` are checked as before. Hooking the abort event by hand (`signal.addEventListener('abort', ...)`, `signal.onabort = ...`) now counts as forwarding.

  **Suggestion change:** `prefer-parallel-awaits` (opt-in) still reports a run that carries a type annotation or a comment, but no longer offers the one-line rewrite that would drop them.

  </details>

- `@noctcore/eslint-plugin-code-quality`: Fix false positives and false negatives in five `recommended` rules, and add two editor suggestions. ([#90](https://github.com/noctcore/eslint-plugins/pull/90))

  <details><summary>Details</summary>

  **A project that spreads `recommended` can see new errors**, which is why this is a minor bump:

  - `skipped-tests-need-tracking` reads the tracking marker from comments only. Before, any text in the 30 lines above a skip counted, so a `const BASE = 'http://localhost:3000'` near the top of a test file exempted every skip below it. A marker now has to be in a comment on the skip's line, or in a comment that ends within `lookback` lines above it (the whole run of adjacent comment lines counts, so a URL at the top of a long `//` explanation still works). The `lookback` default drops from 30 to 3. A `node:test` reason given as text (`{ skip: 'https://...' }`) still counts. It now also reports a skip modifier anywhere in the chain: `it.concurrent.skip(...)` and `it.skip.each([...])(...)`. To keep the old window, set `lookback: 30`.
  - `no-bare-date-now` now reports `Date()` called as a function and reads through the global object (`globalThis.Date.now()`, `new window.Date()`).

  **Reports less:**

  - `no-bare-date-now` exempts test files by default (`**/*.{spec,test}.*`, `**/__tests__/**`), like the other allowlisted rules. A project that sets `allowIn` replaces the default and sees no change. The messages no longer present `now()` / `nowMs()` as names the project must have.
  - `skipped-tests-need-tracking` no longer reports Playwright's conditional skip, `test.skip(browserName === 'webkit', 'reason')`. `test.skip()` and `test.skip(true, 'reason')` are still reported.
  - `no-historical-comments` no longer reports `no longer` describing runtime state ("the socket is no longer writable") or `historical` as a domain word ("historical exchange rates"). `we no longer`, `no longer needed/used/required/...` and `historically` are still reported.
  - `no-focused-tests` no longer reports `.only` read as a value (`RuleTester.itOnly = it.only`, the usual Vitest wiring for typescript-eslint's `RuleTester`); a called chain such as `it.only.each([...])(...)` is still reported.
  - `no-pr-reference-comments` no longer reports a bare `#` number with one digit (`step #2`), a leading zero (`#000`), or a following `%` or letter. A new `trackerPatterns` option reports tracker keys such as Jira's (`['(?:OPS|WEB)-\\d+']`); it is empty by default.

  **Suggestions:** `no-focused-tests` suggests removing `.only` (or `fit` to `it`), and `skipped-tests-need-tracking` suggests inserting a `// TODO(@owner):` line above the skip. Both are suggestions, not autofixes.

  </details>

- `@noctcore/eslint-plugin-code-quality`: **Breaking for configs that spread `recommended`.** New `configs.strict` preset (`noctcore-code-quality/strict`): `recommended` plus the house rules. ([#179](https://github.com/noctcore/eslint-plugins/pull/179))

  <details><summary>Details</summary>

  **Breaking for configs that spread `recommended`.** New `configs.strict` preset (`noctcore-code-quality/strict`): `recommended` plus the house rules. `prefer-early-return` (a style preference with no fix) and `no-bare-date-now` (asks for a project clock seam) leave `recommended` and are on in `strict`. `prefer-early-return` is also retyped from `problem` to `suggestion`, since it reports style, not a defect.

  Hits are from linting `apps/*/src` and `packages/*/src` of four consumer monorepos (about 1,800 to 2,500 files each) with the current rules and no inline disables, listed as A / B / C / D.

  - `prefer-early-return`: 31 / 49 / 86 / 53
  - `no-bare-date-now`: 26 / 104 / 110 / 76

  `interface-prefix-i` and `no-template-trim-empty-ternary` stay opt-in and are not in `strict` (`interface-prefix-i` contradicts react's `component-props-naming`). To keep linting as before, spread `codeQuality.configs.strict` where you spread `codeQuality.configs.recommended`, or enable the two rules by name.

  </details>

- `@noctcore/eslint-plugin-code-quality`: New preset `configs.tests`: the test-discipline rules of `recommended` (`no-focused-tests`, `skipped-tests-need-tracking`, `no-vacuous-expect`, `no-conditional-expect`, `no-swallowed-assertion`, `fake-timers-must-be-restored`, `no-real-network-in-unit-tests`) with `files` set to `**/*.{test,spec}.*` and `**/__tests__/**` in every JS and TS extension, so a project scopes the test rules without hand-written globs: ([#184](https://github.com/noctcore/eslint-plugins/pull/184))

  <details><summary>Details</summary>

  ```js
  export default [{ ...codeQuality.configs.tests, languageOptions: { parser: tsParser } }];
  ```

  `recommended` and `strict` are unchanged; a project that spreads `recommended` sees no difference.

  </details>

- `@noctcore/eslint-plugin-code-quality`: Add `prefer-web-first-page-assertions`: reports `expect(page.url())` and `expect(await page.title())` in Playwright specs, which check the page once, and suggests the retrying `await expect(page).toHaveURL(...)` / `toHaveTitle(...)` where the rewrite keeps the meaning. ([#173](https://github.com/noctcore/eslint-plugins/pull/173))

  <details><summary>Details</summary>

  Add `prefer-web-first-page-assertions`: reports `expect(page.url())` and `expect(await page.title())` in Playwright specs, which check the page once, and suggests the retrying `await expect(page).toHaveURL(...)` / `toHaveTitle(...)` where the rewrite keeps the meaning. Opt-in, enable it for your spec files.

  </details>

- `@noctcore/eslint-plugin-contracts`: `no-direct-process-env`: the default `allowedFiles` now also covers `.mts` / `.cts` config files, tests written as `.js`, `.jsx`, `.mjs`, `.cjs`, `.mts` or `.cts`, and repo tooling under `tools/` (next to `scripts/`). ([#159](https://github.com/noctcore/eslint-plugins/pull/159))

  <details><summary>Details</summary>

  `no-direct-process-env`: the default `allowedFiles` now also covers `.mts` / `.cts` config files, tests written as `.js`, `.jsx`, `.mjs`, `.cjs`, `.mts` or `.cts`, and repo tooling under `tools/` (next to `scripts/`). The message no longer reads as framework specific and points at `allowedFiles` for a script whose environment is its input. A project that passes its own `allowedFiles` is unaffected.

  </details>

- `@noctcore/eslint-plugin-contracts`: Fix false positives and false negatives in six rules, and stop one autofix writing code that does not compile. ([#103](https://github.com/noctcore/eslint-plugins/pull/103))

  <details><summary>Details</summary>

  **A project that spreads `recommended` can see new errors**, which is why this is a minor bump:

  - `money-must-be-decimal` now checks a money-named key typed `z.number()` in a `z.object({...})` (`checkZod`, on by default; `zodIdentifiers` for a renamed import), and treats `number | null` / `number | undefined` like `number`. Interface members and function parameters are new opt-in checks (`checkTypeMembers`, `checkParameters`, both off), so the documented "type members stay out of scope" default holds.
  - `no-error-stringify` now reports any name bound by a `catch (x)` clause or a rejection handler (`.catch((x) => ...)`, the second callback of `.then`), whatever the name.
  - `zod-schema-naming` now sees schemas built from a local schema const (`Base.extend({...})`), from an identifier named like a schema (`BaseSchema.extend({...})`), and from a renamed zod import listed in the new `zodIdentifiers` option.

  **Reports less:**

  - `money-must-be-decimal` no longer reports counts: a name with a counter word (`totalPages`, `totalCount`, `priceIndex`, `total_items`; configurable with `counterWords`) and a bare `total` on a pagination-shaped class or type (`PageMetaDto`, `PaginatedResult`).
  - `no-error-stringify` drops `e` and `cause` from the default `errorIdentifierNames` (now `error`, `err`), so `sizes.map((e) => \`${e}px\`)` and `` `because ${cause}` `` are no longer reported; a catch-bound `e` still is. A project that set `errorIdentifierNames` keeps its list. The message now says what the coercion actually produces (`"Error: <message>"` or `"[object Object]"`), and each report offers a suggestion that rewrites to `x instanceof Error ? x.message : String(x)`.
  - `env-var-schema-parity` (opt-in) no longer reports keys the runtime defines (`MODE`, `DEV`, `PROD`, `SSR`, `BASE_URL`, `NODE_ENV`), and re-reads the schema when its mtime moves, so an editor session sees a newly declared key without a restart. It now also checks destructured keys (`const { FOO } = process.env`).

  **Autofix change:** `require-error-cause` autofixes only for the built-in errors and constructors listed in the new `autofixConstructors` option. Any other `*Error` / `*Exception` gets the same edit as a suggestion, because appending `{ cause }` to a constructor that does not take options was a type error (`new AppError('E_RUN', 'run failed')` became a three-argument call).

  **Opt-in rule fix:** `require-registered-keys` now matches a sink rooted at `this` (`this.redis.set(...)`), and a sink with two or more segments matches as a dotted suffix (`redis.set` covers `this.redis.set`, `localStorage.getItem` covers `window.localStorage.getItem`).

  </details>

- `@noctcore/eslint-plugin-contracts`: **Breaking for configs that spread `recommended`.** New `configs.strict` preset (`noctcore-contracts/strict`): `recommended` plus the house rules. ([#179](https://github.com/noctcore/eslint-plugins/pull/179))

  <details><summary>Details</summary>

  **Breaking for configs that spread `recommended`.** New `configs.strict` preset (`noctcore-contracts/strict`): `recommended` plus the house rules. The two naming conventions leave `recommended` and are on in `strict`: `zod-schema-naming` (PascalCase `FooSchema`, where many codebases write `fooSchema`) and `wire-message-naming` (a message's `type` literal derived from its const name).

  Hits are from linting `apps/*/src` and `packages/*/src` of four consumer monorepos (about 1,800 to 2,500 files each) with the current rules and no inline disables, listed as A / B / C / D.

  - `zod-schema-naming`: 229 / 8 / 126 / 72
  - `wire-message-naming`: 0 / 0 / 0 / 0

  To keep linting as before, spread `contracts.configs.strict` where you spread `contracts.configs.recommended`, or enable the two rules by name.

  </details>

- `@noctcore/eslint-plugin-contracts`: `restrict-throw-to-taxonomy` is no longer in `recommended` and is marked as needing options. ([#159](https://github.com/noctcore/eslint-plugins/pull/159))

  <details><summary>Details</summary>

  `restrict-throw-to-taxonomy` is no longer in `recommended` and is marked as needing options. With the default `allow: ['Error']` it reported every framework exception (`throw new NotFoundException()`) and every built-in other than `Error`, so it only means something once `allow` names your error classes. Enable it by name with that list; the README's "Opt-in rules" block shows how.

  </details>

- `@noctcore/eslint-plugin-dates`: New package `@noctcore/eslint-plugin-dates` for calendar days stored as `Date`s, starting at 0.1.0 with two opt-in rules (the `recommended` preset is empty: both need `allowIn` to name your calendar module): ([#174](https://github.com/noctcore/eslint-plugins/pull/174))

  <details><summary>Details</summary>

  - `no-local-calendar-time`: local `Date` accessors and setters (`getDate()`, `setHours()`), `new Date('YYYY-MM-DD')` and `Date.parse('YYYY-MM-DD')`, and `toISOString().slice(0, 10)` (or `.split('T')[0]`); `getTime()` compared with `Date.now()` through `checks: ['instantVsNow']`.
  - `calendar-math-via-shared`: `getUTC*` / `setUTC*`, `Date.UTC()`, `setMonth`, and a day in milliseconds (`86400000`, `24 * 60 * 60 * 1000` in any order) outside the calendar module.

  </details>

- `@noctcore/eslint-plugin-electron`: New package `@noctcore/eslint-plugin-electron` for Electron main-process security, starting at 0.1.0 with three rules: ([#170](https://github.com/noctcore/eslint-plugins/pull/170))

  <details><summary>Details</summary>

  - `webpreferences-locked` (in `recommended` at `error`): `nodeIntegration`, `nodeIntegrationInSubFrames`, `nodeIntegrationInWorker`, `webviewTag`, `allowRunningInsecureContent` or `experimentalFeatures` set to `true`, or `contextIsolation`, `sandbox` or `webSecurity` set to `false`.
  - `ipc-handler-validates-sender` (opt-in): an inline `ipcMain.handle` / `on` / `once` / `handleOnce` handler must check its sender in its first statement; `guards` names the check.
  - `no-shell-outside-allowlist` (opt-in, needs `allowIn`): Electron's `shell` only in the listed files, however it is reached (named import, `electron.shell`, destructuring, `require`).

  </details>

- `@noctcore/eslint-utils`: Add `calleeName(callee)`: the called name of a callee (`mask` for `utils.mask(x)`, `this.audit.mask(x)` or `make().mask(x)`), or null for computed access. ([#165](https://github.com/noctcore/eslint-plugins/pull/165))

  <details><summary>Details</summary>

  Add `calleeName(callee)`: the called name of a callee (`mask` for `utils.mask(x)`, `this.audit.mask(x)` or `make().mask(x)`), or null for computed access. The observability and security plugins use it in place of their own copies.

  </details>

- `@noctcore/eslint-plugin-architecture`, `@noctcore/eslint-plugin-async-safety`, `@noctcore/eslint-plugin-code-quality`, `@noctcore/eslint-plugin-contracts`, `@noctcore/eslint-plugin-dates`, `@noctcore/eslint-plugin-electron`, `@noctcore/eslint-plugin-prisma`, `@noctcore/eslint-plugin-react`, `@noctcore/eslint-utils`: Repo-relative file globs now match. ([#178](https://github.com/noctcore/eslint-plugins/pull/178))

  <details><summary>Details</summary>

  Repo-relative file globs now match. ESLint passes rules the absolute filename, and every file-scope option (`allowIn`, `allowedFiles`, `ignorePaths`, `ignore`, `include`, `allow` on barrels, `files`) anchored its globs on that absolute path, so a glob written like a flat-config `files` entry, such as `apps/server/**`, silently never matched. Only `**/`-prefixed globs worked.

  `@noctcore/eslint-utils` adds `fileMatchesAnyGlob(filename, globs, cwd)`, which tries a glob against the absolute path, the path relative to `context.cwd` and the path relative to the workspace root (the nearest ancestor holding a lockfile, `pnpm-workspace.yaml` or `.git`), plus `findRepoRoot`, `fileScopeCandidates`, `relativeInside` and `ROOT_MARKERS`. Every rule that takes file globs now uses it; prisma already matched the root-relative path and now also matches the cwd-relative one.

  What a consumer sees: `**/`-prefixed globs behave exactly as before. A relative glob that never matched now does, so an allowlist exempts the files it names (fewer reports), and an opt-in scope such as async-safety `no-shared-mutable-module-state` `include`, architecture `colocated-test-required` `include`, react `enforce-context-consumption` `files` or the prisma soft-delete `files` now arms the rule on the files it names (possibly new reports). A project that spreads `recommended` with default options sees no change.

  </details>

- `@noctcore/lint-meta-rules`: Six repo-hygiene rules: ([#172](https://github.com/noctcore/eslint-plugins/pull/172))

  <details><summary>Details</summary>

  - `github-actions-timeout-required`: every workflow job that runs steps declares a job-level `timeout-minutes` (reusable-workflow calls are exempt).
  - `eslint-override-paths-exist`: literal `files` and one-file `ignores` paths in an ESLint flat config, and the directory each `files` glob starts in, exist relative to that config.
  - `tsconfig-include-paths-exist`: literal `include` and `files` entries in a tsconfig, and the directory each glob entry starts in, exist relative to that config.
  - On the new `@noctcore/lint-meta-rules/typescript` entry point (optional peer `typescript`):
    - `no-inline-lint-disable`: no inline `eslint-disable` directive in hand-written source, read through the TypeScript parser so strings, templates, regex literals and JSX text are never mistaken for comments; generated files are skipped, and `allowWithDescription` lets a reasoned directive through.
    - `no-ts-ignore`: no `@ts-ignore` (and, unless `allowExpectError`, no `@ts-expect-error`) in any comment form tsc honours.
    - `test-file-matches-runner-include`: every test file is collected by a Vitest, Jest, Bun or Playwright runner that covers its directory; configs the rule cannot read are left alone.

  </details>

- `@noctcore/lint-meta-rules`: Five supply-chain rules: ([#168](https://github.com/noctcore/eslint-plugins/pull/168))

  <details><summary>Details</summary>

  - `noctcore-packages-current`: every installed `@noctcore/*` package (or another `scope`) is inside its declared range, so a caret on 0.x cannot hide a published minor. Offline by default; `checkRegistry: true` also compares each range with the registry's latest version, skipping an unreachable registry and ignoring a stale read right after a publish.
  - `pnpm-hardening-settings`: `pnpm-workspace.yaml` keeps `strictDepBuilds`, `blockExoticSubdeps`, `engineStrict`, `trustPolicy: no-downgrade` and a minimum release age on, every `trustPolicyExclude` entry is exact and reasoned, and nothing overrides them in `.npmrc`, `package.json` or on a command line.
  - `node-version-parity`: `.nvmrc`, the root `engines.node`, every `actions/setup-node` step and every Docker node base image agree on the Node major.
  - `banned-dependencies`: no workspace manifest declares a package you named, with your reason in the message.
  - `pnpm-override-ledger`: every pnpm override has a dated, reasoned ledger entry, a security pin targets its own first patched version, and the lockfile honours the override.

  </details>

- `@noctcore/eslint-plugin-nestjs`: New package `@noctcore/eslint-plugin-nestjs` for NestJS and BullMQ background work, starting at 0.1.0 with three rules: ([#160](https://github.com/noctcore/eslint-plugins/pull/160))

  <details><summary>Details</summary>

  - `schedule-states-time-zone` (in `recommended` at `error`): a `@Cron` states `timeZone` (or `utcOffset`), and a BullMQ `upsertJobScheduler` or `repeat: { pattern }` states `tz`. The `zones` option restricts which zones may be stated.
  - `queue-add-requires-dedup-key` (opt-in): every `<queue>.add` / `.addBulk` job carries a `jobId` or `deduplication` in literal options.
  - `job-name-must-be-constant` (opt-in): queue and job names in `@Processor`, `@InjectQueue` and `<queue>.add` are shared constants, not inline strings.

  </details>

- `@noctcore/eslint-plugin-contracts`: `no-error-stringify` no longer reports inside a logger call's arguments (`logger.error(`failed: ${err}`)`). ([#182](https://github.com/noctcore/eslint-plugins/pull/182))

  <details><summary>Details</summary>

  `no-error-stringify` no longer reports inside a logger call's arguments (`logger.error(`failed: ${err}`)`). That line belongs to observability `no-error-detail-loss`, which asks for the error object itself; this rule's advice (`err instanceof Error ? err.message : String(err)`) produced exactly the message-only log the other rule forbids, so the two gave opposite advice on one line.

  New options: `checkLoggerArguments` (default `false`; set `true` to report inside logger calls as before, for a project that does not run the observability plugin), and `loggers` / `methods`, which take the same values as in `no-error-detail-loss` (defaults `console`, `logger`, `log` and the usual log levels). Stringifying outside a logger call, including in a callback passed to one, is reported as before.

  A project that spreads `recommended` sees fewer reports, never new ones.

  </details>

- `@noctcore/eslint-plugin-observability`: Check the logger methods consumers actually call, and stop `no-sensitive-fields-in-logs` reporting its own advised `redact()` fix. ([#149](https://github.com/noctcore/eslint-plugins/pull/149))

  <details><summary>Details</summary>

  **A project that spreads `recommended` can see new errors**, which is why this is a minor bump:

  - `structured-log-arguments`, `no-sensitive-fields-in-logs` and `no-error-detail-loss` take a new `methods` option. The default adds `log`, `trace`, `fatal` and `verbose` to `info`, `warn`, `error` and `debug`, so `console.log(...)`, Nest's `this.logger.log(...)` / `verbose(...)` / `fatal(...)` and pino's `trace(...)` / `fatal(...)` are now checked. Set `methods: ['info', 'warn', 'error', 'debug']` to keep the old scope.
  - `no-sensitive-fields-in-logs` and `no-error-detail-loss` now read the `loggers` option (`structured-log-arguments` already did). Before, both used the default `console`, `logger`, `log` whatever you configured.

  **Reports less:**

  - `no-sensitive-fields-in-logs` treats a redactor call as a boundary: it does not look inside `redact(...)` or `mask(...)` (set the list with the new `redactors` option), and an object key whose value is a redactor call is not reported. `logger.info('login', { token: redact(token) })` is clean; before, it gave two errors.
  - `no-sensitive-fields-in-logs` skips names that read as a flag, a count or a timestamp about the field (`hasPassword`, `isTokenValid`, `tokenCount`, `passwordLength`, `tokenExpiresAt`, `cookieConsent`). A new `allowNames` option lists exact names never reported.

  </details>

- `@noctcore/eslint-plugin-architecture`, `@noctcore/eslint-plugin-async-safety`, `@noctcore/eslint-plugin-contracts`, `@noctcore/eslint-plugin-monorepo`, `@noctcore/eslint-plugin-observability`: `recommended` now leaves out every rule that needs options to do anything, instead of listing it at `error` or `off` while it checks nothing. ([#106](https://github.com/noctcore/eslint-plugins/pull/106))

  <details><summary>Details</summary>

  `recommended` now leaves out every rule that needs options to do anything, instead of listing it at `error` or `off` while it checks nothing. Removed entries: architecture `colocated-test-required`; async-safety `require-client-timeout` and `no-shared-mutable-module-state`; contracts `require-registered-keys`, `env-var-schema-parity` and `translation-key-exists`; monorepo `no-deep-package-imports` and `no-unexported-subpath-import` (its preset is now empty); observability `audit-pii-declared`.

  No lint result changes for a project that spreads `recommended`: without their options these rules reported nothing. A project that configures one of them by name keeps working unchanged. The README's "Opt-in rules" block shows how to enable each.

  </details>

- `@noctcore/eslint-plugin-query`: New package `@noctcore/eslint-plugin-query` for TanStack Query and tRPC, starting at 0.1.0 with three rules: ([#167](https://github.com/noctcore/eslint-plugins/pull/167))

  <details><summary>Details</summary>

  - `trpc-invalidate-with-path-key` (in `recommended` at `error`, autofix): invalidating, refetching, cancelling, removing or resetting a tRPC procedure through an input-less `queryKey()` / `queryFilter()` misses its infinite queries; use `pathKey()` / `pathFilter()`.
  - `effect-fired-mutation-must-bind-callbacks` (in `recommended` at `error`): a `mutate(vars, { onSuccess })` inside an effect loses its callback when the observer detaches; put the callbacks on `useMutation`.
  - `mutation-requires-error-handling` (opt-in): a `useMutation` with no `onError` on the hook, none at the call, no `catch` around `mutateAsync` and no read of its error state. It resolves the hook's options and follows the result before reporting, and stays silent when it cannot tell.

  </details>

- `@noctcore/eslint-plugin-react`: Three new rules. ([#166](https://github.com/noctcore/eslint-plugins/pull/166))

  <details><summary>Details</summary>

  - `password-input-requires-autocomplete` (in `recommended` at `error`): a JSX element whose `type` can be `"password"` (a literal, either branch of a show/hide conditional, or a `const` holding one) must carry an `autoComplete` that names a purpose. A spread such as `{...field}` does not count, and a bare, empty, `{undefined}` or `{null}` value is reported like a missing one. Any explicit value, `"off"` included, satisfies it. **A project that spreads `recommended` can see new errors**: measured on four real React apps, it found one field (a masked API token with no `autoComplete`).
  - `no-native-date-input` (opt-in, left out of `recommended`): reports `<input>` / `<Input>` with a literal `type` of `date`, `datetime-local`, `month` or `week`, which Chromium formats in the browser UI language regardless of `lang`. Options: `elementNames`, `types`, `replacement` (named in the message) and `allowIn`.
  - `enforce-context-consumption` (opt-in, needs options): with a `contexts` registry of `{ hook, files, providedProps }`, reports a `*Props` member or a destructured `*Props` parameter property, in the registered files, whose name the context already supplies. Checks nothing without the registry.

  </details>

- `@noctcore/eslint-plugin-react`: Close gaps in three `recommended` rules and move the `max-hooks-per-file` report off the whole file. ([#161](https://github.com/noctcore/eslint-plugins/pull/161))

  <details><summary>Details</summary>

  **A project that spreads `recommended` can see new errors**, which is why this is a minor bump:

  - `no-unguarded-web-storage` now requires a `try` with a `catch`: a `try` with only a `finally` no longer counts as a guard. A callback defined inside a `try` but run later (a listener, a timer, a `.then` callback, an async IIFE) is no longer treated as guarded; an IIFE and the callback of a synchronous array method (`forEach`, `map`, `Array.from`, ...) still are. The rule also reports plain member reads (`localStorage.length`, `sessionStorage['key']`) and reads through a `const` alias (`const store = window.localStorage; store.getItem(...)`). A bare reference such as `createJSONStorage(() => localStorage)` is still left alone.
  - `require-effect-cancellation` no longer takes every top-level `return` for a cancellation guard. A returned cleanup counts when it sets something (`cancelled = true`, `live.current = false`), calls an abort or cancel method, or cannot be seen into (`return unsubscribe`). A cleanup that only clears a timer or removes a listener no longer silences the rule.

  **Report placement:** `max-hooks-per-file` reports on the first exported hook past the limit instead of on the whole file, so an editor underlines the export to move. The count and the message are unchanged.

  `component-props-naming`, `no-effect-derived-state` and `require-effect-cancellation` walk the tree over the parser's visitor keys (shared helpers from `@noctcore/eslint-utils`) instead of every object key. No report changes from that.

  `no-state-in-component-body` gains no `includeNestedComponents` option: it already checks every `.tsx`, nested sub-components included, and its doc now says so and shows how to skip stories and component tests with `hookFileSuffixes`.

  </details>

- `@noctcore/eslint-plugin-react`: Fix false positives and false negatives in seven `recommended` rules, and stop the `component-props-naming` autofix writing code that does not compile. ([#147](https://github.com/noctcore/eslint-plugins/pull/147))

  <details><summary>Details</summary>

  **A project that spreads `recommended` can see new errors**, which is why this is a minor bump:

  - `prefer-lazy-state-init` now sees the call under a TypeScript wrapper or a fallback: `useState(JSON.parse(raw) as Foo)`, `useState(JSON.parse(raw) ?? {})`, `useState(localStorage.getItem('k')!)`. The fix wraps the whole argument.
  - `context-value-must-be-memoized` now reports an inline array (`value={[a, b]}`) and an inline arrow or function, and scans every file with JSX instead of `.tsx` only. A call (`value={store.snapshot()}`) is still left alone.
  - `no-state-in-component-body` now reports hooks called through a namespace (`React.useState(0)`).

  **Reports less:**

  - `no-effect-derived-state` and `require-effect-cancellation` no longer take every `setX(...)` call for a state setter. The callee must resolve, through scope analysis, to a setter destructured from `useState` / `useReducer` (or the `dispatch` of `useReducer`). `setTimeout`, `setInterval`, and a setter from a context hook or a prop are no longer reported. `no-effect-derived-state` also skips prop-to-state with local edits (`const [draft, setDraft] = useState(value)` re-synced from `value`).
  - `component-props-naming` no longer reports a props type that is not declared in the file (`import type { IconProps } from './types'`): a shared or library props type is correct as written. A new `pattern` option (default `{Component}Props`) expresses `I{Component}Props` for codebases with an interface-prefix rule.
  - `props-must-be-visual` anchors the `token` and `secret` defaults at the end of the name (`token$`, `secret$`), so a design `tokens` list, a `tokenCount` and a `showSecretField` flag are no longer reported. `resetToken` and `clientSecret` still are. A project that set `denyPropNames` keeps its list.

  **Autofix change:** `component-props-naming` refuses the rename when the type is exported through a later `export { Props }` / `export type { Props }`, when any mention of the name is not a plain type reference (`interface Wide extends Props`, `implements Props`), or when the type is declared more than once. Before, the fix renamed the declaration and the parameter and left `extends Props` and the re-export pointing at nothing.

  </details>

- `@noctcore/eslint-plugin-react`: **Breaking for configs that spread `recommended`.** New `configs.strict` preset (`noctcore-react/strict`): `recommended` plus the house rules. ([#179](https://github.com/noctcore/eslint-plugins/pull/179))

  <details><summary>Details</summary>

  **Breaking for configs that spread `recommended`.** New `configs.strict` preset (`noctcore-react/strict`): `recommended` plus the house rules. The props naming scheme, the size caps and the thin component shell leave `recommended` and are on in `strict`.

  Hits are from linting `apps/*/src` and `packages/*/src` of four consumer monorepos (about 1,800 to 2,500 files each) with the current rules and no inline disables, listed as A / B / C / D.

  - `no-jsx-computation`: 46 / 29 / 134 / 235
  - `no-state-in-component-body`: 106 / 137 / 158 / 35
  - `component-props-naming`: 44 / 38 / 45 / 0
  - `max-hook-return-surface`: 10 / 32 / 9 / 7
  - `max-props-per-component`: 5 / 2 / 3 / 3
  - `max-hooks-per-file`: 0 / 0 / 0 / 0 (size cap)

  To keep linting as before, spread `react.configs.strict` where you spread `react.configs.recommended`, or enable the rules one by one.

  </details>

- `@noctcore/eslint-plugin-security`: New rule `presigned-post-requires-policy`, and wider coverage in `no-shell-interpolation` and `require-path-containment`. ([#158](https://github.com/noctcore/eslint-plugins/pull/158))

  <details><summary>Details</summary>

  **A project that spreads `recommended` can see new errors**, which is why this is a minor bump:

  - New rule `presigned-post-requires-policy`, in `recommended` at `error`: a `createPresignedPost` call must state `['content-length-range', min, max]` and `['eq', '$Content-Type', type]` in a literal `Conditions` array. Without them the browser chooses the upload size and the stored Content-Type. It only looks at calls named `createPresignedPost`.
  - `no-shell-interpolation` follows `promisify(exec)` bindings (`const execAsync = promisify(exec); execAsync(\`git checkout ${b}\`)` is reported), and treats any `shell` option that is not statically off (`false`, `null`, `undefined`, `''`) as a shell. `spawn(\`git ${b}\`, { shell: process.platform === 'win32' })` is now reported: it is an injection sink on Windows.

  **Opt-in rule changes** (`require-path-containment`, not in `recommended`):

  - It sees `join` / `resolve` imported from `path` or `node:path`, renamed or not, and default or namespace imports under any name, not only `path.join`.
  - A guard must test the joined value: `full.startsWith(...)`, `path.relative(base, full)`, or a helper named in the new `containmentGuards` option. A `.startsWith` on some other string (`name.startsWith('.')`) or a bare `path.normalize(full)` no longer silences it.

  </details>

- `@noctcore/eslint-plugin-async-safety`, `@noctcore/eslint-plugin-contracts`, `@noctcore/eslint-plugin-security`, `@noctcore/eslint-utils`: The three fetch rules now take one shared wrapper list under one option name, `fetchCallees`, so a project declares its fetch wrapper once and passes the same list to all of them: ([#181](https://github.com/noctcore/eslint-plugins/pull/181))

  <details><summary>Details</summary>

  ```js
  const fetchCallees = ['fetch', 'http.fetchWithCsrfRetry'];
  // async-safety/require-fetch-timeout, contracts/fetch-must-check-ok,
  // security/no-user-controlled-fetch-url: ['error', { fetchCallees }]
  ```

  An entry is a string (`'http.fetchWithRetry'`: the last segment is the method, the rest is the receiver as written) or an object (`{ object: 'axios', name: 'get', urlArgument: 0, urlProperty: 'url' }`). The URL position is read only by the security rule.

  - async-safety `require-fetch-timeout`: new `fetchCallees`; `callees` is a deprecated alias kept through 1.x (both lists are combined). The global `fetch` is still always checked. A wrapper rooted at `this` (`this.api.get`) can now be listed.
  - contracts `fetch-must-check-ok`: new `fetchCallees`; `fetchFunctions` is a deprecated alias kept through 1.x (both lists are combined; with neither set the default is still `['fetch']`).
  - security `no-user-controlled-fetch-url` and `no-user-controlled-redirect`: `fetchCallees` and `redirectCallees` now also accept the string form.

  Nothing breaks and the defaults are unchanged, so a project that spreads `recommended` sees no new reports. `@noctcore/eslint-utils` adds `matchFetchCallee`, `normalizeFetchCallees`, `toFetchCalleeSpec`, `fetchCalleeText`, `fetchCalleesSchema`, `fetchCalleeEntrySchema` and the `FetchCalleeSpec` / `FetchCalleeEntry` types.

  </details>

- `@noctcore/eslint-plugin-architecture`, `@noctcore/eslint-plugin-async-safety`, `@noctcore/eslint-plugin-code-quality`, `@noctcore/eslint-plugin-contracts`, `@noctcore/eslint-plugin-observability`, `@noctcore/eslint-plugin-prisma`, `@noctcore/eslint-plugin-react`, `@noctcore/eslint-plugin-security`, `@noctcore/eslint-utils`: `@noctcore/eslint-utils` now holds the helpers the plugins had copied: `matchesAnyGlob` / `globToRegExp` / `toPosixPath`, `createFileCache` (an mtime-keyed file cache), `calleePath`, `runnerName`, `enclosingFunction` / `isFunctionNode`, `walkSome` / `forEachDescendant`, `isSelfOrAncestor`, `unwrapTypeWrappers`, `isStaticMemberAccess`, and the logger-call detection from the observability plugin. ([#156](https://github.com/noctcore/eslint-plugins/pull/156))

  <details><summary>Details</summary>

  `@noctcore/eslint-utils` now holds the helpers the plugins had copied: `matchesAnyGlob` / `globToRegExp` / `toPosixPath`, `createFileCache` (an mtime-keyed file cache), `calleePath`, `runnerName`, `enclosingFunction` / `isFunctionNode`, `walkSome` / `forEachDescendant`, `isSelfOrAncestor`, `unwrapTypeWrappers`, `isStaticMemberAccess`, and the logger-call detection from the observability plugin. The plugins use them instead of their own copies.

  Rule behaviour is unchanged, with one widening of glob syntax: every file-scope option now takes `{a,b}` alternation with wildcards and nesting inside. Before, async-safety and architecture treated braces as literal characters, and react, code-quality and prisma treated wildcards inside braces as literal characters; no real path contains those, so only patterns that could never match before are affected.

  </details>

### Fixes

- `@noctcore/eslint-plugin-architecture`: `barrel-purity` only treats an `index.*` file as a barrel once it re-exports from another module (`export … from` or `export * from`). ([#163](https://github.com/noctcore/eslint-plugins/pull/163))

  <details><summary>Details</summary>

  `barrel-purity` only treats an `index.*` file as a barrel once it re-exports from another module (`export … from` or `export * from`). A server or package entry point named `index.ts` (`const app = createServer(); app.listen(3000)`, or a plugin entry that builds its object and exports an imported binding) no longer reports.

  </details>

- `@noctcore/eslint-plugin-architecture`: `single-semantic-module` keeps the original `SyntaxError` as the `cause` when it rejects an invalid `hookDetection.namePattern`, so the stack of the bad pattern is no longer lost. ([#93](https://github.com/noctcore/eslint-plugins/pull/93))

  <details><summary>Details</summary>

  `single-semantic-module` keeps the original `SyntaxError` as the `cause` when it rejects an invalid `hookDetection.namePattern`, so the stack of the bad pattern is no longer lost. Found by linting this repository with its own rules.

  </details>

- `@noctcore/eslint-plugin-architecture`, `@noctcore/eslint-plugin-async-safety`, `@noctcore/eslint-plugin-code-quality`, `@noctcore/eslint-plugin-contracts`, `@noctcore/eslint-plugin-llm`, `@noctcore/eslint-plugin-monorepo`, `@noctcore/eslint-plugin-observability`, `@noctcore/eslint-plugin-prisma`, `@noctcore/eslint-plugin-react`, `@noctcore/eslint-plugin-rsc`, `@noctcore/eslint-plugin-security`, `@noctcore/eslint-utils`, `@noctcore/lint-meta-rules`: Cap the peer ranges at what CI tests: `eslint >=9.0.0 <11` and `typescript >=5.0.0 <7` (lint-meta-rules declares only the eslint peer). typescript-eslint 8 refuses TypeScript 7, and no CI leg runs ESLint 11 yet; a range widens once a leg proves the next major. ([#155](https://github.com/noctcore/eslint-plugins/pull/155))

- `@noctcore/eslint-plugin-code-quality`: `no-vacuous-expect`, `no-message-only-throw-assertion` and `typed-mock-over-double-cast` match callees through the shared `@noctcore/eslint-utils` helpers. ([#173](https://github.com/noctcore/eslint-plugins/pull/173))

  <details><summary>Details</summary>

  `no-vacuous-expect`, `no-message-only-throw-assertion` and `typed-mock-over-double-cast` match callees through the shared `@noctcore/eslint-utils` helpers. A member chain rooted at an identifier is now matched by its full dotted path, so `assert.strict.equal(...)` counts as an assertion under the default `^assert`, and a configured `testing.mocks.fn` or `helpers.errors.expectRejects` matches. A member call on anything else is still matched as `.name`.

  </details>

- `@noctcore/eslint-plugin-contracts`: `money-must-be-decimal`: `allowedFiles` entries are now globs (`**/legacy/**`). ([#159](https://github.com/noctcore/eslint-plugins/pull/159))

  <details><summary>Details</summary>

  `money-must-be-decimal`: `allowedFiles` entries are now globs (`**/legacy/**`). A plain path is still a path suffix, now matched at a directory boundary, so `totals.ts` no longer exempts `subtotals.ts`. The i18n catalog reader behind `translation-key-exists` now uses the shared mtime file cache from `@noctcore/eslint-utils`; a catalog that exists but cannot be read is still reported as unreadable rather than treated as absent.

  </details>

- `@noctcore/eslint-plugin-architecture`, `@noctcore/eslint-plugin-async-safety`, `@noctcore/eslint-plugin-code-quality`, `@noctcore/eslint-plugin-contracts`, `@noctcore/eslint-plugin-llm`, `@noctcore/eslint-plugin-monorepo`, `@noctcore/eslint-plugin-observability`, `@noctcore/eslint-plugin-prisma`, `@noctcore/eslint-plugin-react`, `@noctcore/eslint-plugin-rsc`, `@noctcore/eslint-plugin-security`, `@noctcore/eslint-utils`, `@noctcore/lint-meta-rules`: Give CommonJS consumers their own type declarations. ([#80](https://github.com/noctcore/eslint-plugins/pull/80))

  <details><summary>Details</summary>

  Give CommonJS consumers their own type declarations. Each `exports` entry now has one `types` per condition: `import` resolves `index.d.ts` and `require` resolves `index.d.cts`, the file tsup already emitted. Before, a CommonJS TypeScript project got the ESM declarations for the `.cjs` build.

  </details>

- `@noctcore/eslint-plugin-architecture`, `@noctcore/eslint-plugin-code-quality`, `@noctcore/eslint-plugin-contracts`, `@noctcore/eslint-plugin-monorepo`, `@noctcore/eslint-plugin-prisma`: Docs only: every rule that reads another file (a schema, a catalog, a directory listing, a workspace manifest) now says so, notes that `eslint --cache` keeps the old result when that file changes, and links the new "Rules that read other files" page. ([#97](https://github.com/noctcore/eslint-plugins/pull/97))

  <details><summary>Details</summary>

  Docs only: every rule that reads another file (a schema, a catalog, a directory listing, a workspace manifest) now says so, notes that `eslint --cache` keeps the old result when that file changes, and links the new "Rules that read other files" page. No rule behaviour changes.

  </details>

- `@noctcore/eslint-plugin-observability`, `@noctcore/eslint-plugin-security`: Internal: use `calleeName` from `@noctcore/eslint-utils` instead of a private copy, and walk the parser's visitor keys instead of `Object.keys` in `no-sensitive-fields-in-logs` and `no-error-detail-loss`. ([#165](https://github.com/noctcore/eslint-plugins/pull/165))

  <details><summary>Details</summary>

  Internal: use `calleeName` from `@noctcore/eslint-utils` instead of a private copy, and walk the parser's visitor keys instead of `Object.keys` in `no-sensitive-fields-in-logs` and `no-error-detail-loss`. No report changes. The `no-sensitive-fields-in-logs` options now carry schema descriptions.

  </details>

- `@noctcore/eslint-plugin-architecture`, `@noctcore/eslint-plugin-async-safety`, `@noctcore/eslint-plugin-code-quality`, `@noctcore/eslint-plugin-contracts`, `@noctcore/eslint-plugin-llm`, `@noctcore/eslint-plugin-monorepo`, `@noctcore/eslint-plugin-observability`, `@noctcore/eslint-plugin-prisma`, `@noctcore/eslint-plugin-react`, `@noctcore/eslint-plugin-rsc`, `@noctcore/eslint-plugin-security`: The `recommended` config object now has a `name` (`noctcore-<plugin>/recommended`), so the ESLint config inspector and config error messages show which block it is instead of an anonymous one. ([#106](https://github.com/noctcore/eslint-plugins/pull/106))

  <details><summary>Details</summary>

  The `recommended` config object now has a `name` (`noctcore-<plugin>/recommended`), so the ESLint config inspector and config error messages show which block it is instead of an anonymous one. Nothing else about the preset changes.

  </details>

- `@noctcore/eslint-plugin-prisma`: The schema reader behind the schema-aware rules (and the exported `loadPrismaSchema`) now caches each `.prisma` file through the shared mtime file cache from `@noctcore/eslint-utils`, and reuses a parse only while every source file is unchanged. ([#164](https://github.com/noctcore/eslint-plugins/pull/164))

  <details><summary>Details</summary>

  The schema reader behind the schema-aware rules (and the exported `loadPrismaSchema`) now caches each `.prisma` file through the shared mtime file cache from `@noctcore/eslint-utils`, and reuses a parse only while every source file is unchanged. Before, a schema folder was keyed on the newest mtime across its files, so editing a file whose mtime stayed below a sibling's (a checkout or copy that preserves timestamps) kept serving the old parse in a long-running ESLint server.

  </details>

- `@noctcore/eslint-plugin-react`: `max-hooks-per-file` no longer counts pass-through re-exports (`export { useA } from './useA'`). ([#175](https://github.com/noctcore/eslint-plugins/pull/175))

  <details><summary>Details</summary>

  `max-hooks-per-file` no longer counts pass-through re-exports (`export { useA } from './useA'`). The hook is counted in the module that defines it, so a file that passes hooks on no longer goes over the limit for them. The doc also shows how to cover a `hooks/` directory of plain modules with `fileSuffixes: ['.ts', '.tsx']` in a scoped block.

  </details>

### Docs

- Dev dependency bump only (@types/node, @types/bun); nothing to release. ([#70](https://github.com/noctcore/eslint-plugins/pull/70))

- Run the lockfile refresh twice in version-packages: bun 1.4.2 only rewrites the workspace versions and internal ranges in bun.lock on the second pass, so the Version Packages PR failed the lockfile check. ([#186](https://github.com/noctcore/eslint-plugins/pull/186))

- Tests only: the real-tree harness and the README drift test handle Windows paths. ([#85](https://github.com/noctcore/eslint-plugins/pull/85))

## 2026-10-03

Published `@noctcore/eslint-plugin-code-quality` 0.4.2.

### Fixes

- `@noctcore/eslint-plugin-code-quality`: `skipped-tests-need-tracking` no longer reports the text of a skip that is not a call. ([#64](https://github.com/noctcore/eslint-plugins/pull/64))

  <details><summary>Details</summary>

  **Reports less.** The rule found `it.skip(`, `test.fixme(`, `xit(`, `xdescribe(` and `xtest(` by scanning each source line, so the same text inside a string, a template literal or a comment was reported as a skipped test. It now reads the skip from the call itself. A test file that lints probe code held as a string (a config wiring test with seeded violations, a `RuleTester` suite for a wrapper rule) can spell a skipped test in its own source, and a comment can mention `it.skip(` in prose.

  Every real skip that was reported before is still reported: the `.skip` / `.fixme` modifier on `it`, `test` or `describe` (also reached through a member, `test.describe.skip(`), and the `xit` / `xdescribe` / `xtest` aliases. The tracking marker is still looked up in the source text of the lookback window, so a marker in a comment counts as before.

  The report now sits on the callee (`it.skip`, `xit`) or on the `node:test` option, where it used to cover the whole line from column 1. The line is unchanged, so an `eslint-disable-next-line` keeps working.

  </details>

## 2026-10-01

Published `@noctcore/eslint-plugin-code-quality` 0.4.1.

### Fixes

- `@noctcore/eslint-plugin-code-quality`: Close four gaps in the test-discipline rules and fix a crash. ([#61](https://github.com/noctcore/eslint-plugins/pull/61))

  <details><summary>Details</summary>

  **A project that spreads `recommended` as-is sees no new errors.** The only rule here that is in `recommended`, `no-vacuous-expect`, reports less than before. The other three rules are opt-in, and a project that enabled them can see new errors:

  - `typed-mock-over-double-cast` now sees a mock that was created first and put in the object by name: `const fn = vi.fn(); const svc = { fn } as unknown as Service;`, also as `{ run: fn }`, nested in an inner object, through a chain (`jest.fn().mockResolvedValue(...)`) and when the name is assigned its mock later (`let get; beforeEach(() => { get = jest.fn(); })`). A mock that arrives through a spread, an import, a parameter or a helper's return value is still not followed.
  - `no-message-only-throw-assertion` now reads a message held in a variable: `const expected = /no access/; expect(run).toThrow(expected)` is a message check, for a string, a template, a regex literal or `new RegExp(...)`, as long as the variable is initialised where it is declared and never assigned again. Such a variable no longer counts as a class pin for a later message check on the same subject either. An import, a parameter and a call result are still read as an error class.
  - `no-sleep-in-unit-tests` no longer exempts a whole file because one test fakes its timers. A `fakeTimerMethods` call now covers the test it is in, else the `describe` it is in (directly or in a `beforeEach` / `beforeAll`), else the whole file, so a file that installs fake timers at the top level behaves as before. A real sleep in a sibling test or suite is reported. A sleep helper defined in the file is judged by its callers: it stays silent when every call to it runs under fake timers.

  Reports less:

  - `no-vacuous-expect` no longer treats a `container` / `baseElement` from any call as a render root. A root from a `render*` call still counts for every presence check. A root from another call (`setup()`, `docker.inspect(id)`) counts only when the assertion is DOM-specific: it reads `firstChild`, `innerHTML` and the like off the root, or uses `toBeInTheDocument`, `toBeVisible` or `not.toBeEmptyDOMElement`. So `const { container } = await docker.inspect(id); expect(container).not.toBeNull();` is accepted, and so is the same check on the root of a render helper whose name does not start with `render`. A weak matcher there (`toBeTruthy`, `toBeDefined`) is still reported, as `soleWeakExpect`.

  Crash fixed:

  - `no-sleep-in-unit-tests` threw `Cannot read properties of null (reading 'type')` on a `setTimeout(...)` call at the top level of a unit test file.

  </details>

## 2026-09-30

Published `@noctcore/eslint-plugin-code-quality` 0.4.0.

### New

- `@noctcore/eslint-plugin-code-quality`: Four new opt-in test-discipline rules and two stricter existing rules. ([#53](https://github.com/noctcore/eslint-plugins/pull/53))

  <details><summary>Details</summary>

  **A project that spreads `recommended` sees new errors from two rules it already runs:**

  - `no-vacuous-expect` now reports a test whose only assertion is that the render root is present (`soleRenderRootExpect`): `expect(container).not.toBeEmptyDOMElement()`, `expect(container.firstChild).toBeInTheDocument()`, `expect(container.innerHTML).not.toBe('')` and the like, on a `container` or `baseElement` bound from a call (`const { container } = render(...)`, `view.container`, `render(...).container`). Such a test passes for anything that renders, an error fallback included. Assert on a role, a label or a text instead, or set the new `renderRoots` option to `[]` to keep the old behaviour.
  - `skipped-tests-need-tracking` now also reads `node:test` skips: a `skip` or `todo` option whose value is a truthy literal (`{ skip: true }`, `{ skip: 'reason' }`, `{ todo: 1 }`) on `test` / `it` / `describe` / `suite` (and a `t.test` subtest), and `t.skip()` / `t.todo()` (awaited or not) as a statement of the test callback's own body. Only unconditional skips are reported: a computed value (`{ skip: process.platform === 'win32' }`, `{ skip: !ready }`) or a `t.skip(...)` inside an `if` is a platform guard and stays silent. Add an issue URL or `TODO(@owner)` near the skip, as for `.skip(`.

  **New rules, left out of `recommended`** (each needs a per-project fact; enabling them is up to you):

  - `no-message-only-throw-assertion`: `toThrow()` / `toThrowError()` with no argument, or with only a string, template or regex, and the message snapshots `toThrowErrorMatchingSnapshot()` / `toThrowErrorMatchingInlineSnapshot()`, sync or after `.rejects`. Any error passes those, including a `TypeError` from a broken mock. A class argument, an asymmetric matcher, `.rejects.toMatchObject(...)` and `.not.toThrow()` are fine, and a message-only assertion is accepted when the same test pins the class of the same subject in the same or an enclosing block (a bare `toThrow()` is never excused that way). Options: `throwMatchers`, `allowMessageOnly` (report only the argless form), `trustErrorInstances` (set `false` under Jest, where `toThrow(new X('m'))` and `.rejects.toEqual(new X('m'))` compare only the message; a `.rejects.toMatchObject({ message })` or `toHaveProperty('message')` is never a class pin) and `assertionHelpers`.
  - `no-sleep-in-unit-tests`: a real sleep in a unit test file: `new Promise((r) => setTimeout(r, n))`, `setTimeout` from `timers/promises`, and `promisify(setTimeout)`. A zero or omitted delay (`allowZeroDelay`, on by default) a reject-only timeout guard and a deadline whose kept handle the file passes to `clearTimeout` are not sleeps, and a file that installs fake timers (`fakeTimerMethods`, default `useFakeTimers`) is not checked, since its waits are virtual. Same `testFileSuffixes` / `integrationMarkers` options as `no-real-network-in-unit-tests`.
  - `no-real-clock-in-unit-tests`: `Date.now()`, an argless `new Date()` and `Date()` in a unit test file that never fakes the clock (`useFakeTimers`, `setSystemTime`, a `Date.now` spy, a stubbed or replaced global `Date`, or a mocked module matching `clockModules`). An offset from now (`Date.now() + 60_000`, `new Date().getTime() - 1000`) is allowed.
  - `typed-mock-over-double-cast`: an object literal containing `jest.fn()` / `vi.fn()` cast `as unknown as T` (or through `any` or `never`, in `as` or angle-bracket form). Type it as `jest.Mocked<Pick<T, ...>>` or check it with `satisfies`. Options: `mockFactories`, `allowTargets` for types too wide to `Pick` from.

  </details>

## 2026-09-24.4

Published `@noctcore/lint-meta-rules` 0.6.2.

### Fixes

- `@noctcore/lint-meta-rules`: `ui-primitive-shape` now treats its `extension` and `barrelFile` options as literal text instead of regex source, so an extension like `.c++` no longer throws and `index.ts` no longer matches `indexxts`. ([#49](https://github.com/noctcore/eslint-plugins/pull/49))

  <details><summary>Details</summary>

  `ui-primitive-shape` now treats its `extension` and `barrelFile` options as literal text instead of regex source, so an extension like `.c++` no longer throws and `index.ts` no longer matches `indexxts`. `prisma-method-surface`, `tenant-model-registry-parity` and `eslint-config-no-warn` strip comments and trailing slashes in linear time, so a generated client with an unclosed `/*` can no longer stall the scan.

  </details>

## 2026-09-24.3

Published `@noctcore/eslint-plugin-architecture` 0.3.4, `@noctcore/eslint-plugin-async-safety` 0.4.2, `@noctcore/eslint-plugin-code-quality` 0.3.2, `@noctcore/eslint-plugin-contracts` 0.7.2, `@noctcore/eslint-plugin-llm` 0.1.2, `@noctcore/eslint-plugin-monorepo` 0.2.4, `@noctcore/eslint-plugin-observability` 0.3.4, `@noctcore/eslint-plugin-prisma` 0.5.2, `@noctcore/eslint-plugin-react` 0.4.2, `@noctcore/eslint-plugin-rsc` 0.1.2 and `@noctcore/eslint-plugin-security` 0.4.2.

### Fixes

- `@noctcore/eslint-plugin-architecture`, `@noctcore/eslint-plugin-async-safety`, `@noctcore/eslint-plugin-code-quality`, `@noctcore/eslint-plugin-contracts`, `@noctcore/eslint-plugin-llm`, `@noctcore/eslint-plugin-monorepo`, `@noctcore/eslint-plugin-observability`, `@noctcore/eslint-plugin-prisma`, `@noctcore/eslint-plugin-react`, `@noctcore/eslint-plugin-rsc`, `@noctcore/eslint-plugin-security`: Documentation only, no rule behaviour change. ([#46](https://github.com/noctcore/eslint-plugins/pull/46))

  <details><summary>Details</summary>

  Documentation only, no rule behaviour change. The README rules table now marks every rule as either ✅ on in `recommended` or 🔘 opt-in (off or left out of the preset), in a Preset column, so a rule you have to enable yourself no longer shows up as a blank row. Opt-in rule docs say the same in their status line. Package descriptions on npm now list what each plugin actually covers, and the monorepo quick start says plainly that `recommended` enables nothing until you give the rules your workspace scope.

  </details>

- `@noctcore/eslint-plugin-architecture`, `@noctcore/eslint-plugin-security`: Documentation only, no rule behaviour change. ([#46](https://github.com/noctcore/eslint-plugins/pull/46))

  <details><summary>Details</summary>

  Documentation only, no rule behaviour change. The `meta.docs.description` of `require-path-containment`, `server-action-through-client` (security) and `colocated-test-required` (architecture) no longer ends with an "opt-in" note: the rules table and rule page now show that with 🔘. The rules are still left out of `recommended`, so a project that spreads the preset as-is sees no change.

  </details>

## 2026-09-24.2

Published `@noctcore/eslint-plugin-architecture` 0.3.3, `@noctcore/eslint-plugin-async-safety` 0.4.1, `@noctcore/eslint-plugin-code-quality` 0.3.1, `@noctcore/eslint-plugin-contracts` 0.7.1, `@noctcore/eslint-plugin-llm` 0.1.1, `@noctcore/eslint-plugin-monorepo` 0.2.3, `@noctcore/eslint-plugin-observability` 0.3.3, `@noctcore/eslint-plugin-prisma` 0.5.1, `@noctcore/eslint-plugin-react` 0.4.1, `@noctcore/eslint-plugin-rsc` 0.1.1, `@noctcore/eslint-plugin-security` 0.4.1, `@noctcore/eslint-utils` 0.1.2 and `@noctcore/lint-meta-rules` 0.6.1.

### Fixes

- `@noctcore/eslint-plugin-architecture`, `@noctcore/eslint-plugin-async-safety`, `@noctcore/eslint-plugin-code-quality`, `@noctcore/eslint-plugin-contracts`, `@noctcore/eslint-plugin-llm`, `@noctcore/eslint-plugin-monorepo`, `@noctcore/eslint-plugin-observability`, `@noctcore/eslint-plugin-prisma`, `@noctcore/eslint-plugin-react`, `@noctcore/eslint-plugin-rsc`, `@noctcore/eslint-plugin-security`, `@noctcore/lint-meta-rules`: Documentation only, no rule behaviour change. ([#44](https://github.com/noctcore/eslint-plugins/pull/44))

  <details><summary>Details</summary>

  Documentation only, no rule behaviour change. The README now follows the same layout in every
  package: requirements, install, a quick start with `files` and the TypeScript parser, one config
  block for every opt-in rule, the rules table and the severity policy. Every rule doc now has the same
  sections in the same order: why, what it flags, what it does not flag, options, when not to use it.

  </details>

- `@noctcore/eslint-plugin-architecture`, `@noctcore/eslint-plugin-async-safety`, `@noctcore/eslint-plugin-code-quality`, `@noctcore/eslint-plugin-contracts`, `@noctcore/eslint-plugin-llm`, `@noctcore/eslint-plugin-monorepo`, `@noctcore/eslint-plugin-observability`, `@noctcore/eslint-plugin-prisma`, `@noctcore/eslint-plugin-react`, `@noctcore/eslint-plugin-rsc`, `@noctcore/eslint-plugin-security`, `@noctcore/eslint-utils`, `@noctcore/lint-meta-rules`: Documentation only, no rule behaviour change. ([#40](https://github.com/noctcore/eslint-plugins/pull/40))

  <details><summary>Details</summary>

  Documentation only, no rule behaviour change. Each package's npm page now links to its page on the
  docs site (`homepage` and a **Docs** link at the top of the README), and every plugin README states
  its requirements: ESLint 9 or newer, flat config only, and a `recommended` preset that sets no `files`
  and no parser, with a snippet for linting TypeScript. `@noctcore/eslint-utils` ships a README. Rule
  docs describe what a rule does today; third-party credits moved to a short section at the end.

  </details>

- `@noctcore/eslint-plugin-architecture`, `@noctcore/eslint-plugin-async-safety`, `@noctcore/eslint-plugin-code-quality`, `@noctcore/eslint-plugin-contracts`, `@noctcore/eslint-plugin-llm`, `@noctcore/eslint-plugin-monorepo`, `@noctcore/eslint-plugin-observability`, `@noctcore/eslint-plugin-prisma`, `@noctcore/eslint-plugin-react`, `@noctcore/eslint-plugin-rsc`, `@noctcore/eslint-plugin-security`, `@noctcore/eslint-utils`, `@noctcore/lint-meta-rules`: Documentation only, no rule behaviour change. ([#41](https://github.com/noctcore/eslint-plugins/pull/41))

  <details><summary>Details</summary>

  Documentation only, no rule behaviour change. The rules table in each README is now generated from
  the rules' own metadata, with the same columns in every package: in `recommended`, needs options,
  fixable, suggestions, needs type information. Rule links point at the docs site. Every rule doc
  now opens with a one-line status header saying the same. Rules that do nothing until configured
  carry a new `meta.docs.requiresOptions: true`, and `@noctcore/eslint-utils` types that field
  (`NoctcoreRuleDocs`). A project that spreads `recommended` sees no new errors.

  </details>

## 2026-09-24

Published `@noctcore/lint-meta-rules` 0.6.0.

### New

- `@noctcore/lint-meta-rules`: Five rules on two new entry points, promoted from a production NestJS app and parameterised so any project can configure them. ([#38](https://github.com/noctcore/eslint-plugins/pull/38))

  <details><summary>Details</summary>

  Five rules on two new entry points, promoted from a production NestJS app and parameterised so any project can configure them. None is in `RULE_FACTORIES`, and each is inert until you pass the project's own names, so `createAllRules()` is unchanged and no existing consumer sees a new violation.

  `@noctcore/lint-meta-rules/session` fences the seam that mints a session:

  - `createSessionMintCallersRule` reports a call to the minting method (`mintCall`) from any file outside `allowedCallers`, so a new sign-in entry point cannot skip the gate in front of the mint.
  - `createSessionKindStampedRule` reports a mint whose options literal never mentions the principal kind (`field`, default `kind`), or a mint with delegated options in a file that never mentions it, unless the file is in `allowUnstamped`.
  - `createSessionEpochCapturedRule` reports a call into the sign-in seam (`call`) whose arguments never mention the revocation epoch (`field`, default `epoch`). Calls are found by balancing parentheses, so a one-line call is checked too.
  - `createSessionLandingDeclaredRule` reports a file that calls a door method (`doorCalls`) without a declared landing in `doors`, a door whose landing demands a return shape it lacks, a door with an unknown landing or an empty reason, and a declared door that no longer exists.

  `@noctcore/lint-meta-rules/trpc` adds `createIdempotencyKeyParityRule`, which reports a procedure guarded by an idempotency middleware whose client callers never send the key. The decorator and client shapes default to `nestjs-trpc` and a `trpc.<alias>.<method>` proxy, and are options.

  Every rule reads only `sourceGlobs` (or `routerGlobs` and `clientGlobs`), and skips a glob match that is a directory rather than failing on it.

  </details>

## 2026-09-23.2

Published `@noctcore/eslint-plugin-async-safety` 0.4.0, `@noctcore/eslint-plugin-code-quality` 0.3.0, `@noctcore/eslint-plugin-contracts` 0.7.0, `@noctcore/eslint-plugin-llm` 0.1.0, `@noctcore/eslint-plugin-prisma` 0.5.0, `@noctcore/eslint-plugin-rsc` 0.1.0, `@noctcore/eslint-plugin-security` 0.4.0 and `@noctcore/lint-meta-rules` 0.5.0.

### New

- `@noctcore/eslint-plugin-async-safety`: New rule `no-leaky-race-timeout`, in `recommended` at `error`. ([#13](https://github.com/noctcore/eslint-plugins/pull/13))

  <details><summary>Details</summary>

  New rule `no-leaky-race-timeout`, in `recommended` at `error`. It flags the hand-rolled timeout `Promise.race([work, new Promise((_, reject) => setTimeout(reject, ms))])` when the `setTimeout` handle is discarded, or kept but never passed to `clearTimeout` after the race, so the timer stays pending (and keeps a Node process alive) whenever `work` wins. A `clearTimeout` in a `finally`, in a `.finally(...)` on the race, or after the awaited race counts as a fix, as does switching to `AbortSignal.timeout(ms)`. It leaves alone races without a timer, a `setTimeout` imported from `node:timers/promises`, and handles it cannot follow. A project that spreads `recommended` as-is will see new errors wherever it races an uncleared timer.

  </details>

- `@noctcore/eslint-plugin-code-quality`: Two new rules, both in `recommended` at `error`. ([#20](https://github.com/noctcore/eslint-plugins/pull/20))

  <details><summary>Details</summary>

  Two new rules, both in `recommended` at `error`. A project that spreads `recommended` as-is will see
  new errors wherever either pattern is present.

  - `no-elided-code-comments` flags comments whose whole text is an elided-code placeholder:
    `// ... existing code ...`, `/* rest of the function unchanged */`, `// ... other methods ...`,
    `// your code here`, `// (unchanged)`. They are what an agent leaves when it writes a whole file
    from an abbreviated draft, and the code they stand for has usually been deleted. An ellipsis in
    ordinary prose, commented-out spread syntax, a bare `/* ... */`, JSDoc blocks (including
    `@example` code) and `TODO`/`FIXME` comments are left alone.
  - `no-swallowed-assertion` flags an `expect(...)` or `assert(...)` inside a `try`, in a test or
    hook callback, whose `catch` neither rethrows, asserts, calls `fail()`, nor uses the caught error
    for anything but a `console.*` call; and a `.catch()` that swallows an `expect(...).rejects` or
    `.resolves` chain. Either way the failed assertion is dropped and the test passes. `try/finally`,
    expects inside the `catch` (that is `no-conditional-expect`), and retry loops that throw or
    assert after the last attempt are left alone.

  </details>

- `@noctcore/lint-meta-rules`: Two GitHub Actions security rules, both in `RULE_FACTORIES` (so `createAllRules()` now includes them). ([#17](https://github.com/noctcore/eslint-plugins/pull/17))

  <details><summary>Details</summary>

  `github-actions-no-template-injection` reports a `${{ }}` expression expanded into a `run:` script or an `actions/github-script` `script:` when it names attacker-controllable context: issue, PR, discussion and comment titles and bodies, head branch names, commit messages and authors, page names, and `inputs.*` (`checkInputs`, on by default; inputs declared `boolean`, `number` or `choice` are exempt). It scans workflows and composite `action.yml` files. The same expression under `env:`, `with:` or `if:` is left alone, as are `github.sha`, `matrix.*`, `secrets.*` and, unless `checkStepOutputs` is on, `steps.*.outputs.*`.

  `github-actions-least-privilege-permissions` reports a workflow with no top-level `permissions:` (unless every job declares its own), a top-level `write-all` or `read-all`, and each top-level `<scope>: write` not listed in `allowTopLevelWrite`.

  A consumer that registers every catalog rule will see new violations wherever its workflows do any of the above.

  </details>

- `@noctcore/eslint-plugin-llm`: New package: rules for code that calls LLM SDKs. First rule, `no-llm-output-to-sink`, in `recommended` at `error`. ([#19](https://github.com/noctcore/eslint-plugins/pull/19))

  <details><summary>Details</summary>

  It reports text returned by an awaited OpenAI (`chat.completions.create`, `responses.create`), Anthropic (`messages.create`, including a `tool_use` block's `input`) or Vercel AI SDK (`generateText`, `generateObject` from `ai`) call when it reaches `eval`, `new Function`, a `child_process` shell, Prisma's `$queryRawUnsafe` / `$executeRawUnsafe`, `innerHTML` / `outerHTML`, `insertAdjacentHTML`, `document.write`, `dangerouslySetInnerHTML`, the origin of a `fetch` URL or an `fs` path in the same function (OWASP LLM05, Improper Output Handling). It follows `const` bindings and destructuring only, and stays silent once the value goes through a sanitizer, a schema `.parse`, a helper call, a parameter or a `let`, so it needs no configuration. This is a new package, so no existing build changes until you install it and spread `recommended`.

  </details>

- `@noctcore/eslint-plugin-prisma`: New rule `no-request-body-in-write`, in `recommended` at `error`: a project that spreads `recommended` will see new errors wherever a Prisma write takes its payload straight from the request. ([#16](https://github.com/noctcore/eslint-plugins/pull/16))

  <details><summary>Details</summary>

  It flags mass assignment: a write whose `data` (or an `upsert`'s `create` / `update`) is `req.body`, `request.body`, `ctx.request.body`, `req.query`, `await req.json()`, `await request.json()`, `c.req.json()`, `c.req.parseBody()` or `Object.fromEntries` over a `FormData`, directly, through a `const`, as a spread, as a `createMany` element or inside a nested relation write. It also flags the same input used as a write's `where`, where a caller can send operators and widen an `updateMany` or `deleteMany`. It leaves alone anything parsed first (`Schema.parse(req.body)`), fields picked one by one, and spreads it cannot trace to a source. The source list is the `sources` option.

  </details>

- `@noctcore/eslint-plugin-rsc`: New package: React Server Components and App Router correctness rules, framework-neutral where the RSC model allows. One rule, in `recommended` at `error`: `no-navigation-throw-in-try`. ([#15](https://github.com/noctcore/eslint-plugins/pull/15))

  <details><summary>Details</summary>

  `no-navigation-throw-in-try` reports a call to `redirect`, `permanentRedirect`, `notFound`, `forbidden` or `unauthorized` imported from `next/navigation` (aliases and `import * as nav` included) inside a `try` whose `catch` swallows the error those functions throw, so the navigation never happens. A `catch` that calls `unstable_rethrow(error)` from `next/navigation` or rethrows the caught error (`throw error`, also behind a guard such as `if (isRedirectError(error))`) is accepted. Calls outside a `try`, in a `try`/`finally` with no `catch`, in the `catch` or `finally` itself, inside a function merely defined in the `try`, and same-named functions not imported from `next/navigation` are left alone. A project that spreads `recommended` can see new errors, each one a navigation that is currently being swallowed.

  </details>

- `@noctcore/eslint-plugin-contracts`: `require-schema-parse-at-boundary` now follows same-function `const` bindings and knows more boundary reads. ([#14](https://github.com/noctcore/eslint-plugins/pull/14))

  <details><summary>Details</summary>

  `require-schema-parse-at-boundary` now follows same-function `const` bindings and knows more
  boundary reads. `const raw = await res.json(); return raw as User;` is reported, unless the binding
  is read before the cast by anything other than another cast (a guard, a validator call, an `in`
  check) or from a nested function; `let`, destructuring and parameters are not followed. New
  built-in sources: `localStorage.getItem` / `sessionStorage.getItem`, `URLSearchParams` `.get` /
  `.getAll` (including `<x>.searchParams` and a `searchParams` binding), `event.data` in a `message`
  listener, and an Anthropic `tool_use` block's `.input` when a `block.type === 'tool_use'` guard,
  `case`, `.find` or `.filter` proves the block type. OpenAI `JSON.parse(call.function.arguments)` was
  already covered by `JSON.parse`. A union cast target containing a shape claim (`as User | null`) now
  counts as a shape claim. The new `boundaries` option adds your own callees (`readBody`,
  `ipcRenderer.invoke`); it defaults to `[]`.

  The rule stays `off` in `recommended`, so a project that spreads `recommended` as-is sees no new
  errors. A project that has enabled the rule can see new errors from the binding-following, the new
  sources and the union targets.

  </details>

- `@noctcore/eslint-plugin-security`: Two new rules: `no-timing-unsafe-compare`, in `recommended` at `error`, and `require-sanitized-html`, shipped off and left out of `recommended`. ([#18](https://github.com/noctcore/eslint-plugins/pull/18))

  <details><summary>Details</summary>

  `no-timing-unsafe-compare` reports `===`, `!==`, `==`, `!=` and `Buffer#equals` when exactly one
  side is a secret and the other is a runtime value. A secret is decided by provenance, not by name:
  `.digest()` on a `createHmac(...)` chain (through `.update()` calls and `const` bindings), the
  result of `crypto.subtle.sign(...)`, or an expression listed in the new `secretSources` option,
  also when re-encoded through `Buffer.from`, `new Uint8Array` or `.toString()`. It leaves alone
  unkeyed `createHash` digests (ETags, cache keys), comparisons against a literal, `undefined` or
  `null`, two secrets compared with each other (the double-HMAC defence) and length guards. It does
  not check `timingSafeEqual` for a missing length guard, since equal lengths often hold by
  construction and the syntax cannot tell.

  `require-sanitized-html` reports HTML reaching JSX `dangerouslySetInnerHTML`, `innerHTML`,
  `outerHTML` or `insertAdjacentHTML` unless the rule can see it is static markup, a same-file
  `const` bound to static markup, or the result of a sanitizer (`sanitizers`, default
  `DOMPurify.sanitize`, `sanitize`, `sanitizeHtml`, `xss`, `filterXSS`). It is opt-in because real
  code has trusted HTML no syntactic rule can prove safe, such as a syntax highlighter's output;
  name those producers in `trustedSources`.

  A project that spreads `recommended` will see new errors wherever an HMAC digest or Web Crypto
  signature is compared with `===` or `Buffer#equals` instead of `crypto.timingSafeEqual`.
  `require-sanitized-html` changes nothing until you enable it.

  </details>

## 2026-09-23

Published `@noctcore/eslint-plugin-prisma` 0.4.0 and `@noctcore/lint-meta-rules` 0.4.2.

### New

- `@noctcore/eslint-plugin-prisma`: `soft-deletable-tables-require-deleted-at` gains `allowInFunctions`, which exempts named functions in matching files instead of whole files.

  <details><summary>Details</summary>

  `soft-deletable-tables-require-deleted-at` gains `allowInFunctions`, which exempts named functions in matching files instead of whole files. A call belongs to its nearest named enclosing function, looking through anonymous callbacks, so every other query in an exempt file stays policed.

  </details>

## 2026-09-22.4

Published `@noctcore/eslint-plugin-security` 0.3.0.

### New

- `@noctcore/eslint-plugin-security`: New rule `server-action-through-client`, shipped off and left out of `recommended`.

  <details><summary>Details</summary>

  In a module whose first statement is `'use server'`, every exported action must be built
  from an action client named in `actionClients` (`actionClient.inputSchema(...).action(...)`,
  `createServerFn().middleware([...]).handler(...)`), and no raw `export async function` may
  appear. A raw exported function is a public POST endpoint with no input schema, no error
  policy and no middleware, so no auth middleware either. The rule does not decide which client
  is right: a public form built from an unauthenticated client is correct code, and the client's
  name at the definition site is where a reviewer reads that choice.

  Inline actions (`async function x() { 'use server'; ... }` in a component body) cannot go
  through a client and are reported unless `allowInline` is set. Non-function exports, re-exports
  and modules without the directive are left alone. With an empty `actionClients` the rule accepts
  no client and reports every exported action, so enabling it without configuration is loud, not
  silent.

  No consumer's build changes: the rule is opt-in and needs per-project client names.

  </details>

## 2026-09-22.3

Published `@noctcore/eslint-plugin-react` 0.4.0 and `@noctcore/eslint-plugin-security` 0.2.3.

### New

- `@noctcore/eslint-plugin-react`: New rule `no-unguarded-web-storage`, shipped as `error` in `recommended`.

  <details><summary>Details</summary>

  A `localStorage` / `sessionStorage` call must sit inside a `try` block. The property access
  itself throws when storage is disabled (private browsing, blocked cookies, a sandboxed iframe,
  storage partitioning), and `setItem` throws on an exhausted quota. The code compiles and the
  tests pass under jsdom, then the exception lands in a render for a slice of real users.

  The rule flags any storage method call, written bare or through `window.`, `globalThis.` or
  `self.`, with no enclosing `try` at any depth. A `typeof window === 'undefined'` check is not a
  guard: it fences off the server, and the throw happens in the browser. It stays silent for a
  wrapper object, a non-call reference, a locally declared `localStorage`, storage code written as
  text inside a string, and files matched by `allowIn` (tests and specs by default). A suggestion
  wraps a plain expression or return statement in `try { ... } catch { ... }`.

  Projects that spread `react.configs.recommended` will now fail lint on an unguarded storage
  call. Wrap it, move it into a guarded helper, or exempt the path with `allowIn`.

  </details>

### Fixes

- `@noctcore/eslint-plugin-react`, `@noctcore/eslint-plugin-security`: `prefer-lazy-state-init` now matches storage calls written with a global prefix.

  <details><summary>Details</summary>

  `window.localStorage.getItem` and `localStorage.getItem` are one call written two ways, and the
  rule compared the dotted path literally, so the default `localStorage.getItem` entry saw only the
  bare form and every `window.`-prefixed call site went unreported. `window.`, `globalThis.` and
  `self.` are now stripped before matching, and an explicitly configured prefixed path still matches
  as written.

  Also corrects the security plugin's README, which wired an example rule at `warn` against the
  house policy that every rule is `error` or `off`.

  </details>

## 2026-09-22.2

Published `@noctcore/eslint-plugin-architecture` 0.3.2, `@noctcore/eslint-plugin-async-safety` 0.3.2, `@noctcore/eslint-plugin-code-quality` 0.2.2, `@noctcore/eslint-plugin-contracts` 0.6.1, `@noctcore/eslint-plugin-monorepo` 0.2.2, `@noctcore/eslint-plugin-observability` 0.3.2, `@noctcore/eslint-plugin-prisma` 0.3.2, `@noctcore/eslint-plugin-react` 0.3.1, `@noctcore/eslint-plugin-security` 0.2.2 and `@noctcore/eslint-utils` 0.1.1.

### Fixes

- `@noctcore/eslint-utils`: `makeCreateRule` now points every rule's `meta.docs.url` at its rendered page on the docs site, `https://noctcore.github.io/eslint-plugins/rules/<plugin>/<rule>/`, instead of the raw Markdown file on GitHub.

  <details><summary>Details</summary>

  `makeCreateRule` now points every rule's `meta.docs.url` at its rendered page on the docs site,
  `https://noctcore.github.io/eslint-plugins/rules/<plugin>/<rule>/`, instead of the raw Markdown
  file on GitHub. Plugins import `makeCreateRule` at runtime (it is not bundled into their `dist`),
  so consumers pick up the new links as soon as this version resolves in their install; the plugins
  themselves do not need a rebuild or a republish.

  </details>

- `@noctcore/eslint-plugin-architecture`, `@noctcore/eslint-plugin-async-safety`, `@noctcore/eslint-plugin-code-quality`, `@noctcore/eslint-plugin-contracts`, `@noctcore/eslint-plugin-monorepo`, `@noctcore/eslint-plugin-observability`, `@noctcore/eslint-plugin-prisma`, `@noctcore/eslint-plugin-react`, `@noctcore/eslint-plugin-security`: Report the real package version in `meta.version`.

  <details><summary>Details</summary>

  Every plugin published a `meta.version` taken from a literal in its source while the
  version itself came from changesets, so the two drifted: all nine were behind, contracts
  by three minors (it said `0.3.0` while publishing `0.6.0`) and prisma by two (`0.1.0`
  against `0.3.1`). ESLint reads that field to identify a plugin, so anything keyed on
  plugin identity saw a build that had not existed for months.

  The constant is now written from package.json during `version-packages`, and a test
  compares the two so they cannot drift apart again.

  </details>

## 2026-09-22

Published `@noctcore/eslint-plugin-architecture` 0.3.1, `@noctcore/eslint-plugin-async-safety` 0.3.1, `@noctcore/eslint-plugin-code-quality` 0.2.1, `@noctcore/eslint-plugin-contracts` 0.6.0, `@noctcore/eslint-plugin-monorepo` 0.2.1, `@noctcore/eslint-plugin-observability` 0.3.1, `@noctcore/eslint-plugin-prisma` 0.3.1, `@noctcore/eslint-plugin-react` 0.3.0, `@noctcore/eslint-plugin-security` 0.2.1 and `@noctcore/lint-meta-rules` 0.4.1.

### New

- `@noctcore/eslint-plugin-contracts`, `@noctcore/eslint-plugin-react`: `@noctcore/eslint-plugin-react`: **behaviour change for consumers.** The `recommended` preset no longer ships any rule at `warn`.

  <details><summary>Details</summary>

  `@noctcore/eslint-plugin-react`: **behaviour change for consumers.** The `recommended` preset no
  longer ships any rule at `warn`. House policy is `error` or `off`: a warning is a rule nobody obeys,
  and a project that refuses `warn` in its resolved config could not use the preset at all.

  - `no-effect-derived-state`: `warn` to `error`. It fires only on an effect whose whole body is
    `setX(...)` of values read from its own deps; any branch, call, await or cleanup bails out.
  - `require-effect-cancellation`: `warn` to `error`. A state update after an await with nothing to
    cancel it is a real bug, and any recognisable guard (an `AbortController`, a `cancelled` flag, a
    cleanup `return`) silences it.

  Projects that spread `react.configs.recommended` as-is will now fail lint on findings that used to
  print as warnings. To keep the old behaviour, set either rule back yourself after the preset. A test
  in every plugin now fails if any preset emits `warn`.

  `@noctcore/eslint-plugin-contracts`: `money-must-be-decimal` gains a `minorUnitPatterns` option.
  Payment APIs such as Stripe carry money as an integer count of minor units (`amount: 1999` is
  19.99), which is exact in a `number`. List the regex fragments (case-insensitive, unanchored, so
  anchor them: `['^amount$', 'Cents$']`) that name such fields and the rule skips them. The default is
  empty, so nothing changes until you opt in.

  </details>

### Fixes

- `@noctcore/eslint-plugin-architecture`, `@noctcore/eslint-plugin-async-safety`, `@noctcore/eslint-plugin-code-quality`, `@noctcore/eslint-plugin-contracts`, `@noctcore/eslint-plugin-monorepo`, `@noctcore/eslint-plugin-observability`, `@noctcore/eslint-plugin-prisma`, `@noctcore/eslint-plugin-react`, `@noctcore/eslint-plugin-security`: Every rule doc's examples now run as tests.

  <details><summary>Details</summary>

  Every rule doc's examples now run as tests. Each fence is labelled `bad` (the rule must report it), `good` (the rule must not), or `prose` (not run, with the reason stated), and a good example that only passes by moving file or changing options says so.

  Running them corrected three docs. `no-sensitive-fields-in-logs` offered `{ password: redact(password) }` as the fix, which the rule reports twice. `prefer-parallel-awaits` showed module-scope awaits, which the rule never checks. `single-semantic-module` fenced a JSX example as `ts`, where it does not parse. `no-process-exit` gained the example it never had.

  </details>

## 2026-09-21.4

Published `@noctcore/eslint-plugin-prisma` 0.3.0 and `@noctcore/lint-meta-rules` 0.4.0.

### New

- `@noctcore/eslint-plugin-prisma`: Add `mutation-entry-must-reach-audit`, the rule that checks audits exist, where `no-audit-write-in-transaction` only checks where they sit.

  <details><summary>Details</summary>

  For each mutation entry point (a method decorated `@Mutation()` by default, configurable with `entryDecorators`), it follows the calls the TypeScript checker resolved across files and reports the entry when a Prisma write is reachable, no audit write is reachable, and the whole call graph was read. An entry with an edge the rule cannot read (an interface or abstract method, a function held in a parameter, a value typed `any`) is skipped, never reported. `unauditedModels` exempts models whose writes are deliberately not audited, and `ignoreEntries` exempts single entries.

  It proves that an audit is reachable from the entry, not that it runs on every path or records this write, and it does not look at mutations no entry point reaches. It needs type information and throws without it, so it is not in `recommended`. The docs list its blind spots and a measurement on a production API: 80 entries, 7 reported, all 7 hand-checked.

  </details>

- `@noctcore/lint-meta-rules`: Add three stronger config checks on two new entry points, each parameterised for any project.

  <details><summary>Details</summary>

  - `@noctcore/lint-meta-rules/resolved-config`: `createEslintConfigNoWarnRule` resolves each package's effective ESLint config with `calculateConfigForFile` and reports any rule that resolves to `warn`, including a severity a spread preset injects, which the text scan of `no-warn-severity` cannot see. It fails closed on a config that cannot be resolved, including one that breaks for a single file shape.
  - `@noctcore/lint-meta-rules/prisma`: `createTenantModelRegistryParityRule` derives the tenant-bearing models from the Prisma schema and asserts the runtime scope map, the injected exemption registry and the tenant rules' resolved `tenantModels` / `handScopedModels` options all agree, so a new tenant-scoped model cannot ship without the guardrails learning about it. `createPrismaMethodSurfaceRule` asserts the Prisma reads and writes the rules police are exactly the generated client's `<Model>Delegate` methods, so a Prisma upgrade cannot add an unguarded method.

  The resolved-config checks are async and need `@noctcore/harness` 0.3.0 (`runAsync`) and the optional `eslint` peer. The package now depends on `@noctcore/eslint-plugin-prisma` for the shared method sets, schema parser and registry reconciliation.

  </details>

## 2026-09-21.3

Published `@noctcore/eslint-plugin-async-safety` 0.3.0, `@noctcore/eslint-plugin-contracts` 0.5.0, `@noctcore/eslint-plugin-observability` 0.3.0, `@noctcore/eslint-plugin-prisma` 0.2.0 and `@noctcore/lint-meta-rules` 0.3.0.

### New

- `@noctcore/eslint-plugin-prisma`: Six more rules, moved from a consumer's workspace-local plugin and generalized so no project convention or domain name is hardcoded.

  <details><summary>Details</summary>

  - `tenant-scoped-tables-require-where`: unscoped-client reads and bulk writes on tenant models filter by every tenant column; hand-scoped models (`handScopedModels`, the shape of `TenantRegistry['handScopedModels']`) filter by one of their scope columns on any client.
  - `tenant-write-must-carry-tenant-id`: unscoped-client creates on tenant models set every tenant column in `data`.
  - `no-cross-tenant-id-in-where`: a tenant id in `where` / `data` is never read from a client-input root. Polices every model unless `tenantModels` narrows it. In `recommended`.
  - `soft-deletable-tables-require-deleted-at`: filtered reads and bulk writes on soft-deletable models exclude deleted rows, recognising configured helper spreads.
  - `restrict-model-writes`: one configurable single-writer fence replacing three per-domain rules. Each restriction names its models, the files allowed to write them and optionally the columns it is scoped to; nested relation writes are derived from the Prisma schema. It fences who writes and does NOT validate state transitions.
  - `no-audit-write-in-transaction`: no audit-log write inside a `$transaction` callback. Moved from a rule named `mutating-service-must-audit` and renamed for what it does: it does NOT check that mutations are audited. In `recommended`.

  The tenant, soft-delete and write-fence rules take the project's model lists as options that default to empty, and are left out of `recommended`. Also exports the `ModelWriteRestriction` type.

  </details>

- `@noctcore/eslint-plugin-contracts`, `@noctcore/lint-meta-rules`: New: `createTranslationDeadKeysRule`, a whole-program dead translation-key check, on a new entry point `@noctcore/lint-meta-rules/i18n`.

  <details><summary>Details</summary>

  Dead-key detection cannot be sound as an ESLint rule: a per-file rule never sees every call site, and
  keys flow as data. This lint-meta factory walks every configured source file once, resolves call
  sites with the same visitor and catalog loader as `noctcore-contracts/translation-key-exists`, and
  also counts every string literal, template literal and `+` chain in the source as a possible key. It
  reports only keys that no call names and no string spells, and it reports no dead key at all when a
  source file cannot be analysed. Configure it with catalog locations and source globs; there are no
  built-in paths. Blind spots are listed in `docs/rules/translation-dead-keys.md`.

  The main entry point is unchanged and still never loads ESLint. The `i18n` entry needs the optional
  peers `eslint` (>= 9) and `@typescript-eslint/parser`.

  `@noctcore/eslint-plugin-contracts` now exports the i18n building blocks behind
  `translation-key-exists` (`createTranslationVisitor`, `catalogsForNamespace`, `catalogHasKey`,
  `catalogHasPrefix`, `translationSettingsOf`, `TRANSLATION_DEFAULTS` and their types), so the two
  checks share one implementation. Export-only: no rule behaviour changes.

  </details>

- `@noctcore/eslint-plugin-async-safety`, `@noctcore/eslint-plugin-observability`: The `recommended` presets no longer ship any rule at `warn`.

  <details><summary>Details</summary>

  The `recommended` presets no longer ship any rule at `warn`. House policy is `error` or `off`: a
  warning is a rule nobody obeys. A test in each package now fails if a preset emits `warn` again.

  `@noctcore/eslint-plugin-async-safety`:

  - `forward-abort-signal`: `warn` to `error`. A dead `signal` parameter is a real bug, and the rule
    already counts any forwarding shape as a pass.
  - `no-concurrent-shared-mutation`: `warn` to `error`. A lost update is a real bug, and the rule
    already skips order-tolerant writes and plain overwrites.
  - `prefer-parallel-awaits`: `warn` to `off`. It is a latency hint, not a correctness bug, and
    sequential awaits are often deliberate (one transaction client, rate limits, ordered test setup).
    Enable it yourself where you want the nudge.

  `@noctcore/eslint-plugin-observability`:

  - `no-sensitive-fields-in-logs`: `warn` to `error`. A miss leaks a credential into a long-lived log
    sink; a false positive costs a rename or an explicit `redact()`. Turn it off in config for tests
    that log a secret on purpose to prove a redaction boundary.

  This can surface new errors in projects that use the preset as-is, hence the minor bump.

  </details>

### Fixes

- `@noctcore/lint-meta-rules`: Test-only: the five CI-hygiene rules (`github-actions-sha-pinned`, `github-actions-runner-pinned`, `service-image-digest-pin`, `dockerfile-base-image-digest-pin`, `security-scanner-version-parity`) now also run against a real temp directory containing `.github/workflows/` and `.devcontainer/`, through the real `harness lint-meta` CLI under Bun.

  <details><summary>Details</summary>

  Test-only: the five CI-hygiene rules (`github-actions-sha-pinned`, `github-actions-runner-pinned`,
  `service-image-digest-pin`, `dockerfile-base-image-digest-pin`, `security-scanner-version-parity`)
  now also run against a real temp directory containing `.github/workflows/` and `.devcontainer/`,
  through the real `harness lint-meta` CLI under Bun. The fake-context tests could not catch the Bun
  dot-directory glob bug fixed in `@noctcore/harness` 0.3.0; these do. All five fail on harness 0.2.0
  (including the false "no workflow pins" report that hid a real 8.19.0 vs 8.18.0 drift) and pass on
  0.3.0. No runtime change.

  </details>

## 2026-09-21.2

Published `@noctcore/eslint-plugin-contracts` 0.4.0, `@noctcore/eslint-plugin-prisma` 0.1.0 and `@noctcore/eslint-plugin-react` 0.2.1.

### New

- `@noctcore/eslint-plugin-prisma`: New package: Prisma tenancy and transaction guardrails, moved from a consumer's workspace-local plugin so projects inherit them by installing a package instead of copying rules.

  <details><summary>Details</summary>

  New package: Prisma tenancy and transaction guardrails, moved from a consumer's workspace-local plugin so projects inherit them by installing a package instead of copying rules. Four rules, all in `recommended`: `no-unscoped-prisma-outside-allowlist`, `no-raw-sql-outside-allowlist`, `prisma-write-in-transaction` and `prisma-tx-uses-tx-not-client`.

  No project convention is hardcoded. The Prisma receiver name (`receiverPattern`, default `prisma`), the unscoped client's property (`unscopedProperty`, default `unscoped`), escape-hatch functions (`escapeHatchFns`, default none), extra client properties such as a repository's `this.client` (`clientProperties`, default none) and transaction-client names (`txRootNames`, default `tx`) are all documented options. Allowlist globs match both the absolute path and the workspace-root-relative path, with no glob dependency.

  Also exports the shared building blocks: the Prisma method sets, a small schema reader and `reconcileTenantRegistry`.

  </details>

- `@noctcore/eslint-plugin-contracts`: Add `translation-key-exists`: a static i18next / react-i18next translation key (`t(...)`, `i18n.t(...)`, `getFixedT`, `<Trans i18nKey>`) must exist in the catalog of the namespace in scope.

  <details><summary>Details</summary>

  Add `translation-key-exists`: a static i18next / react-i18next translation key (`t(...)`, `i18n.t(...)`, `getFixedT`, `<Trans i18nKey>`) must exist in the catalog of the namespace in scope. Namespace-aware (`useTranslation('ns')`, namespace arrays, `keyPrefix`, `ns:key`, `{ ns }`, `TFunction<'ns'>` parameters, same-file constants, a `namespaceIdentifiers` map, and literal types under typed linting), plural and context aware, and silent on dynamic keys and opaque options. Catalog locations are configured with `catalogs` (`{ns}` templates, `keyPath` subtrees); there is no built-in location. Ships `off` in `recommended` until configured.

  </details>

### Fixes

- `@noctcore/eslint-plugin-react`: `max-hook-return-surface` no longer crashes on a top-level `return` in a hook file.

  <details><summary>Details</summary>

  `max-hook-return-surface` no longer crashes on a top-level `return` in a hook file. Its enclosing-function walk stopped only on `undefined`, but `Program.parent` is `null` at runtime, so the walk dereferenced `null` once it climbed past `Program`.

  </details>

## 2026-09-21

Published `@noctcore/eslint-plugin-architecture` 0.3.0, `@noctcore/eslint-plugin-async-safety` 0.2.0, `@noctcore/eslint-plugin-code-quality` 0.2.0, `@noctcore/eslint-plugin-contracts` 0.3.0, `@noctcore/eslint-plugin-observability` 0.2.0, `@noctcore/eslint-plugin-security` 0.2.0 and `@noctcore/lint-meta-rules` 0.2.0.

### New

- `@noctcore/eslint-plugin-code-quality`: Add four test-hygiene rules ported from tsforge (MIT), all on in `recommended`: `no-vacuous-expect`, `no-conditional-expect`, `fake-timers-must-be-restored` and `no-real-network-in-unit-tests`.

  <details><summary>Details</summary>

  Add four test-hygiene rules ported from tsforge (MIT), all on in `recommended`: `no-vacuous-expect`, `no-conditional-expect`, `fake-timers-must-be-restored` and `no-real-network-in-unit-tests`. `fake-timers-must-be-restored` accepts a restore that lives in a shared suite the file imports and calls (`followImportedSuites`, `sharedSuiteModules`). `no-conditional-expect` does not treat loops as conditional unless `checkLoops` is set.

  </details>

- `@noctcore/eslint-plugin-security`: Add `no-user-controlled-fetch-url` (SSRF) and `no-user-controlled-redirect` (open redirect), ported from tsforge (MIT) and both in `recommended`.

  <details><summary>Details</summary>

  Add `no-user-controlled-fetch-url` (SSRF) and `no-user-controlled-redirect` (open redirect), ported from tsforge (MIT) and both in `recommended`. They check that a URL's origin is fixed at authoring time, catch the `https://host${p}` userinfo trick, resolve in-file `const` bindings, and take `trustedOrigins`, `sanitizers` and `trustedPaths` options. The redirect rule's `redirectCallees` names the URL argument index, so Express `res.redirect(302, url)` is covered.

  </details>

- `@noctcore/eslint-plugin-architecture`: Add `single-semantic-module`, ported from `@boring-stack-pkg/eslint-plugin-module-boundaries` 0.2.0 (MIT) so it runs on ESLint 10.

  <details><summary>Details</summary>

  Add `single-semantic-module`, ported from `@boring-stack-pkg/eslint-plugin-module-boundaries` 0.2.0 (MIT) so it runs on ESLint 10. A module's exported declarations are classified by AST shape into `type`, `constant`, `function`, `class`, `react-component`, `hook`, `schema` or `enum`, and a mix is reported unless an `allow` group covers it. `ignorePrivateDeclarations` defaults to `true`, so a private render helper or filter constant is not a second concern, and a declaration exported later by name (`export { x }`, `export default X`) counts as exported. Ships `off` in `recommended`.

  </details>

- `@noctcore/eslint-plugin-contracts`: Add `fetch-must-check-ok`: a fetch response must be checked with `.ok` or a status comparison before `.json()` parses its body.

  <details><summary>Details</summary>

  Add `fetch-must-check-ok`: a fetch response must be checked with `.ok` or a status comparison before `.json()` parses its body. Ported from tsforge `typescript-core/fetch-must-check-ok` (MIT) with its full test suite. Adds a `fetchFunctions` option (default `['fetch']`) for wrappers and dotted callees. On at `error` in `recommended`.

  </details>

- `@noctcore/eslint-plugin-contracts`: Add `schema-enum-field-consistency`: a field that is an enum in one zod object schema of a module must not be widened to `z.string()` in another, which leaks `string` to every consumer of the wire type.

  <details><summary>Details</summary>

  Add `schema-enum-field-consistency`: a field that is an enum in one zod object schema of a module must not be widened to `z.string()` in another, which leaks `string` to every consumer of the wire type. Upstreamed from Settly's local rule. Options: `zodIdentifiers` (default `['z']`), `ignoreFields` (default `[]`), `enumIdentifierPattern` (default unset). On at `error` in `recommended`.

  </details>

- `@noctcore/eslint-plugin-observability`: Add `audit-pii-declared`: a PII-shaped key written into an audit payload (`metadata`, `before`, `after`) must be declared, either in `registeredFields` (the keys a purge job scrubs) or in `nonPiiFields`.

  <details><summary>Details</summary>

  Add `audit-pii-declared`: a PII-shaped key written into an audit payload (`metadata`, `before`, `after`) must be declared, either in `registeredFields` (the keys a purge job scrubs) or in `nonPiiFields`. Payloads it cannot read are reported unless `reportOpaque` is off. It enforces declaration, not deletion, and is inert until `auditCallees` is set. Enabled at `error` in `recommended`. `no-sensitive-fields-in-logs` now shares its name matcher from `utils`, with no behavior change.

  </details>

- `@noctcore/lint-meta-rules`: Add five CI-hygiene rule factories (category `ci`): `createGithubActionsShaPinnedRule`, `createGithubActionsRunnerPinnedRule`, `createServiceImageDigestPinRule`, `createDockerfileBaseImageDigestPinRule` and `createSecurityScannerVersionParityRule`.

  <details><summary>Details</summary>

  Add five CI-hygiene rule factories (category `ci`): `createGithubActionsShaPinnedRule`, `createGithubActionsRunnerPinnedRule`, `createServiceImageDigestPinRule`, `createDockerfileBaseImageDigestPinRule` and `createSecurityScannerVersionParityRule`. Each project-specific constant (workflow and Dockerfile/compose globs, skip dirs, the floating-label pattern, the unpinned-image exemption list, and the scanner name, variables and hook path) is a factory option with a default.

  </details>

- `@noctcore/eslint-plugin-async-safety`: Add `require-client-timeout`: reports a configured client call or `new` whose options object literal sets none of the listed timeout keys.

  <details><summary>Details</summary>

  Add `require-client-timeout`: reports a configured client call or `new` whose options object literal sets none of the listed timeout keys. It ships with no built-in client list (`clients: []`, inert by default) and, like `require-fetch-timeout`, stays silent on spreads and opaque option bags. Enabled at `error` in `recommended`.

  </details>

### Fixes

- `@noctcore/lint-meta-rules`: Bump the `@noctcore/harness` dependency range to `^0.2.0`.

  <details><summary>Details</summary>

  Bump the `@noctcore/harness` dependency range to `^0.2.0`. No consumed API changed (types and runtime exports used by this package — `IMetaRule`, `IViolation`, `IMetaCtx`, `DEFAULT_BASELINE_DIR`, `isGrandfathered`, `loadBaseline` — are unchanged between harness 0.1.0 and 0.2.0); this only widens the resolvable dependency range.

  </details>

- `@noctcore/lint-meta-rules`: Require `@noctcore/harness` `^0.3.0`.

  <details><summary>Details</summary>

  This is a correctness bump, not housekeeping. Harness 0.3.0 fixes `ctx.glob`, which
  under Bun returned an empty list for any dot-directory segment, including a fully
  literal `.github/workflows/ci.yml`. Four of this package's CI-hygiene rules glob
  exactly that path by default, so on harness 0.2.0 under Bun they reported nothing at
  all, and `security-scanner-version-parity` reported a false violation while hiding a
  real scanner drift.

  A caret range on a `0.x` version never crosses the minor, so `^0.2.0` could not pick
  the fix up on its own.

  </details>

## 0.1.0 to 0.2.0

The first releases, all on 2026-07-13, came before changesets drove the release notes.

`0.1.0` was the first release of `@noctcore/eslint-plugin-architecture`, `@noctcore/eslint-plugin-async-safety`, `@noctcore/eslint-plugin-code-quality`, `@noctcore/eslint-plugin-contracts`, `@noctcore/eslint-plugin-monorepo`, `@noctcore/eslint-plugin-observability`, `@noctcore/eslint-plugin-react`, `@noctcore/eslint-plugin-security`, `@noctcore/eslint-utils` and `@noctcore/lint-meta-rules`.

`0.2.0` grew four plugins:

- `@noctcore/eslint-plugin-architecture` added `barrel-purity`, `filename-matches-export`, `colocated-test-required` (opt-in) and `max-import-depth`.
- `@noctcore/eslint-plugin-contracts` added `require-error-cause`, `restrict-throw-to-taxonomy`, `require-registered-keys`, `env-var-schema-parity` and `require-schema-parse-at-boundary`; the last three are inert until configured.
- `@noctcore/eslint-plugin-monorepo` added `no-unexported-subpath-import` (needs `scopes`, off in recommended).
- `@noctcore/eslint-plugin-react` added `prefer-lazy-state-init`, `no-jsx-in-hooks`, `component-props-naming`, and the conservative `warn`-level `require-effect-cancellation` and `no-effect-derived-state`.

These versions were released before changesets; their entries are in each package's `CHANGELOG.md`.
