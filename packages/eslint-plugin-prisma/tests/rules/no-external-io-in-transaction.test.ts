import { ruleTester } from '@noctcore/eslint-test-utils';

import { noExternalIoInTransactionRule } from '../../src/rules/no-external-io-in-transaction';

const IO = {
  receivers: ['fetch', 'storageService', 'mailService', '*Queue.add', 'httpService', 'paymentGateway.charge'],
};

ruleTester.run('no-external-io-in-transaction', noExternalIoInTransactionRule, {
  valid: [
    // The default list is `fetch` alone; a fetch after the commit is fine.
    `
      const invoice = await prisma.$transaction(async (tx) => tx.invoice.create({ data }));
      await fetch(webhookUrl, { method: 'POST', body: JSON.stringify(invoice) });
    `,
    // Configured receivers outside a transaction.
    { code: 'await this.mailService.send(message);', options: [IO] },
    // Only the configured method of `*Queue.add`.
    {
      code: 'await prisma.$transaction(async (tx) => { await this.emailQueue.getJobCounts(); });',
      options: [IO],
    },
    // A receiver name that only resembles a configured one.
    {
      code: 'await prisma.$transaction(async (tx) => { await this.mailServiceConfig.get("from"); });',
      options: [IO],
    },
    // `paymentGateway.charge` names one method; another method on the gateway is not listed.
    {
      code: 'await prisma.$transaction(async (tx) => { this.paymentGateway.status(id); });',
      options: [IO],
    },
    // The array form holds no callback.
    { code: 'await prisma.$transaction([prisma.invoice.create({ data })]);', options: [IO] },
    // An empty list reports nothing.
    {
      code: 'await prisma.$transaction(async (tx) => { await fetch(url); });',
      options: [{ receivers: [] }],
    },
    // A function that is not a `$transaction` argument.
    { code: 'await withRetry(async () => { await fetch(url); });' },
    // Prisma writes inside the transaction are its job.
    'await prisma.$transaction(async (tx) => { await tx.invoice.update({ where: { id }, data }); });',
  ],
  invalid: [
    // The default `fetch`.
    {
      code: 'await prisma.$transaction(async (tx) => { await tx.invoice.create({ data }); await fetch(url); });',
      errors: [{ messageId: 'externalIoInTransaction', data: { callee: 'fetch' } }],
    },
    // The global fetch reached through its host.
    {
      code: 'await prisma.$transaction(async (tx) => { await globalThis.fetch(url); await window.fetch(url); });',
      errors: [
        { messageId: 'externalIoInTransaction', data: { callee: 'globalThis.fetch' } },
        { messageId: 'externalIoInTransaction', data: { callee: 'window.fetch' } },
      ],
    },
    {
      code: `
        await this.prisma.$transaction(async (tx) => {
          const file = await tx.file.create({ data });
          await this.storageService.putObject(file.key, body);
          await this.mailService.send({ to, subject });
          await this.emailQueue.add('notify', { id: file.id });
          await this.httpService.axiosRef.post(url, file);
        });
      `,
      options: [IO],
      errors: [
        { messageId: 'externalIoInTransaction', data: { callee: 'this.storageService.putObject' } },
        { messageId: 'externalIoInTransaction', data: { callee: 'this.mailService.send' } },
        { messageId: 'externalIoInTransaction', data: { callee: 'this.emailQueue.add' } },
        { messageId: 'externalIoInTransaction', data: { callee: 'this.httpService.axiosRef.post' } },
      ],
    },
    // A payment gateway driven inside the transaction.
    {
      code: 'await prisma.$transaction(async (tx) => { await tx.request.update({ where: { id }, data }); await this.paymentGateway.charge(payment); });',
      options: [IO],
      errors: [{ messageId: 'externalIoInTransaction', data: { callee: 'this.paymentGateway.charge' } }],
    },
    // Nested callbacks inside the transaction still run inside it.
    {
      code: 'await prisma.$transaction(async (tx) => { await Promise.all(rows.map((row) => mailService.send(row))); });',
      options: [IO],
      errors: [{ messageId: 'externalIoInTransaction', data: { callee: 'mailService.send' } }],
    },
    // A function-expression callback and a bare-identifier receiver.
    {
      code: 'db.$transaction(async function (tx) { await storageService.delete(key); });',
      options: [IO],
      errors: [{ messageId: 'externalIoInTransaction' }],
    },
  ],
});
