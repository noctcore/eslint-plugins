# @noctcore/eslint-plugin-nestjs

## 0.4.3

Release notes for the publish run with this version, with every package it published and the full text of each entry: [2026-12-25](https://github.com/noctcore/eslint-plugins/releases/tag/2026-12-25).

### Patch Changes

- Rules no longer crash on classes in plain JavaScript files. ([#505](https://github.com/noctcore/eslint-plugins/pull/505))

## 0.4.2

Release notes for the publish run with this version, with every package it published and the full text of each entry: [2026-12-19](https://github.com/noctcore/eslint-plugins/releases/tag/2026-12-19).

### Patch Changes

- Resolve names through the indexed `findVariable` from `@noctcore/eslint-utils`, so files with many top-level declarations lint faster. ([#456](https://github.com/noctcore/eslint-plugins/pull/456))

- Updated dependencies: `@noctcore/eslint-utils@0.4.0`

## 0.4.1

### Patch Changes

- [#375](https://github.com/noctcore/eslint-plugins/pull/375) [`296da79`](https://github.com/noctcore/eslint-plugins/commit/296da799c39d7f40963ffb6c8d6792466fc6ac01) Thanks [@dependabot](https://github.com/apps/dependabot)! - Require @typescript-eslint/utils 8.74 or newer. Rule behavior is unchanged; the plugins now follow the narrower object literal member types that release ships.
- Updated dependencies [[`296da79`](https://github.com/noctcore/eslint-plugins/commit/296da799c39d7f40963ffb6c8d6792466fc6ac01), [`f2b2aa9`](https://github.com/noctcore/eslint-plugins/commit/f2b2aa94843f4fe91ffad314521aa896f0f8046f)]:
  - @noctcore/eslint-utils@0.3.1

## 0.4.0

### Minor Changes

- [#291](https://github.com/noctcore/eslint-plugins/pull/291) [`59eab31`](https://github.com/noctcore/eslint-plugins/commit/59eab31c6587608b723307025c6a86c56361ebb7) Thanks [@Shironex](https://github.com/Shironex)! - Six new rules for apps on `@noctcore/jobs`, all on in `recommended`:
  
  - `worker-extends-job-host`: a `@Worker(queue)` class from `@noctcore/jobs` must extend `JobHost` (directly or through a base class in the same file); in an app that uses the package, a NestJS `@Processor` / `WorkerHost` worker is reported too.
  - `no-dynamic-job-name`: the job name of `add()` on a jobs queue and the name of a `@Sweep()` must not be built at run time (template with substitutions, concatenation, call, `process.env` read).
  - `add-requires-dedupe`: every `add()` on a jobs queue passes `{ dedupe: ... }`; a raw `jobId` or `deduplication` in its options is reported.
  - `no-raw-bullmq-queue-add`: `.add()` / `.addBulk()` on a BullMQ queue (`queue.bull`, `new Queue(...)`, `@InjectQueue` from `@nestjs/bullmq`, a `Queue` annotation) is reported.
  - `queue-registration-through-define-queue`: `new Queue` / `new Worker` / `new QueueEvents` from `bullmq` and `BullModule.registerQueue(Async)` are reported; queues come from `defineQueue` and `JobsModule.forFeature`.
  - `no-direct-rate-limit`: BullMQ `rateLimit()` on a queue or worker, `Worker.RateLimitError()` and `new RateLimitError()` are reported; pause with `pauseQueue` / `pauseFor`.
  
  Each rule checks for the package itself. `worker-extends-job-host` (for `@Worker`), `no-dynamic-job-name` and `add-requires-dedupe` only read files that import `@noctcore/jobs`; the other three, and the `@Processor` half of `worker-extends-job-host`, also read files of a project whose `package.json` (from the file's directory up to the workspace root) declares it. A project that spreads `recommended` and does not use `@noctcore/jobs` sees no new errors. A project that does use it will see errors wherever BullMQ is used beside it by hand, which is what the rules are for; `allowIn` on the three BullMQ rules exempts files such as seed scripts and tests.
  
  `queue-add-requires-dedup-key` (opt-in) now skips files that import `@noctcore/jobs`, whose `JobQueue`s take `dedupe` and drop a `jobId`; there it could not be satisfied together with `add-requires-dedupe`. Outside such files nothing changes.

### Patch Changes

- Updated dependencies [[`88d49c9`](https://github.com/noctcore/eslint-plugins/commit/88d49c9f5dc6366018dcc2cda9351426d873add3), [`57d72ff`](https://github.com/noctcore/eslint-plugins/commit/57d72ff1b4970e8c1d01587d10ca96ece0a0177f), [`a8cd70b`](https://github.com/noctcore/eslint-plugins/commit/a8cd70b23d98942e5a7a51fc856d4ffc26450da9), [`e3cab3e`](https://github.com/noctcore/eslint-plugins/commit/e3cab3e9964f045e3072eef4674a7972cd211d1c), [`eb46637`](https://github.com/noctcore/eslint-plugins/commit/eb46637f2de21dfc461dd73931dbb619258b79bf)]:
  - @noctcore/eslint-utils@0.3.0

## 0.3.0

### Minor Changes

- [#246](https://github.com/noctcore/eslint-plugins/pull/246) [`74f4b74`](https://github.com/noctcore/eslint-plugins/commit/74f4b744f46e07c2ac2cae114da3bb11b85b36b2) Thanks [@Shironex](https://github.com/Shironex)! - Add `job-options-must-set-attempts`, an opt-in rule that reports a BullMQ `<queue>.add(name, data, options)` or `<queue>.addBulk([...])` job whose options and queue defaults set no `attempts`, so a single transient failure would lose the job. The call's options are laid over the `defaultJobOptions` of a `new Queue(...)` imported from `bullmq` and stored in the same binding in the same file; defaults set anywhere else are not seen. With `requireBackoff` (default `true`), a number `attempts` other than `1` must also come with a `backoff`. Options or `addBulk` jobs that are not object literals, a spread that may hold the missing key, an `attempts` that is not a number literal and any `FlowProducer` call are skipped; in `addBulk`, only the elements of the list (or what a `map` / `flatMap` callback returns) count as jobs; `queuePattern` picks which receivers count as queues, as in the other queue rules. The rule is not in `recommended`, so it adds no errors to a project spreading `recommended`.
  
  The shared `this` resolver no longer throws on a `this` at the top level of a file, which crashed `worker-must-listen-failed` on code such as `this.worker.on('failed', handler)` outside a class. Such a file now lints instead of failing with a crash, so `worker-must-listen-failed` can report it as it would any other file, for example `missingListener` on a top-level `this.worker = new Worker(...)` with no `failed` listener.

- [#247](https://github.com/noctcore/eslint-plugins/pull/247) [`96fcf50`](https://github.com/noctcore/eslint-plugins/commit/96fcf50870127500bce914ef5f8d9ecf741161cb) Thanks [@Shironex](https://github.com/Shironex)! - Add `queue-options-must-set-retention`, an opt-in rule that reports a BullMQ `<queue>.add(name, data, options)` job whose options and queue defaults leave out `removeOnComplete` or `removeOnFail`, so finished jobs would pile up in Redis. One report per call names every missing key, and the `require` option (default both keys) narrows which keys are checked. A literal `false` counts as set, since keeping finished jobs on purpose is a valid choice; only a missing key, or a value of `undefined`, is reported. The call's options are laid over the `defaultJobOptions` of a `new Queue(...)` imported from `bullmq` and stored in the same binding in the same file; defaults set anywhere else (`BullModule.registerQueue`, another file) are not seen. Options or `defaultJobOptions` that are not object literals, a spread that may hold the key, `addBulk` calls and flow objects passed to `add` are skipped; `queuePattern` picks which receivers count as queues, as in the other queue rules. The rule is not in `recommended`, so a project spreading `recommended` sees no new errors.

- [#248](https://github.com/noctcore/eslint-plugins/pull/248) [`704501e`](https://github.com/noctcore/eslint-plugins/commit/704501e3a916ecd89ff54a2531ebdb1cfbfe1cd0) Thanks [@Shironex](https://github.com/Shironex)! - Add `worker-concurrency`, an opt-in rule that reports a literal BullMQ worker `concurrency` of 0 or below (`0`, `-0`, `-1`) or that is not a whole number (`2.5`), in the options of a `new Worker(name, processor, options)` imported from `bullmq` (renamed imports count, a `Worker` from elsewhere does not) and in the second argument of `@Processor(queue, options)`. With `requireExplicit` (default `false`), a worker whose options literal has no `concurrency` key, or that has no options, is reported too. Values that are not number literals (identifiers, member accesses, calls, strings), options passed by name, a spread that may hold the key, `new bullmq.Worker(...)` through a namespace import, the `worker.concurrency = n` setter and the first-argument object of `@Processor({ name, ... })` are skipped. The rule is not in `recommended`, so a project spreading `recommended` sees no new errors; turn it on with `'noctcore-nestjs/worker-concurrency': 'error'`.

- [#249](https://github.com/noctcore/eslint-plugins/pull/249) [`e2ba660`](https://github.com/noctcore/eslint-plugins/commit/e2ba66096869f342c97cac24952e7851ae9bdd79) Thanks [@Shironex](https://github.com/Shironex)! - Add `redis-client-from-factory`, an opt-in rule that reports a `new Redis(...)` or `new IORedis(...)`, and the inline `connection: { ... }` object of a BullMQ `new Queue(name, options)` or `new Worker(name, processor, options)`, whose options do not come from a configured factory call. A factory call is accepted directly or as a spread inside an object literal (`new Redis(getRedisOptions())`, `new Redis({ ...getRedisOptions(), db: 1 })`). A client with no argument, a literal or template literal, a call to an unlisted function, or an object literal with no factory spread is reported; an identifier or member expression is not followed and not reported. `Queue` and `Worker` are recognised by their `bullmq` import, renamed or not. The rule needs `factoryFunctions` (the names of your options factories) and does nothing until it is set; `clientClasses` replaces the default `Redis`, `IORedis`, and `allowIn` replaces the default of test files, so add the module that defines the factory to it. The rule is not in `recommended`, so a project spreading `recommended` sees no new errors.

## 0.2.0

### Minor Changes

- [#234](https://github.com/noctcore/eslint-plugins/pull/234) [`c7d704d`](https://github.com/noctcore/eslint-plugins/commit/c7d704d4fa39b24b500b5dff4b3af857ba288482) Thanks [@Shironex](https://github.com/Shironex)! - Add two BullMQ worker rules, both on in `recommended` at `error`. A project spreading `recommended` will see new errors.
  
  `worker-must-listen-failed` reports a `new Worker(...)` imported from `bullmq` (renamed imports included) that has no `.on('failed', ...)` listener in the same file, and a `new Worker(...)` written as a bare statement with nothing chained on it. A listener chained on the constructor or attached through the same binding (`worker.on(...)`, `this.worker.on(...)`, `addListener` and `prependListener` too) anywhere in the file counts, and so does a worker that is returned, passed to a function or stored in another binding. Bindings are resolved through scope, so two workers named `worker` in different functions are checked apart, while `this.worker` is shared with a base class or subclass declared in the same file, so a base service that wires the listeners covers its subclass's worker. A worker held in a field of a class whose base comes from another module is not reported, since that base may listen. A listener whose event name is not a static string (an enum member, a loop variable) counts for every event. NestJS `@Processor` classes extending `WorkerHost` are not affected. To fix a report, add `worker.on('failed', (job, err) => logger.error({ jobId: job?.id, err }))` or chain it on the constructor. The `requiredEvents` option (default `['failed']`) can ask for more events.
  
  `worker-must-implement-close` reports a class that creates a `bullmq` `Worker` in an instance field (a field initialiser, or `this.worker = new Worker(...)` in a method) when none of its close methods calls `this.worker.close()`, directly, through a local alias (`const self = this` included) or through a helper method it calls on `this` or `super`. A worker the close method passes to a function (`closeQuietly(this.worker)`) or puts in an array literal counts as closed there. A close method inherited from a base class in the same file counts; a class extending a base from another module or a `declare class`, or with an abstract close method, is not reported. The default close methods are `close`, `shutdown`, `dispose`, `onModuleDestroy`, `onApplicationShutdown` and `beforeApplicationShutdown`; `closeMethodNames` replaces the list. To fix a report, add `async onModuleDestroy() { await this.worker.close(); }`.
  
  To keep the old behaviour, turn either rule off after spreading the preset: `'noctcore-nestjs/worker-must-listen-failed': 'off'` or `'noctcore-nestjs/worker-must-implement-close': 'off'`.

## 0.1.0

### Minor Changes

- [#160](https://github.com/noctcore/eslint-plugins/pull/160) [`f9378ce`](https://github.com/noctcore/eslint-plugins/commit/f9378ce59135d6dabcf8844ec98b8da7b31431ea) Thanks [@Shironex](https://github.com/Shironex)! - New package `@noctcore/eslint-plugin-nestjs` for NestJS and BullMQ background work, starting at 0.1.0 with three rules:
  
  - `schedule-states-time-zone` (in `recommended` at `error`): a `@Cron` states `timeZone` (or `utcOffset`), and a BullMQ `upsertJobScheduler` or `repeat: { pattern }` states `tz`. The `zones` option restricts which zones may be stated.
  - `queue-add-requires-dedup-key` (opt-in): every `<queue>.add` / `.addBulk` job carries a `jobId` or `deduplication` in literal options.
  - `job-name-must-be-constant` (opt-in): queue and job names in `@Processor`, `@InjectQueue` and `<queue>.add` are shared constants, not inline strings.

### Patch Changes

- Updated dependencies [[`5370208`](https://github.com/noctcore/eslint-plugins/commit/5370208686ef812a0387e89ebb5a794adb6d7dd3), [`4e1129f`](https://github.com/noctcore/eslint-plugins/commit/4e1129f70f9449f4feee9dca6228f2d6432393c5), [`6ef2434`](https://github.com/noctcore/eslint-plugins/commit/6ef2434bae1749d4d0ef5c8368cd8e762ba2a91c), [`bd8ee6a`](https://github.com/noctcore/eslint-plugins/commit/bd8ee6afedd488ed8f582c0d3d9293db44cca7a7), [`663c5dd`](https://github.com/noctcore/eslint-plugins/commit/663c5ddb58c9b93449d2e673715f2f7133563a70), [`a935769`](https://github.com/noctcore/eslint-plugins/commit/a935769c3895387adcdd7bdaddd8354c7f3559b5), [`e6bfa65`](https://github.com/noctcore/eslint-plugins/commit/e6bfa651c1e9ed13907f2388ce9cd2ea9622a80d)]:
  - @noctcore/eslint-utils@0.2.0
