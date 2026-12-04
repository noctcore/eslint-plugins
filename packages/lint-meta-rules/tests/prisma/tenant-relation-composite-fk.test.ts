import { describe, expect, test } from 'bun:test';

import {
  createTenantRelationCompositeFkRule,
  type CompositeFkWaiver,
  type TenantRelationCompositeFkOptions,
} from '../../src/prisma';
import { createFakeCtx } from '../test-utils/createFakeCtx';

const SCHEMA = 'prisma/schema.prisma';

const schema = (invoiceCustomer: string): string => `
model Tenant {
  id String @id
}

model User {
  id       String  @id
  tenantId String?
  tenant   Tenant? @relation(fields: [tenantId], references: [id])
}

model Customer {
  id       String @id
  tenantId String
  tenant   Tenant @relation(fields: [tenantId], references: [id])

  @@unique([tenantId, id])
}

model Invoice {
  id          String  @id
  tenantId    String
  customerId  String
  createdById String?
  ${invoiceCustomer}
  createdBy   User?    @relation(fields: [createdById], references: [id], onDelete: SetNull)
}

model Token {
  id     String @id
  userId String
  user   User   @relation(fields: [userId], references: [id])
}
`;

const COMPOSITE = 'customer Customer @relation(fields: [tenantId, customerId], references: [tenantId, id])';
const SINGLE = 'customer Customer @relation(fields: [customerId], references: [id])';
const USER_WAIVER: CompositeFkWaiver = {
  target: 'User',
  reason: 'User.tenantId is nullable, so there is no composite key to reference.',
};

function run(source: string | null, options: TenantRelationCompositeFkOptions = {}) {
  const files = source === null ? {} : { [SCHEMA]: source };
  return createTenantRelationCompositeFkRule(options).run?.(createFakeCtx({ files })) ?? [];
}

describe('tenant-relation-composite-fk', () => {
  test('passes a composite key between tenant-bearing models, and ignores the root and models with no tenant field', () => {
    expect(run(schema(COMPOSITE), { waivers: [USER_WAIVER] })).toEqual([]);
  });

  test('reports a tenant-to-tenant relation keyed on the child id alone, at its line', () => {
    const violations = run(schema(SINGLE), { waivers: [USER_WAIVER] });
    expect(violations.length).toBe(1);
    expect(violations[0]?.rule).toBe('tenant-relation-composite-fk');
    expect(violations[0]?.file).toBe(SCHEMA);
    expect(violations[0]?.message ?? '').toMatch(
      /^prisma\/schema\.prisma:25 `Invoice\.customer` joins two tenant-bearing models on \(customerId\) -> Customer\(id\)/u,
    );
  });

  test('reports the tenant field on one side only, or at different positions', () => {
    const oneSide = 'customer Customer @relation(fields: [tenantId, customerId], references: [id, tenantId])';
    expect(run(schema(oneSide), { waivers: [USER_WAIVER] }).length).toBe(1);
    const leftOnly = 'customer Customer @relation(fields: [tenantId, customerId], references: [id])';
    expect(run(schema(leftOnly), { waivers: [USER_WAIVER] }).length).toBe(1);
  });

  test('reports a relation into a nullable-tenant model unless a waiver covers it', () => {
    const violations = run(schema(COMPOSITE));
    expect(violations.length).toBe(1);
    expect(violations[0]?.message ?? '').toMatch(/`Invoice\.createdBy`/u);
  });

  test('narrows a waiver by model and field', () => {
    const narrow: CompositeFkWaiver = { ...USER_WAIVER, model: 'Invoice', field: 'createdBy' };
    expect(run(schema(COMPOSITE), { waivers: [narrow] })).toEqual([]);
    const other: CompositeFkWaiver = { ...USER_WAIVER, model: 'Invoice', field: 'approvedBy' };
    const violations = run(schema(COMPOSITE), { waivers: [other] });
    expect(violations.map((violation) => violation.message.slice(0, 60))).toEqual([
      expect.stringContaining('`Invoice.createdBy`'),
      expect.stringContaining('The waiver for Invoice.approvedBy -> User'),
    ]);
  });

  test('reports a waiver that matches nothing, and one with no reason', () => {
    const stale: CompositeFkWaiver = { model: 'Shipment', target: 'Customer', reason: 'gone long ago, kept by habit' };
    const violations = run(schema(COMPOSITE), { waivers: [USER_WAIVER, stale] });
    expect(violations.length).toBe(1);
    expect(violations[0]?.message ?? '').toMatch(/waiver for Shipment\.\* -> Customer matches no relation/u);

    const silent = run(schema(COMPOSITE), { waivers: [{ target: 'User', reason: '  ' }] });
    expect(silent.length).toBe(1);
    expect(silent[0]?.message ?? '').toMatch(/waiver for \*\.\* -> User gives no reason/u);
  });

  test('takes another tenant field name', () => {
    const renamed = schema(SINGLE).replaceAll('tenantId', 'orgId');
    expect(run(renamed)).toEqual([]);
    const violations = run(renamed, { tenantField: 'orgId', waivers: [USER_WAIVER] });
    expect(violations.length).toBe(1);
    expect(violations[0]?.message ?? '').toMatch(/without `orgId` on both sides/u);
  });

  test('reads a schema folder, with a relation whose target is in another file', () => {
    const files = {
      'db/schema/customer.prisma':
        'model Customer {\n  id String @id\n  tenantId String\n  @@unique([tenantId, id])\n}\n',
      'db/schema/invoice.prisma': `model Invoice {\n  id String @id\n  tenantId String\n  customerId String\n  ${SINGLE}\n}\n`,
    };
    const violations =
      createTenantRelationCompositeFkRule({ schemaPath: 'db/schema/', id: 'fk' }).run?.(createFakeCtx({ files })) ?? [];
    expect(violations.map((violation) => [violation.rule, violation.file])).toEqual([
      ['fk', 'db/schema/invoice.prisma'],
    ]);
  });

  test('reports an unreadable schema instead of passing', () => {
    expect(run(null)[0]?.message ?? '').toMatch(/Could not read a Prisma schema with any model/u);
  });

  test('a waiver on a relation that is composite now is stale', () => {
    const waiver: CompositeFkWaiver = { model: 'Invoice', field: 'customer', target: 'Customer', reason: 'kept from before the key was made composite' };
    const violations = run(schema(COMPOSITE), { waivers: [USER_WAIVER, waiver] });
    expect(violations.map((violation) => violation.message)).toEqual([
      expect.stringMatching(/waiver for Invoice\.customer -> Customer matches no relation/u),
    ]);
    expect(run(schema(SINGLE), { waivers: [USER_WAIVER, waiver] })).toEqual([]);
  });
});
