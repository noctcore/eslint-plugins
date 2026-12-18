import { ruleTester } from '@noctcore/eslint-test-utils';

import { casWhereMustPinObservedStateRule } from '../../src/rules/cas-where-must-pin-observed-state';

const STATE = { fields: ['state'] };

ruleTester.run('cas-where-must-pin-observed-state', casWhereMustPinObservedStateRule, {
  valid: [
    // The compare-and-swap pins the state the code read.
    {
      code: `
        async function cancel(id: string) {
          const order = await prisma.order.findUniqueOrThrow({ where: { id } });
          return prisma.order.updateMany({ where: { id, state: order.state }, data: { state: 'CANCELLED' } });
        }
      `,
      options: [STATE],
    },
    // A version pinned next to the from-set fences the row as read.
    {
      code: `
        function moveIfInState(id: string, fromStates: string[], version: number, data: object) {
          return prisma.order.updateMany({ where: { id, version, state: { in: fromStates } }, data });
        }
      `,
      options: [STATE],
    },
    // A set built from values read in this function is the observed state.
    {
      code: `
        async function settle(ids: string[]) {
          const rows = await prisma.order.findMany({ where: { id: { in: ids } } });
          const observed = rows.map((row) => row.state);
          return prisma.order.updateMany({ where: { id: ids[0], state: { in: observed } }, data: {} });
        }
      `,
      options: [STATE],
    },
    {
      code: `
        async function settle(id: string) {
          const row = await tx.order.findUniqueOrThrow({ where: { id } });
          return tx.order.updateMany({ where: { id, state: { in: [row.state] } }, data: {} });
        }
      `,
      options: [STATE],
    },
    // An empty set matches no row.
    {
      code: `
        function never(id: string) {
          return prisma.order.updateMany({ where: { id, state: { in: [] } }, data: {} });
        }
      `,
      options: [STATE],
    },
    // Without configured fields the rule is inert.
    `
      function moveIfInState(id: string, fromStates: string[], data: object) {
        return prisma.order.updateMany({ where: { id, state: { in: fromStates } }, data });
      }
    `,
    // A field that is not fenced.
    {
      code: `
        function archive(ids: string[]) {
          return prisma.order.updateMany({ where: { id: { in: ids } }, data: { archived: true } });
        }
      `,
      options: [STATE],
    },
    // A model-qualified field applies to that model only.
    {
      code: `
        function close(fromStates: string[]) {
          return prisma.ticket.updateMany({ where: { state: { in: fromStates } }, data: { state: 'CLOSED' } });
        }
      `,
      options: [{ fields: ['order.state'] }],
    },
    // A unique `update` is not a compare-and-swap over a set.
    {
      code: `
        function move(id: string, fromStates: string[]) {
          return prisma.order.update({ where: { id, state: { in: fromStates } }, data: {} });
        }
      `,
      options: [STATE],
    },
    // A custom version field.
    {
      code: `
        function move(id: string, fromStates: string[], revision: number) {
          return prisma.order.updateMany({ where: { id, revision, state: { in: fromStates } }, data: {} });
        }
      `,
      options: [{ fields: ['state'], versionFields: ['revision'] }],
    },
    // A sweep: no single row is pinned, so every row in the set is meant, and a
    // row that moved to another state in the set is still meant.
    {
      code: `
        function expireAll(fromStates: string[]) {
          return prisma.order.updateMany({ where: { state: { in: fromStates } }, data: { state: 'EXPIRED' } });
        }
      `,
      options: [STATE],
    },
    {
      code: `
        function expireSome(ids: string[]) {
          return prisma.order.updateMany({ where: { id: { in: ids }, state: { in: OPEN } }, data: {} });
        }
      `,
      options: [STATE],
    },
  ],
  invalid: [
    // The transition pins the whole from-set: a blocked update re-checks it
    // against the row another writer committed, and lands on a state it was
    // never decided against.
    {
      code: `
        function moveIfInState(orderId: string, fromStates: readonly string[], data: object, tx?: Tx) {
          return (tx ?? this.client).order.updateMany({
            where: { id: orderId, state: { in: [...fromStates] } },
            data,
          });
        }
      `,
      options: [{ ...STATE, clientProperties: ['client'] }],
      errors: [{ messageId: 'fromSetPredicate', data: { method: 'updateMany', field: 'state' } }],
    },
    // A constant set.
    {
      code: `
        async function cancel(id: string) {
          const order = await prisma.order.findUniqueOrThrow({ where: { id } });
          return prisma.order.updateMany({
            where: { id, state: { in: ['PENDING', 'PAID'] } },
            data: { state: 'CANCELLED' },
          });
        }
      `,
      options: [STATE],
      errors: [{ messageId: 'fromSetPredicate', data: { method: 'updateMany', field: 'state' } }],
    },
    // A set from a helper.
    {
      code: `
        async function ship(id: string, tx: Tx) {
          const order = await tx.order.findUniqueOrThrow({ where: { id } });
          return tx.order.updateManyAndReturn({ where: { id, state: { in: allowedFromStates('SHIP') } }, data: {} });
        }
      `,
      options: [STATE],
      errors: [{ messageId: 'fromSetPredicate', data: { method: 'updateManyAndReturn', field: 'state' } }],
    },
    // A where bound to a local first.
    {
      code: `
        function move(id: string, fromStates: string[]) {
          const where = { id, status: { in: fromStates } };
          return prisma.invoice.updateMany({ where, data: {} });
        }
      `,
      options: [{ fields: ['invoice.status'] }],
      errors: [{ messageId: 'fromSetPredicate', data: { method: 'updateMany', field: 'status' } }],
    },
    // A module constant is not a value this function read.
    {
      code: `
        const OPEN_STATES = ['PAID', 'PACKED'];
        async function expire(id: string) {
          return prisma.order.updateMany({ where: { id, state: { in: OPEN_STATES } }, data: {} });
        }
      `,
      options: [STATE],
      errors: [{ messageId: 'fromSetPredicate', data: { method: 'updateMany', field: 'state' } }],
    },
    // A custom key field pins the row.
    {
      code: `
        function move(code: string, fromStates: string[]) {
          return prisma.order.updateMany({ where: { code, state: { in: fromStates } }, data: {} });
        }
      `,
      options: [{ ...STATE, keyFields: ['id', 'code'] }],
      errors: [{ messageId: 'fromSetPredicate', data: { method: 'updateMany', field: 'state' } }],
    },
  ],
});
