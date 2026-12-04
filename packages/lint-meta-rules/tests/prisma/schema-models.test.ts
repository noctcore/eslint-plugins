import { describe, expect, test } from 'bun:test';

import {
  matchesTenantField,
  parseSchemaModels,
  tenantBearingModels,
} from '../../src/prisma/schema-models';

const SOURCE = `
// model Commented { id String @id }
model Account {
  id    String @id
  email String @unique // a "quoted // thing" stays
}

model Invoice {
  id         String   @id
  tenantId   String
  customerId String?
  customer   Account? @relation("billed", fields: [tenantId, customerId], references: [tenantId, id], onDelete: SetNull)
  lines      Line[]

  @@unique([tenantId, id])
  @@map("invoices")
}

model Line {
  id        String  @id
  invoiceId String
  invoice   Invoice @relation(fields: [invoiceId], references: [id])
}
`;

describe('parseSchemaModels', () => {
  const models = parseSchemaModels([{ file: 'schema.prisma', source: SOURCE }]);

  test('reads every model block, its line, its table name and its fields', () => {
    expect(models.map((model) => [model.name, model.table, model.line])).toEqual([
      ['Account', 'Account', 3],
      ['Invoice', 'invoices', 8],
      ['Line', 'Line', 19],
    ]);
    expect(models[1]?.fields.map((field) => [field.name, field.type, field.optional, field.list])).toEqual([
      ['id', 'String', false, false],
      ['tenantId', 'String', false, false],
      ['customerId', 'String', true, false],
      ['customer', 'Account', true, false],
      ['lines', 'Line', false, true],
    ]);
  });

  test('reads the relations that hold the foreign key, with their columns, and skips the back side', () => {
    expect(models[1]?.relations).toEqual([
      {
        field: 'customer',
        target: 'Account',
        fields: ['tenantId', 'customerId'],
        references: ['tenantId', 'id'],
        line: 12,
      },
    ]);
    expect(models[2]?.relations.map((relation) => relation.target)).toEqual(['Invoice']);
  });
});

describe('tenant fields', () => {
  test('matches an exact name or a pattern', () => {
    expect(matchesTenantField('tenantId', 'tenantId')).toBe(true);
    expect(matchesTenantField('ownerTenantId', 'tenantId')).toBe(false);
    expect(matchesTenantField('ownerTenantId', '*TenantId')).toBe(true);
    expect(matchesTenantField('tenantId', '*TenantId')).toBe(false);
  });

  test('a model is tenant-bearing when every entry matches one of its fields', () => {
    const models = parseSchemaModels([{ file: 'schema.prisma', source: SOURCE }]);
    expect(tenantBearingModels(models, ['tenantId']).map((model) => model.name)).toEqual(['Invoice']);
    expect(tenantBearingModels(models, ['tenantId', 'customerId']).map((model) => model.name)).toEqual(['Invoice']);
    expect(tenantBearingModels(models, ['tenantId', 'missing'])).toEqual([]);
  });
});
