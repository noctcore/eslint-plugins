# `noctcore-prisma/no-external-io-in-transaction`

> Do not call an external service (HTTP, mail, storage, a queue) inside a `$transaction` callback.

<!-- begin generated rule header -->
🔘 Opt-in: not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

An interactive transaction holds a pooled connection, and every row lock it has taken, until its
callback returns. A network call inside the callback holds all of that for as long as the remote end
takes to answer, so one slow provider stalls every request that waits on those rows and drains the
pool. The call is not undone by a rollback either: the mail is sent and the file is uploaded even
when the transaction that justified them fails.

```ts bad
await prisma.$transaction(async (tx) => {
  const invoice = await tx.invoice.create({ data });
  await fetch(webhookUrl, { method: 'POST', body: JSON.stringify(invoice) });
});
```

```ts good
const invoice = await prisma.$transaction(async (tx) => tx.invoice.create({ data }));
await fetch(webhookUrl, { method: 'POST', body: JSON.stringify(invoice) });
```

## What it flags

A call matching one of `receivers` anywhere inside a function passed to `<anything>.$transaction(...)`,
including callbacks nested inside it (`rows.map(...)`). Which calls leave the process is a
per-project fact, so they are named in the option:

- **`name`** matches a call of the bare function `name(...)` (`fetch(url)`), the same function called
  through a global host (`globalThis.fetch(url)`, `window.fetch(url)`, `self.fetch(url)`), and a
  method call whose receiver chain has a member or root named `name` (`this.mailService.send()`, `mailService.send()`,
  `this.storageService.client.put()`).
- **`receiver.method`** matches only that method, called on a receiver whose last name matches
  `receiver`: `*Queue.add` matches `this.emailQueue.add(...)`, not
  `this.emailQueue.getJobCounts()`.

`*` matches any run of characters inside one name.

```ts bad reports=3 options={"receivers":["fetch","storageService","mailService","*Queue.add"]}
await this.prisma.$transaction(async (tx) => {
  const file = await tx.file.create({ data });
  await this.storageService.putObject(file.key, body);
  await this.mailService.send({ to, subject });
  await this.emailQueue.add('notify', { fileId: file.id });
});
```

```ts good options={"receivers":["fetch","storageService","mailService","*Queue.add"]}
const file = await this.prisma.$transaction(async (tx) => tx.file.create({ data }));
await this.storageService.putObject(file.key, body);
await this.mailService.send({ to, subject });
await this.emailQueue.add('notify', { fileId: file.id });
```

## What it does not flag

- **Anything not named in `receivers`.** The default is `['fetch']` alone. An SDK client, an HTTP
  wrapper or a payment gateway is reported only once it is listed.
- **A name that only resembles a configured one.** Names match whole (`mailService` does not match
  `this.mailServiceConfig`), unless the entry uses `*`.
- **The array form** `$transaction([...])`: it holds no callback.
- **A call outside the callback**, before the transaction or after it commits.
- **A transaction opened through a wrapper** that does not spell `$transaction`, and a service
  reached through a differently named binding. This is name and shape matching with no type
  information.

A function defined inside the callback and never called there is still reported: the rule reads
where the call is written, not whether it runs.

A queue push inside a transaction is the classic trap of the outbox pattern: the job can run before
the transaction commits, or after it rolls back. If you push inside on purpose because your queue
shares the database, leave that queue out of `receivers`.

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `receivers` | `string[]` | `['fetch']` | Calls that leave the process: a function or receiver name, or `receiver.method`, with `*` globs. Setting it replaces the default; an empty list reports nothing. |

```js
'noctcore-prisma/no-external-io-in-transaction': ['error', {
  receivers: ['fetch', 'httpService', 'storageService', 'mailService', '*Queue.add', 'paymentGateway.charge'],
}],
```

## When not to use it

If your transactions are short by construction (no interactive transactions, only the array form),
there is nothing for this rule to read.

## Related

- [`no-audit-write-in-transaction`](./no-audit-write-in-transaction.md) is the same shape for an
  audit write, which should survive a rollback rather than be undone by it.
