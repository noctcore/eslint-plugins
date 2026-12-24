import { ruleTester } from '@noctcore/eslint-test-utils';
import * as tsParser from '@typescript-eslint/parser';
import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

import { prismaWriteInTransactionRule } from '../../src/rules/prisma-write-in-transaction';

/** `@typescript-eslint/parser` without the `init` of a declarator that has none. */
const sparseParser = {
  parseForESLint(code: string, options: Parameters<typeof tsParser.parseForESLint>[1]) {
    const result = tsParser.parseForESLint(code, options);
    const strip = (node: unknown): void => {
      if (node === null || typeof node !== 'object') {
        return;
      }
      if (Reflect.get(node, 'type') === 'VariableDeclarator' && Reflect.get(node, 'init') === null) {
        Reflect.deleteProperty(node, 'init');
      }
      for (const [key, child] of Object.entries(node)) {
        if (key !== 'parent') {
          (Array.isArray(child) ? child : [child]).forEach(strip);
        }
      }
    };
    strip(result.ast.body);
    return result;
  },
};

ruleTester.run('prisma-write-in-transaction', prismaWriteInTransactionRule, {
  valid: [
    // The callback of a helper named like a transaction receives its client.
    `async function f() { await $transaction(prisma, 'name', async (prismaTx) => { await prismaTx.a.create({ data }); await prismaTx.b.create({ data }); }); }`,
    `async function f() { await this.runInTransaction(async (prismaTx) => { await prismaTx.a.create({ data }); await prismaTx.b.create({ data }); }); }`,
    // The last write of a `try` and a write of its `catch` cannot both run.
    `async function f() { try { await send(); await prisma.job.update({ where, data }); } catch (error) { await prisma.job.update({ where, data: failed }); } }`,
    `async function f() { try { return await prisma.job.create({ data }); } catch { await prisma.log.create({ data }); } }`,
    `async function f() { try { const row = await prisma.job.create({ data }); } catch { await prisma.log.create({ data }); } }`,
    `async function f() { try { await prisma.a.create({ data }); } catch { await prisma.b.create({ data }); } }`,
    // A branch in a loop body that sits in its own function is one path per call.
    {
      code: `function f(xs) { for (const x of xs) { run(async () => { if (x) { await prisma.a.update({ data }); } else { await prisma.a.create({ data }); } }); } }`,
    },
    {
      code: `async function f(xs) { await Promise.all(xs.map(async (x) => { if (x.id) { await prisma.a.update({ data }); } else { await prisma.a.create({ data }); } })); }`,
    },
    // A `break` that stays inside the arm does not make the arm reach further.
    {
      code: `async function f(c, xs) { if (c) { for (const x of xs) { if (x) break; } await prisma.a.create({ data }); return; } await prisma.b.create({ data }); }`,
    },
    // A parser may leave `init` off a declarator that has none.
    {
      code: `let t; t(() => {}); for (const cb of cbs) cb(() => {});`,
      languageOptions: { parser: sparseParser },
    },
    // A single write alone is safe; nothing to coordinate.
    {
      code: `
        class InvoiceService {
          async createInvoice() {
            await this.prisma.client.invoice.create({ data: {} });
          }
        }
      `,
    },
    // Two writes both inside one interactive `$transaction(async (tx) => {...})`.
    {
      code: `
        class InvoiceService {
          async createInvoice() {
            await this.prisma.client.$transaction(async (tx) => {
              await tx.invoice.create({ data: {} });
              await tx.invoiceLine.createMany({ data: [] });
            });
          }
        }
      `,
    },
    // Array form: the writes are arguments to `$transaction` and must not be flagged.
    {
      code: `
        async function run() {
          await prisma.$transaction([
            prisma.invoice.create({ data: {} }),
            prisma.invoiceLine.createMany({ data: [] }),
          ]);
        }
      `,
    },
    // Writes split across two separate methods: one each, neither reaches the threshold.
    {
      code: `
        class InvoiceService {
          async a() {
            await this.prisma.client.invoice.create({ data: {} });
          }
          async b() {
            await this.prisma.client.invoiceLine.createMany({ data: [] });
          }
        }
      `,
    },
    // The BaseRepository `this.client` idiom: a single write per method is safe,
    // matching the one-write-per-repository-method convention.
    {
      code: `
        class TokenRepository {
          async create() {
            await this.client.token.create({ data: {} });
          }
        }
      `,
    },
    // Two `this.client` writes wrapped in a $transaction are coordinated: not flagged.
    {
      code: `
        class TokenRepository {
          async rotate() {
            await this.client.$transaction(async (tx) => {
              await tx.token.delete({ where: {} });
              await tx.token.create({ data: {} });
            });
          }
        }
      `,
    },
    // `this.client` is not a Prisma client by default: two SDK calls through an
    // unrelated client are not Prisma writes.
    {
      code: `
        class Mailer {
          async send() {
            await this.client.messages.create({ body: 'a' });
            await this.client.messages.create({ body: 'b' });
          }
        }
      `,
    },
    // receiverPattern: under a custom pattern, `prisma` no longer names a client.
    {
      code: `
        async function run() {
          await prisma.invoice.create({ data: {} });
          await prisma.invoiceLine.create({ data: {} });
        }
      `,
      options: [{ receiverPattern: '^db$' }],
    },
    // txRootNames: replacing the default drops `tx`.
    {
      code: `
        async function run(tx) {
          await tx.invoice.create({ data: {} });
          await tx.invoiceLine.create({ data: {} });
        }
      `,
      options: [{ txRootNames: ['trx'] }],
    },
    // thresholdWrites: two writes stay under a threshold of three.
    {
      code: `
        async function run() {
          await prisma.invoice.create({ data: {} });
          await prisma.invoiceLine.create({ data: {} });
        }
      `,
      options: [{ thresholdWrites: 3 }],
    },
    // A wrapper named `transaction` on a Prisma-like object, interactive and array forms.
    {
      code: `
        async function run() {
          await prisma.transaction(async (client) => {
            await client.order.create({ data });
            await prisma.stock.update({ where, data });
          });
          await prisma.transaction([prisma.a.deleteMany(), prisma.b.deleteMany()]);
        }
      `,
    },
    // `transaction` destructured from a Prisma-like object, also as a parameter default.
    {
      code: `
        async function run() {
          const { transaction } = prisma;
          return transaction(async (tx) => {
            await tx.order.create({ data });
            await tx.stock.update({ where, data });
          });
        }
        async function other({ transaction } = prisma) {
          await transaction([prisma.a.deleteMany(), prisma.b.deleteMany()]);
        }
      `,
    },
    // A constant assigned from `prisma.transaction`, with and without a cast.
    {
      code: `
        async function run() {
          const transaction = prisma.transaction;
          const typed = this.prisma.transaction as <T>(input: (tx: any) => Promise<T>) => Promise<T>;
          await transaction(async (tx) => {
            await tx.a.create({ data });
            await tx.b.create({ data });
          });
          await typed(async (tx) => {
            await tx.a.create({ data });
            await tx.b.create({ data });
          });
        }
      `,
    },
    // A project wrapper named in `transactionFunctions`.
    {
      code: `
        async function run() {
          await db.withTransaction(async (tx) => {
            await tx.a.create({ data });
            await tx.b.create({ data });
          });
          await runInTransaction(prisma, async (tx) => {
            await tx.a.create({ data });
            await tx.b.create({ data });
          });
        }
      `,
      options: [{ transactionFunctions: ['withTransaction', 'runInTransaction'] }],
    },
    // Opposite branches: only one of the writes runs.
    {
      code: `
        async function save(id) {
          if (id) {
            await prisma.item.update({ where: { id }, data });
          } else if (data) {
            await prisma.item.create({ data });
          } else {
            await prisma.item.deleteMany();
          }
        }
      `,
    },
    { code: 'async function f(x) { await (x ? prisma.a.create({ data }) : prisma.a.update({ data })); }' },
    {
      code: `
        async function f(kind) {
          switch (kind) {
            case 'a':
              await prisma.a.create({ data });
              break;
            case 'b': {
              await prisma.b.create({ data });
              break;
            }
            case 'c':
              return prisma.c.create({ data });
            default:
              await prisma.d.create({ data });
          }
        }
      `,
    },
    // A branch that returns or throws does not carry its write on.
    {
      code: `
        async function save(existing) {
          if (existing) {
            return prisma.item.update({ where, data });
          }
          return prisma.item.create({ data });
        }
      `,
    },
    {
      code: `
        async function save(bad) {
          if (bad) {
            await prisma.failure.create({ data });
            throw new Error('bad');
          }
          await prisma.item.create({ data });
        }
      `,
    },
    {
      code: `
        async function save(existing) {
          try {
            if (existing) return await prisma.item.update({ where, data });
            return await prisma.item.create({ data });
          } catch (error) {
            log(error);
          }
        }
      `,
    },
    // A parameter typed `Prisma.TransactionClient` is already in a transaction.
    {
      code: `
        async function move(tx: Prisma.TransactionClient, id: string) {
          await tx.node.update({ where: { id }, data });
          await tx.node.updateMany({ where, data });
        }
      `,
    },
    {
      code: `
        class Service {
          private async move(tx?: Prisma.TransactionClient) {
            await tx.node.update({ where, data });
            await tx.node.updateMany({ where, data });
          }
        }
      `,
    },
    // A local helper that every call in the file passes a transaction client to.
    {
      code: `
        async function clear(tx: any, id: string) {
          await tx.a.deleteMany({ where: { id } });
          await tx.b.deleteMany({ where: { id } });
          await clear(tx, child);
        }
        export async function reset(id) {
          const { transaction } = prisma;
          await transaction(async (tx) => {
            await clear(tx, id);
          });
        }
        export async function remove(id) {
          await prisma.$transaction(async (client) => clear(client as any, id));
        }
      `,
    },
    {
      code: `
        const clear = async (id, tx) => {
          await tx.a.deleteMany();
          await tx.b.deleteMany();
        };
        async function reset(id, tx: Prisma.TransactionClient) {
          await clear(id, tx);
        }
      `,
    },
    // Test code is exempt by default.
    ...[
      'apps/api/src/user.spec.ts',
      'apps/api/src/user.e2e-spec.ts',
      'apps/api/test/fixtures/member.fixture.ts',
      'src/__tests__/seed.ts',
    ].map((filename) => ({
      code: 'async function seed() { await prisma.a.create({ data }); await prisma.b.create({ data }); }',
      filename,
    })),
  ],
  invalid: [
    // The name `tx` alone says nothing about which client the caller passes.
    ...[
      `async function issue(tx) { await tx.a.create({ data }); await tx.b.create({ data }); }`,
      `async function f(tx: PrismaClient | Prisma.TransactionClient) { await tx.a.create({ data }); await tx.b.create({ data }); }`,
      `async function f(tx: PrismaService) { await tx.a.create({ data }); await tx.b.create({ data }); }`,
      `class S { constructor(private readonly prisma: PrismaService) {} async c() { await this.w(this.prisma); } private async w(tx) { await tx.a.create({ data }); await tx.b.create({ data }); } }`,
      `class S { async c() { await this.#w(this.prisma); } async #w(tx) { await tx.a.create({ data }); await tx.b.create({ data }); } }`,
      `class S { c() { return this.w(this.prisma); } w = async (tx) => { await tx.a.create({ data }); await tx.b.create({ data }); }; }`,
      `async function f(tx) { await tx.a.create({ data }); await tx.b.create({ data }); } export const run = () => f(outer ?? prisma);`,
      `async function f({ tx }) { await tx.a.create({ data }); await tx.b.create({ data }); } export const run = () => f({ tx: prisma });`,
      `async function f(tx) { await tx.a.create({ data }); await tx.b.create({ data }); } export const run = () => f(new PrismaClient());`,
      `export const run = () => (async (tx) => { await tx.a.create({ data }); await tx.b.create({ data }); })(prisma);`,
      // The helper's client says nothing about writes on the root client.
      `async function f() { await $transaction(prisma, 'name', async (tx) => { await tx.a.create({ data }); await prisma.b.create({ data }); }); }`,
      // Only the first parameter of the callback is the client.
      `async function f() { await runInTransaction(async (ctx, prismaTx) => { await prismaTx.a.create({ data }); await prismaTx.b.create({ data }); }); }`,
      // A destructuring pattern runs after the write, and its default may throw.
      `async function f() { try { const { id = fail() } = await prisma.a.create({ data }); } catch { await prisma.b.create({ data }); } }`,
      `async function f() { try { const { owner: { id } } = await prisma.a.create({ data }); } catch { await prisma.b.create({ data }); } }`,
      // Disposal runs after the last statement of the block, and may throw.
      `async function f() { try { using lock = acquire(); await prisma.a.create({ data }); } catch { await prisma.b.create({ data }); } }`,
      `async function f() { try { await using lock = acquire(); return await prisma.a.create({ data }); } catch { await prisma.b.create({ data }); } }`,
      // Anything after the write in the `try` may fail, and then the `catch` adds to it.
      `async function f() { try { await prisma.a.create({ data }); await send(); } catch { await prisma.b.create({ data }); } }`,
      `async function f() { try { await prisma.a.create({ data }); log(); } catch { await prisma.b.create({ data }); } }`,
      `async function f() { try { await prisma.a.create({ data }).then(send); } catch { await prisma.b.create({ data }); } }`,
      `async function f() { try { if (x) { await prisma.a.create({ data }); } await send(); } catch { await prisma.b.create({ data }); } }`,
      // The `finally` and the code after the `try` follow the write.
      `async function f() { try { await prisma.a.create({ data }); } finally { await prisma.b.create({ data }); } }`,
      `async function f() { try { await prisma.a.create({ data }); } catch {} await prisma.b.create({ data }); }`,
      `async function f() { try { await send(); } catch { await prisma.a.create({ data }); } await prisma.b.create({ data }); }`,
      // Inside a loop both can run, on different iterations.
      `async function f() { for (const x of xs) { try { await prisma.a.create({ data }); } catch { await prisma.b.create({ data }); } } }`,
    ].map((code) => ({ code, errors: [{ messageId: 'multiWriteNotTransactional' as const }] })),
    // Two awaited writes directly in a method with no `$transaction`.
    {
      code: `
        class InvoiceService {
          async createInvoice() {
            await this.prisma.client.invoice.create({ data: {} });
            await this.prisma.client.invoiceLine.createMany({ data: [] });
          }
        }
      `,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    // Two repository-base-class `this.client` writes in one method (no
    // $transaction) are flagged once `client` is a configured client property.
    {
      options: [{ clientProperties: ['client'] }],
      code: `
        class TokenRepository {
          async replace() {
            await this.client.token.delete({ where: {} });
            await this.client.token.create({ data: {} });
          }
        }
      `,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    // The *AndReturn writes count as writes: a pair of them outside a
    // $transaction is the same split-brain risk as any other pair.
    {
      code: `
        class InvoiceService {
          async createInvoice() {
            await this.prisma.client.invoice.createManyAndReturn({ data: [] });
            await this.prisma.client.invoiceLine.updateManyAndReturn({ where: {}, data: {} });
          }
        }
      `,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    // receiverPattern: a project whose client is `db`.
    {
      code: `
        async function run() {
          await db.invoice.create({ data: {} });
          await db.invoiceLine.create({ data: {} });
        }
      `,
      options: [{ receiverPattern: '^db$' }],
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    // txRootNames: the default `tx` is a Prisma client even when passed in as a
    // parameter rather than opened here.
    {
      code: `
        async function run(tx) {
          await tx.invoice.create({ data: {} });
          await tx.invoiceLine.create({ data: {} });
        }
      `,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    // txRootNames: a project that names its transaction client `trx`.
    {
      code: `
        async function run(trx) {
          await trx.invoice.create({ data: {} });
          await trx.invoiceLine.create({ data: {} });
        }
      `,
      options: [{ txRootNames: ['trx'] }],
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    // thresholdWrites: the third write is the one reported.
    {
      code: `
        async function run() {
          await prisma.invoice.create({ data: {} });
          await prisma.invoiceLine.create({ data: {} });
          await prisma.invoiceNote.create({ data: {} });
        }
      `,
      options: [{ thresholdWrites: 3 }],
      errors: [{ messageId: 'multiWriteNotTransactional', line: 5 }],
    },
    // A write in a branch adds to one before or after it on the same path.
    {
      code: `async function f(x) { await prisma.a.create({ data }); if (x) { await prisma.b.create({ data }); } }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `async function f(x) { if (x) { await prisma.a.create({ data }); } await prisma.b.create({ data }); }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `async function f(x) { if (x) { await prisma.a.create({ data }); } else { return; } await prisma.b.create({ data }); }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `async function f(x) { if (x) { await prisma.a.create({ data }); await prisma.b.create({ data }); return; } await prisma.c.create({ data }); }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `async function f(x) { if (await prisma.a.delete({ where })) { await prisma.b.create({ data }); } }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `async function f(x) { x ? await prisma.a.create({ data }) : null; await prisma.b.create({ data }); }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    // A `switch` case that falls through runs both writes.
    {
      code: `async function f(x) { switch (x) { case 1: await prisma.a.create({ data }); case 2: await prisma.b.create({ data }); } }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `async function f(x) { switch (x) { case 1: await prisma.a.create({ data }); break; } await prisma.b.create({ data }); }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    // Loops, `try` and `catch` stay sequential.
    {
      code: `async function f(a, b) { for (const x of a) await prisma.a.create({ data: x }); for (const y of b) await prisma.b.create({ data: y }); }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `async function f(x) { try { if (x) { await prisma.a.create({ data }); return; } } finally { await prisma.b.create({ data }); } }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `async function f() { try { await prisma.a.create({ data }); } catch (e) { throw e; } await prisma.b.create({ data }); }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    // A typed `tx` does not cover writes on the root client beside it.
    {
      code: `async function f(tx: Prisma.TransactionClient) { await prisma.a.create({ data }); await prisma.b.create({ data }); }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    // A default makes the root client a possible value.
    {
      code: `async function f(tx: Prisma.TransactionClient = prisma) { await tx.a.create({ data }); await tx.b.create({ data }); }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    // A helper is only covered when every call in the file passes a transaction client.
    {
      code: `async function clear(tx) { await tx.a.deleteMany(); await tx.b.deleteMany(); } export const run = () => prisma.$transaction((tx) => clear(tx)); export const bare = () => clear(prisma);`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `async function clear(tx) { await tx.a.deleteMany(); await tx.b.deleteMany(); } export const run = () => prisma.$transaction((tx) => clear(tx)); register(clear);`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `async function clear(tx) { await tx.a.deleteMany(); await tx.b.deleteMany(); } export const run = () => prisma.$transaction((tx) => clear(tx)); export { clear };`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `async function clear(tx) { await tx.a.deleteMany(); await tx.b.deleteMany(); } export const run = (tx) => clear(tx);`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `export async function clear(tx) { await tx.a.deleteMany(); await tx.b.deleteMany(); } export const run = () => prisma.$transaction((tx) => clear(tx));`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `async function clear(tx) { await tx.a.deleteMany(); await tx.b.deleteMany(); await clear(tx); }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    // A function expression can call itself by its own name, with another client.
    {
      code: `const clear = async function inner(tx) { await tx.a.deleteMany(); await tx.b.deleteMany(); if (tx.more) await inner(prisma); }; export const run = () => prisma.$transaction((tx) => clear(tx));`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    // `transaction` on something that is not a Prisma client opens nothing here.
    {
      code: `async function f() { await queue.transaction(async () => { await prisma.a.create({ data }); await prisma.b.create({ data }); }); }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `async function f() { const { transaction } = store; await transaction(async () => { await prisma.a.create({ data }); await prisma.b.create({ data }); }); }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    // A write on the root client beside one on a transaction client can stay committed alone.
    {
      code: `async function f(tx: Prisma.TransactionClient) { await tx.a.create({ data }); await prisma.b.create({ data }); }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `async function f(tx: Prisma.TransactionClient) { await prisma.a.create({ data }); await tx.b.create({ data }); }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `async function clear(tx) { await tx.a.deleteMany(); await prisma.b.deleteMany(); } export const run = () => prisma.$transaction((tx) => clear(tx));`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    // A parameter the function writes to can hold the root client.
    {
      code: `async function f(tx?: Prisma.TransactionClient) { tx = tx ?? prisma; await tx.a.create({ data }); await tx.b.create({ data }); }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `async function f(tx?: Prisma.TransactionClient) { tx ??= prisma; await tx.a.create({ data }); await tx.b.create({ data }); }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `async function f(tx?: Prisma.TransactionClient) { if (!tx) tx = prisma; await tx.a.create({ data }); await tx.b.create({ data }); }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `async function h(tx) { tx = prisma; await tx.a.create({ data }); await tx.b.create({ data }); } export const run = () => prisma.$transaction((tx) => h(tx));`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `async function h(tx) { await tx.a.create({ data }); await tx.b.create({ data }); } export async function run(tx: Prisma.TransactionClient) { tx = prisma; await h(tx); }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    // A `break` can reach the code after the branch although a `return` or `throw` follows it.
    {
      code: `async function f(k, c) { switch (k) { case 'a': await prisma.a.create({ data }); if (c) break; return; } await prisma.b.create({ data }); }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `async function f(k, c) { switch (k) { case 'a': if (c) { await prisma.a.create({ data }); break; } return null; } await prisma.b.create({ data }); }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `async function f(k) { switch (k) { case 1: try { await prisma.a.create({ data }); break; } catch (e) { log(e); } return; } await prisma.b.create({ data }); }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `async function f(c) { out: { if (c) { await prisma.a.create({ data }); if (c.x) break out; return; } } await prisma.b.create({ data }); }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    // In a loop, an arm that returns is added up too.
    {
      code: `async function f(xs) { for (const x of xs) { if (x.a) { return prisma.a.update({ data }); } } return prisma.a.create({ data }); }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    // In a loop, both arms run in one call, on different iterations.
    {
      code: `async function f(xs) { for (const x of xs) { if (x.a) { await prisma.a.create({ data }); if (x.more) continue; return; } } await prisma.b.create({ data }); }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `async function f(xs) { for (const x of xs) { if (x.a) { await prisma.a.create({ data }); if (x.done) break; throw new Error('x'); } } await prisma.b.create({ data }); }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `async function f(xs) { for (const x of xs) { if (x.id) { await prisma.a.update({ data }); } else { await prisma.a.create({ data }); } } }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `async function f(xs) { for (let i = 0; i < xs.length; i += 1) { switch (xs[i].t) { case 1: await prisma.a.delete({ where }); break; default: await prisma.a.create({ data }); } } }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `async function f(xs) { for (const k in xs) { await (xs[k] ? prisma.a.update({ data }) : prisma.a.create({ data })); } }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `async function f(q) { while (q.length) { if (q.pop()) await prisma.a.update({ data }); else await prisma.a.create({ data }); } }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    {
      code: `async function f(q) { do { if (q.pop()) await prisma.a.update({ data }); else await prisma.a.create({ data }); } while (q.length); }`,
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
    // Test code is policed again once `allowIn` says so.
    {
      code: `async function f() { await prisma.a.create({ data }); await prisma.b.create({ data }); }`,
      filename: 'src/user.spec.ts',
      options: [{ allowIn: [] }],
      errors: [{ messageId: 'multiWriteNotTransactional' }],
    },
  ],
});

describe('prisma-write-in-transaction default allowIn', () => {
  const code = 'async function f() { await prisma.a.create({}); await prisma.b.create({}); }';
  const reports = (cwd: string, filename: string): number =>
    new Linter({ configType: 'flat', cwd }).verify(
      code,
      {
        plugins: { p: { rules: { write: prismaWriteInTransactionRule } } },
        rules: { 'p/write': 'error' },
      } as unknown as Linter.Config,
      { filename },
    ).length;

  it('looks only below the working directory', () => {
    expect(reports('/work/testing/app', '/work/testing/app/src/user.js')).toBe(1);
    expect(reports('/work/testing/app', '/work/testing/app/tests/user.js')).toBe(0);
    expect(reports('/work/app', '/work/app/user.spec.js')).toBe(0);
  });
});
