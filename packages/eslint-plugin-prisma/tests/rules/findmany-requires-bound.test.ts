import { ruleTester } from '@noctcore/eslint-test-utils';

import { findmanyRequiresBoundRule } from '../../src/rules/findmany-requires-bound';

const CLIENT = { clientProperties: ['client'] };
const FILE = 'src/billing/invoice.repository.ts';

ruleTester.run('findmany-requires-bound', findmanyRequiresBoundRule, {
  valid: [
    // A page size.
    'prisma.invoice.findMany({ where: { status }, take: 50 });',
    'prisma.invoice.findMany({ take: limit + 1, cursor, orderBy: { id: "asc" } });',
    // Bounded by a parent id (a scalar equality on a field ending in `Id`).
    'prisma.invoiceLine.findMany({ where: { invoiceId } });',
    'prisma.invoiceLine.findMany({ where: { invoiceId: invoice.id, deletedAt: null } });',
    'prisma.invoiceLine.findMany({ where: { invoiceId: { equals: id } } });',
    'prisma.invoiceLine.findMany({ where: { AND: [{ invoiceId: id }, { status: "OPEN" }] } });',
    'prisma.invoiceLine.findMany({ where: { AND: { invoiceId: id } } });',
    // Awaited, logical and conditional scalar values.
    'prisma.invoice.findMany({ where: { ownerId: await getOwnerId() } });',
    'prisma.invoice.findMany({ where: { ownerId: a ?? b } });',
    'prisma.invoice.findMany({ where: { ownerId: useA ? a : b.id } });',
    // The primary key.
    'prisma.invoice.findMany({ where: { id } });',
    // One hop of binding resolution for `where` and the args object.
    'const where = { customerId }; prisma.invoice.findMany({ where });',
    'const args = { where: { status }, take: 20 }; prisma.invoice.findMany(args);',
    'const page = { take: 20 }; prisma.invoice.findMany({ ...page, where: { status } });',
    // Opaque: the rule cannot read it, so it does not report it.
    'prisma.invoice.findMany(buildArgs());',
    'prisma.invoice.findMany({ where: buildWhere() });',
    'prisma.invoice.findMany({ ...this.pagination, where: { status } });',
    'prisma.invoice.findMany({ where: { ...scope, status } });',
    // Other methods are not this rule's business.
    'prisma.invoice.findFirst({ where: { status } });',
    'prisma.invoice.count({ where: { status } });',
    // Not a Prisma receiver.
    'this.client.invoice.findMany({ where: { status } });',
    // A tenant column configured as not bounding, but a parent id still does.
    {
      code: 'prisma.invoice.findMany({ where: { tenantId, customerId } });',
      options: [{ nonBoundingFields: ['tenantId'] }],
    },
    // Custom bound field patterns.
    {
      code: 'prisma.invoiceLine.findMany({ where: { invoice_id: id } });',
      options: [{ boundFieldPatterns: ['_id$'] }],
    },
    // Deliberate whole-table reads: a file and a named function.
    {
      code: 'prisma.tenant.findMany({ select: { id: true } });',
      filename: 'src/jobs/full-scan.ts',
      options: [{ allowIn: ['**/jobs/**'] }],
    },
    {
      code: 'class R { listAllRegions() { return this.client.region.findMany(); } }',
      filename: FILE,
      options: [{ ...CLIENT, allowInFunctions: [{ files: ['**/invoice.repository.ts'], functions: ['listAllRegions'] }] }],
    },
  ],
  invalid: [
    // No arguments at all.
    { code: 'prisma.invoice.findMany();', errors: [{ messageId: 'unboundedFindMany', data: { model: 'invoice' } }] },
    // No take, no where.
    { code: 'prisma.invoice.findMany({ orderBy: { id: "asc" } });', errors: [{ messageId: 'unboundedFindMany' }] },
    // A where with no parent id.
    { code: 'prisma.invoice.findMany({ where: { status: "OPEN" } });', errors: [{ messageId: 'unboundedFindMany' }] },
    // `in` lists and OR are not bounds.
    { code: 'prisma.invoice.findMany({ where: { customerId: { in: ids } } });', errors: [{ messageId: 'unboundedFindMany' }] },
    {
      code: 'prisma.invoice.findMany({ where: { OR: [{ customerId: a }, { customerId: b }] } });',
      errors: [{ messageId: 'unboundedFindMany' }],
    },
    { code: 'prisma.invoice.findMany({ where: { NOT: { customerId: a } } });', errors: [{ messageId: 'unboundedFindMany' }] },
    // A null parent id matches every root row.
    { code: 'prisma.category.findMany({ where: { parentId: null } });', errors: [{ messageId: 'unboundedFindMany' }] },
    // Range and other operators on an id field are not an equality.
    { code: 'prisma.invoice.findMany({ where: { customerId: { not: id } } });', errors: [{ messageId: 'unboundedFindMany' }] },
    // An arm that is an operator object or null is not a scalar.
    { code: 'prisma.invoice.findMany({ where: { ownerId: x ? { in: ids } : id } });', errors: [{ messageId: 'unboundedFindMany' }] },
    { code: 'prisma.invoice.findMany({ where: { ownerId: x ?? null } });', errors: [{ messageId: 'unboundedFindMany' }] },
    // A relation filter is not counted (documented).
    {
      code: 'prisma.invoiceLine.findMany({ where: { invoice: { customerId } } });',
      errors: [{ messageId: 'unboundedFindMany' }],
    },
    // A configured non-bounding field.
    {
      code: 'prisma.invoice.findMany({ where: { tenantId } });',
      options: [{ nonBoundingFields: ['tenantId'] }],
      errors: [{ messageId: 'unboundedFindMany' }],
    },
    // Resolved binding with no bound.
    { code: 'const where = { status }; prisma.invoice.findMany({ where });', errors: [{ messageId: 'unboundedFindMany' }] },
    // Configured client property and the `(tx ?? this.client)` receiver shape.
    {
      code: 'class R { list(tx) { return (tx ?? this.client).orderItem.findMany({ where: { kind } }); } }',
      filename: FILE,
      options: [CLIENT],
      errors: [{ messageId: 'unboundedFindMany', data: { model: 'orderItem' } }],
    },
    // allowInFunctions exempts only the named function.
    {
      code: 'class R { listAllRegions() { return this.client.region.findMany(); } other() { return this.client.region.findMany(); } }',
      filename: FILE,
      options: [{ ...CLIENT, allowInFunctions: [{ files: ['**/invoice.repository.ts'], functions: ['listAllRegions'] }] }],
      errors: [{ messageId: 'unboundedFindMany', line: 1 }],
    },
  ],
});
