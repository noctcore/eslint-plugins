import { ruleTester } from '@noctcore/eslint-test-utils';

import { noQueryInIterationRule } from '../../src/rules/no-query-in-iteration';

// A repository base class that exposes the client as `this.client`.
const CLIENT = { clientProperties: ['client'] };

ruleTester.run('no-query-in-iteration', noQueryInIterationRule, {
  valid: [
    // Keyset sweep: a bounded batch per turn of a `for (;;)` loop.
    `
      async function sweep(where, cursor) {
        for (;;) {
          const batch = await this.prisma.unscoped.auditLog.findMany({ where, take: 500, cursor });
          if (batch.length === 0) break;
          cursor = { id: batch[batch.length - 1].id };
        }
      }
    `,
    // Keyset sweep with `while`.
    `
      async function drain() {
        let batch = 0;
        while (batch < 10) {
          batch += 1;
          const rows = await prisma.notification.findMany({ take: 100 });
          if (rows.length < 100) break;
        }
      }
    `,
    // A counted `for (let i ...)` loop is a batch loop, not a per-item loop.
    `
      async function passes(userId) {
        for (let pass = 0; pass < 3; pass++) {
          await prisma.auditLog.count({ where: { userId } });
        }
      }
    `,
    // The innermost loop decides: a keyset sweep inside a loop over a few passes.
    `
      async function retention(passes) {
        for (const pass of passes) {
          while (true) {
            const rows = await prisma.auditLog.findMany({ where: { createdAt: { lt: pass.cutoff } }, take: 500 });
            if (rows.length === 0) break;
          }
        }
      }
    `,
    // Writes inside an iteration are not reads.
    'await Promise.all(ids.map((id) => prisma.invoice.update({ where: { id }, data })));',
    'for (const row of rows) { await tx.invoice.create({ data: row }); }',
    // The read is evaluated once, before the loop.
    'for (const user of await prisma.user.findMany({ take: 10 })) { send(user); }',
    '(await prisma.user.findMany({ take: 10 })).map((user) => user.id);',
    // One batched read replaces the loop.
    'const employees = await prisma.employee.findMany({ where: { id: { in: ids } } });',
    // A function defined in a loop but not an iteration callback: not seen as per-item.
    `
      for (const id of ids) {
        handlers.push(function load() { return prisma.user.findUnique({ where: { id } }); });
      }
    `,
    // Not a Prisma receiver: an in-memory collection with a findMany method.
    'ids.map((id) => this.cache.entries.findMany(id));',
    // `this.client` is not a Prisma client unless configured.
    'ids.map((id) => this.client.employee.findUnique({ where: { id } }));',
    // A repository method is not visible as a Prisma call.
    'for (const id of ids) { await this.contractRepository.findById(id); }',
    // lodash-style helpers named like delegate methods, with no model accessor.
    'rows.map((row) => _.groupBy(row.items, "kind"));',
  ],
  invalid: [
    // The issue's shape: Promise.all over a map of unique lookups.
    {
      code: 'await Promise.all(ids.map((id) => this.prisma.client.employee.findUnique({ where: { id } })));',
      errors: [{ messageId: 'queryInIteration', data: { method: 'findUnique', loop: '.map()' } }],
    },
    {
      code: 'ids.forEach(async (id) => { await prisma.invoice.findFirst({ where: { id } }); });',
      errors: [{ messageId: 'queryInIteration', data: { method: 'findFirst', loop: '.forEach()' } }],
    },
    {
      code: 'const nested = await Promise.all(groups.flatMap((g) => g.ids.map((id) => tx.user.count({ where: { id } }))));',
      errors: [{ messageId: 'queryInIteration', data: { method: 'count', loop: '.map()' } }],
    },
    {
      code: 'for (const id of ids) { await prisma.user.findUniqueOrThrow({ where: { id } }); }',
      errors: [{ messageId: 'queryInIteration', data: { method: 'findUniqueOrThrow', loop: 'for...of' } }],
    },
    {
      code: 'for (const key in byId) { await prisma.user.aggregate({ where: { id: key }, _count: true }); }',
      errors: [{ messageId: 'queryInIteration', data: { method: 'aggregate', loop: 'for...in' } }],
    },
    {
      code: 'for await (const row of stream) { await prisma.user.groupBy({ by: ["role"], where: { teamId: row.id } }); }',
      errors: [{ messageId: 'queryInIteration', data: { method: 'groupBy', loop: 'for...of' } }],
    },
    {
      code: 'Array.from(ids, (id) => prisma.user.findFirstOrThrow({ where: { id } }));',
      errors: [{ messageId: 'queryInIteration', data: { method: 'findFirstOrThrow', loop: 'Array.from()' } }],
    },
    // The innermost loop decides the other way too: a map inside a keyset sweep.
    {
      code: `
        for (;;) {
          const batch = await prisma.order.findMany({ take: 100 });
          await Promise.all(batch.map((o) => prisma.customer.findUnique({ where: { id: o.customerId } })));
          if (batch.length === 0) break;
        }
      `,
      errors: [{ messageId: 'queryInIteration', data: { method: 'findUnique', loop: '.map()' } }],
    },
    // An index loop over an array (`i < xs.length`) is a per-item loop.
    {
      code: 'for (let i = 0; i < ids.length; i++) { await prisma.user.findUnique({ where: { id: ids[i] } }); }',
      errors: [{ messageId: 'queryInIteration', data: { method: 'findUnique', loop: 'for over .length' } }],
    },
    // Nested block inside a for...of body.
    {
      code: 'for (const id of ids) { if (id) { const user = await prisma.user.findMany({ where: { id } }); } }',
      errors: [{ messageId: 'queryInIteration' }],
    },
    // Configured client property; `(tx ?? this.client)` is a client either way.
    {
      code: 'ids.map((id) => (tx ?? this.client).employee.findUnique({ where: { id } }));',
      options: [CLIENT],
      errors: [{ messageId: 'queryInIteration' }],
    },
    {
      code: 'rows.filter(async (row) => (await this.client.invoice.count({ where: { customerId: row.id } })) > 0);',
      options: [CLIENT],
      errors: [{ messageId: 'queryInIteration', data: { method: 'count', loop: '.filter()' } }],
    },
  ],
});
