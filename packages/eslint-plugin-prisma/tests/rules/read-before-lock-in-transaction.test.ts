import { createRequire } from 'node:module';

import { ruleTester } from '@noctcore/eslint-test-utils';
import { describe, expect, it } from 'vitest';

import { readBeforeLockInTransactionRule } from '../../src/rules/read-before-lock-in-transaction';

const LOCKS = { lockFunctions: ['lockOrder', 'lockAccount'] };
const HELPERS = {
  ...LOCKS,
  readFunctions: ['findOrderById', 'findAccountById', 'findItemById'],
  writeFunctions: ['updateOrder', 'updateAccount', 'addLine'],
};

/** A service method whose body is one interactive transaction. */
const inTx = (body: string): string => `
  class OrderService {
    async run(orderId: string, input: Input) {
      return this.prisma.$transaction(async (tx) => {
        ${body}
      });
    }
  }
`;

ruleTester.run('read-before-lock-in-transaction', readBeforeLockInTransactionRule, {
  valid: [
    // The lock comes first, then the read the decision is made on.
    {
      code: inTx(`
        await this.lockOrder(orderId, tx);
        const order = await tx.order.findUnique({ where: { id: orderId } });
        const quantity = input.quantity ?? order.quantity;
        this.assertInStock(quantity, order.warehouseStock);
        await tx.order.update({ where: { id: orderId }, data: { quantity } });
      `),
      options: [LOCKS],
    },
    // A first read that only says WHOSE row it is: its field is the lock key, and
    // every decision runs on the re-read under the lock.
    {
      code: inTx(`
        const located = await this.repository.findOrderById(orderId, tx);
        if (!located) throw new NotFoundError();
        await this.lockAccount(located.accountId, tx);
        const existing = await this.repository.findOrderById(orderId, tx);
        if (!existing) throw new NotFoundError();
        const quantity = input.quantity ?? existing.quantity;
        this.assertInStock(quantity, existing.warehouseStock);
        await this.repository.updateOrder(orderId, { quantity }, tx);
      `),
      options: [HELPERS],
    },
    // Existence only: the row's fields are never read.
    {
      code: inTx(`
        const order = await tx.order.findUnique({ where: { id: orderId } });
        if (!order) throw new NotFoundError();
        await tx.order.update({ where: { id: orderId }, data: input });
      `),
      options: [LOCKS],
    },
    // Only the key: an id does not go stale.
    {
      code: inTx(`
        const order = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
        await tx.order.update({ where: { id: order.id }, data: input });
      `),
      options: [LOCKS],
    },
    // A computed member is not followed.
    {
      code: inTx(`
        const order = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
        if (order[input.flag]) throw new ValidationError();
        await tx.order.update({ where: { id: orderId }, data: input });
      `),
      options: [LOCKS],
    },
    // A version pinned in the write's where: the write fails on a changed row.
    {
      code: inTx(`
        const order = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
        await tx.order.updateMany({
          where: { id: orderId, version: order.version },
          data: { total: order.total + input.amount, version: { increment: 1 } },
        });
      `),
      options: [LOCKS],
    },
    // A compare-and-swap on the observed state.
    {
      code: inTx(`
        const order = await tx.order.findUniqueOrThrow({ where: { id } });
        if (order.status !== 'PENDING') throw new ConflictError();
        await tx.order.updateMany({ where: { id, status: order.status }, data: { status: 'PAID' } });
      `),
      options: [LOCKS],
    },
    // A version handed to a configured write helper.
    {
      code: inTx(`
        const existing = await this.repository.findAccountById(accountId, tx);
        if (!existing.email && input.phone === null) throw new ValidationError();
        await this.repository.updateAccount(accountId, input, existing.version, tx);
      `),
      options: [HELPERS],
    },
    // A raw-SQL row lock taken before the read needs no configuration.
    {
      code: inTx(`
        await tx.$queryRaw\`SELECT id FROM "Order" WHERE id = \${id} FOR UPDATE\`;
        const order = await tx.order.findUniqueOrThrow({ where: { id } });
        await tx.order.update({ where: { id }, data: { total: order.total + amount } });
      `),
    },
    // So does an advisory transaction lock.
    {
      code: inTx(`
        await tx.$executeRaw\`SELECT pg_advisory_xact_lock(hashtext(\${key}))\`;
        const order = await tx.order.findUniqueOrThrow({ where: { id } });
        await tx.order.update({ where: { id }, data: { total: order.total + amount } });
      `),
    },
    // And a raw lock held in a local first.
    {
      code: inTx(`
        const lockSql = Prisma.sql\`SELECT id FROM "Order" WHERE id = \${id} FOR UPDATE\`;
        await tx.$queryRaw(lockSql);
        const order = await tx.order.findUniqueOrThrow({ where: { id } });
        await tx.order.update({ where: { id }, data: { total: order.total + amount } });
      `),
    },
    // A helper that is both a read and a lock is a locked read.
    {
      code: inTx(`
        const order = await this.repository.findForUpdate(tx, orderId);
        if (order.status !== 'PENDING') throw new ConflictError();
        await tx.order.update({ where: { id: orderId }, data: { status: 'PAID' } });
      `),
      options: [{ lockFunctions: ['findForUpdate'], readFunctions: ['findForUpdate'] }],
    },
    // Fields read but only returned or logged: no write and no guard.
    {
      code: inTx(`
        const order = await tx.order.findUniqueOrThrow({ where: { id } });
        this.logger.info(order.status);
        return { status: order.status };
      `),
      options: [LOCKS],
    },
    // A read whose fields reach only a write that came BEFORE it.
    {
      code: inTx(`
        await tx.order.create({ data: input });
        const latest = await tx.order.findFirst({ where: { customerId } });
        return latest.amount;
      `),
      options: [LOCKS],
    },
    // Outside a transaction, this rule has nothing to say.
    {
      code: `
        async function run(id: string) {
          const order = await prisma.order.findUniqueOrThrow({ where: { id } });
          await prisma.order.update({ where: { id }, data: { total: order.total + 1 } });
        }
      `,
      options: [LOCKS],
    },
    // A read inside a nested callback is not followed.
    {
      code: inTx(`
        await Promise.all(ids.map(async (id) => {
          const order = await tx.order.findUniqueOrThrow({ where: { id } });
          await tx.order.update({ where: { id }, data: { total: order.total + 1 } });
        }));
      `),
      options: [LOCKS],
    },
    // A helper read that is not configured is not a read.
    {
      code: inTx(`
        const existing = await this.repository.findOrderById(orderId, tx);
        this.assertInStock(existing.quantity, input.quantity);
      `),
      options: [LOCKS],
    },
    // The array form holds no callback.
    'await prisma.$transaction([prisma.order.findMany(), prisma.order.count()]);',
    // A wrapper that is not configured as a transaction.
    {
      code: `
        await this.withTransaction(async (tx) => {
          const existing = await tx.account.findUniqueOrThrow({ where: { id } });
          if (!existing.email && input.phone === null) throw new ValidationError();
          await tx.account.update({ where: { id }, data: input });
        });
      `,
      options: [LOCKS],
    },
    // A custom guard pattern replaces `^assert`.
    {
      code: inTx(`
        const order = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
        this.assertInStock(order.quantity, input.quantity);
      `),
      options: [{ ...LOCKS, guardPattern: '^ensure' }],
    },
  ],
  invalid: [
    // The pre-lock read's quantities are merged and checked: the check ran on a
    // row a concurrent writer may already have changed.
    {
      code: inTx(`
        const existing = await this.repository.findOrderById(orderId, tx);
        if (!existing) throw new NotFoundError();
        await this.lockAccount(existing.accountId, tx);
        const quantity = input.quantity ?? existing.quantity;
        const reserved = input.reserved === undefined ? existing.reserved : input.reserved;
        this.assertInStock(quantity, reserved);
        await this.repository.updateOrder(orderId, { quantity, reserved }, tx);
      `),
      options: [HELPERS],
      errors: [
        {
          messageId: 'readBeforeLock',
          data: { name: 'existing', sink: '`this.assertInStock(...)`', line: '11' },
        },
      ],
    },
    // An invariant over two columns checked on an unlocked read: two edits each
    // see the other column still set, and both commit.
    {
      code: inTx(`
        const existing = await tx.account.findUniqueOrThrow({ where: { id: accountId } });
        const keepsEmail = input.email === undefined ? existing.email !== null : input.email !== null;
        const phone = input.phone === undefined ? existing.phone : input.phone;
        if (!keepsEmail && phone === null) {
          throw new ValidationError('An account needs an email or a phone number.');
        }
        await tx.account.update({ where: { id: accountId }, data: input });
      `),
      options: [LOCKS],
      errors: [
        {
          messageId: 'readBeforeLock',
          data: { name: 'existing', sink: 'a throwing `if`', line: '9' },
        },
      ],
    },
    // A path that takes no lock at all, while a sibling path does.
    {
      code: inTx(`
        const existing = await this.repository.findItemById(itemId, tx);
        if (!existing) throw new NotFoundError();
        if (existing.closedAt !== null) throw new ValidationError();
        await this.repository.addLine({ orderId: existing.orderId, sku: existing.sku }, tx);
      `),
      options: [HELPERS],
      errors: [{ messageId: 'readBeforeLock', data: { name: 'existing', sink: 'a throwing `if`', line: '8' } }],
    },
    // A soft-delete check reads a field, so it is a decision.
    {
      code: inTx(`
        const order = await tx.order.findUnique({ where: { id } });
        if (!order || order.deletedAt) throw new NotFoundError();
        await tx.order.update({ where: { id }, data: { status: 'PAID' } });
      `),
      options: [LOCKS],
      errors: [{ messageId: 'readBeforeLock', data: { name: 'order', sink: 'a throwing `if`', line: '7' } }],
    },
    // A throw in the else branch is a guard too.
    {
      code: inTx(`
        const order = await tx.order.findUnique({ where: { id } });
        if (order.status === 'PENDING') { this.logger.info('ok'); } else { throw new ConflictError(); }
      `),
      options: [LOCKS],
      errors: [{ messageId: 'readBeforeLock', data: { name: 'order', sink: 'a throwing `if`', line: '7' } }],
    },
    // The classic lost update: read, add, write back.
    {
      code: inTx(`
        const account = await tx.account.findUniqueOrThrow({ where: { id } });
        await tx.account.update({ where: { id }, data: { balance: account.balance - amount } });
      `),
      options: [LOCKS],
      errors: [{ messageId: 'readBeforeLock', data: { name: 'account', sink: '`tx.account.update(...)`', line: '7' } }],
    },
    // Destructured fields count as fields.
    {
      code: inTx(`
        const { balance } = await tx.account.findUniqueOrThrow({ where: { id } });
        await tx.account.update({ where: { id }, data: { balance: balance - amount } });
      `),
      options: [LOCKS],
      errors: [{ messageId: 'readBeforeLock', data: { name: 'balance', sink: '`tx.account.update(...)`', line: '7' } }],
    },
    // With no lock functions configured, only a raw-SQL lock counts.
    {
      code: inTx(`
        const account = await tx.account.findUniqueOrThrow({ where: { id } });
        await this.lockAccount(account.id, tx);
        await tx.account.update({ where: { id }, data: { balance: account.balance - amount } });
      `),
      errors: [{ messageId: 'readBeforeLock', data: { name: 'account', sink: '`tx.account.update(...)`', line: '8' } }],
    },
    // A raw statement held in a local that does not lock is not a lock.
    {
      code: inTx(`
        const touch = Prisma.sql\`UPDATE "Account" SET "seenAt" = now() WHERE id = \${id}\`;
        await tx.$executeRaw(touch);
        const account = await tx.account.findUniqueOrThrow({ where: { id } });
        await tx.account.update({ where: { id }, data: { balance: account.balance - amount } });
      `),
      errors: [{ messageId: 'readBeforeLock', data: { name: 'account', sink: '`tx.account.update(...)`', line: '9' } }],
    },
    // A `let` may be reassigned, so its first value is not trusted as a lock.
    {
      code: inTx(`
        let lockSql = Prisma.sql\`SELECT id FROM "Account" WHERE id = \${id} FOR UPDATE\`;
        lockSql = Prisma.sql\`SELECT id FROM "Account" WHERE id = \${id}\`;
        await tx.$queryRaw(lockSql);
        const account = await tx.account.findUniqueOrThrow({ where: { id } });
        await tx.account.update({ where: { id }, data: { balance: account.balance - amount } });
      `),
      errors: [{ messageId: 'readBeforeLock', data: { name: 'account', sink: '`tx.account.update(...)`', line: '10' } }],
    },
    // A configured transaction wrapper.
    {
      code: `
        await this.withTransaction(async (tx) => {
          const existing = await tx.account.findUniqueOrThrow({ where: { id } });
          if (!existing.email && input.phone === null) throw new ValidationError();
          await tx.account.update({ where: { id }, data: input });
        });
      `,
      options: [{ ...LOCKS, transactionFunctions: ['withTransaction'] }],
      errors: [{ messageId: 'readBeforeLock', data: { name: 'existing', sink: 'a throwing `if`', line: '4' } }],
    },
    // A transaction client under another name is still the client.
    {
      code: `
        await prisma.$transaction(async (db) => {
          const account = await db.account.findFirst({ where: { id } });
          await db.account.update({ where: { id }, data: { balance: account.balance - amount } });
        });
      `,
      options: [LOCKS],
      errors: [{ messageId: 'readBeforeLock', data: { name: 'account', sink: '`db.account.update(...)`', line: '4' } }],
    },
    // A version field in the where of a write on ANOTHER model does not protect this read.
    {
      code: inTx(`
        const account = await tx.account.findUniqueOrThrow({ where: { id } });
        await tx.ledger.updateMany({ where: { id: ledgerId, version }, data: { total: 1 } });
        await tx.account.update({ where: { id }, data: { balance: account.balance - amount } });
      `),
      options: [LOCKS],
      errors: [{ messageId: 'readBeforeLock', data: { name: 'account', sink: '`tx.account.update(...)`', line: '8' } }],
    },
    // Custom key fields: `ownerId` is a key here too, `balance` is not.
    {
      code: inTx(`
        const account = await tx.account.findUniqueOrThrow({ where: { id } });
        await tx.transfer.create({ data: { ownerId: account.ownerId, amount: account.balance } });
      `),
      options: [{ ...LOCKS, keyFields: ['id', 'ownerId'] }],
      errors: [{ messageId: 'readBeforeLock', data: { name: 'account', sink: '`tx.transfer.create(...)`', line: '7' } }],
    },
    // A chain of locals each declared from the last carries the field to the write.
    {
      code: inTx(`
        const account = await tx.account.findUniqueOrThrow({ where: { id } });
        const a = account.balance;
        const b = a - fee;
        const c = b - amount;
        await tx.account.update({ where: { id }, data: { balance: c } });
      `),
      options: [LOCKS],
      errors: [{ messageId: 'readBeforeLock', data: { name: 'account', sink: '`tx.account.update(...)`', line: '10' } }],
    },
  ],
});

describe('read-before-lock-in-transaction options', () => {
  it('rejects an invalid guardPattern with an error that names it', () => {
    const fromHere = createRequire(import.meta.url);
    const fromRuleTester = createRequire(fromHere.resolve('@typescript-eslint/rule-tester'));
    const { Linter } = fromRuleTester('eslint') as typeof import('eslint');
    const linter = new Linter({ configType: 'flat' });
    const lint = (): unknown =>
      linter.verify('const x = 1;', [
        {
          plugins: { prisma: { rules: { rule: readBeforeLockInTransactionRule } } },
          rules: { 'prisma/rule': ['error', { guardPattern: '(' }] },
        },
      ] as never);
    expect(lint).toThrow(/`guardPattern` "\(" is not a valid regular expression/u);
  });
});
