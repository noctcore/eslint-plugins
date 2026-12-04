import { describe, expect, test } from 'bun:test';

import {
  createTenantModelRegistryParityRule,
  type TenantModelRegistryParityOptions,
} from '../../src/prisma';
import { createFakeCtx } from '../test-utils/createFakeCtx';

/*
 * The two opt-in widenings of the schema half: `tenantFields` patterns and
 * `ownerModels`. The resolved-config half is off (`eslint: false`) so only the
 * schema reconciliation speaks.
 */

const SCHEMA = 'prisma/schema.prisma';

const SOURCE = `
model Tenant {
  id String @id
}

model User {
  id       String  @id
  tenantId String?
  tokens   Token[]
}

model Invoice {
  id       String @id
  tenantId String
}

model Invite {
  id                  String @id
  inviteTargetTenantId String
}

model Token {
  id     String @id
  userId String
  user   User   @relation(fields: [userId], references: [id])
  grants Grant[]
}

model Grant {
  id      String @id
  tokenId String
  token   Token  @relation(fields: [tokenId], references: [id])
}

model Country {
  code String @id
}
`;

const BASE = {
  scopedModels: ['invoice'],
  unscopedByDesign: { user: 'read before any tenant is known; every read names one account' },
};

async function messages(options: TenantModelRegistryParityOptions, source = SOURCE): Promise<string[]> {
  const rule = createTenantModelRegistryParityRule({ eslint: false, requireHandScope: false, ...options });
  const violations = (await rule.runAsync?.(createFakeCtx({ files: { [SCHEMA]: source } }))) ?? [];
  return violations.map((violation) => violation.message);
}

describe('tenant-model-registry-parity: tenantFields patterns', () => {
  test('the default exact `tenantId` does not see a differently named tenant column', async () => {
    expect(await messages({ registry: BASE })).toEqual([]);
  });

  test('a pattern makes a model with a differently named tenant column tenant-bearing', async () => {
    const found = await messages({ registry: BASE, tenantFields: ['{tenantId,*TenantId}'] });
    expect(found.length).toBe(1);
    expect(found[0] ?? '').toMatch(/^`invite` carries a column matching \{tenantId,\*TenantId\} in the Prisma schema but is neither isolated/u);
  });

  test('the model passes once it is scoped or exempt, and a stale entry is still reported', async () => {
    const exempt = { ...BASE, unscopedByDesign: { ...BASE.unscopedByDesign, invite: 'scoped by its target tenant column' } };
    expect(await messages({ registry: exempt, tenantFields: ['{tenantId,*TenantId}'] })).toEqual([]);
    const stale = { ...exempt, unscopedByDesign: { ...exempt.unscopedByDesign, ghost: 'gone' } };
    const found = await messages({ registry: stale, tenantFields: ['{tenantId,*TenantId}'] });
    expect(found.length).toBe(1);
    expect(found[0] ?? '').toMatch(/^`ghost` is listed as unscoped by design but no schema model/u);
  });
});

describe('tenant-model-registry-parity: ownerModels', () => {
  test('classifies a model owned through a tenant-bearing owner, and one owned through it in turn', async () => {
    const found = await messages({ registry: BASE, ownerModels: ['User'] });
    expect(found).toEqual([
      expect.stringMatching(/^`grant` has no tenant column but is owned through `token` \(via tokenId\)/u),
      expect.stringMatching(/^`token` has no tenant column but is owned through `user` \(via userId\)/u),
    ]);
  });

  test('passes once every owned model is exempt with a reason', async () => {
    const registry = {
      ...BASE,
      unscopedByDesign: {
        ...BASE.unscopedByDesign,
        token: 'owned by one user; every query names the user',
        grant: 'owned by one token; every query names the token',
      },
    };
    expect(await messages({ registry, ownerModels: ['user'] })).toEqual([]);
  });

  test('reports an owned model in scopedModels: it has no tenant column to inject', async () => {
    const registry = {
      scopedModels: ['invoice', 'token'],
      unscopedByDesign: { ...BASE.unscopedByDesign, grant: 'owned by one token; every query names the token' },
    };
    const found = await messages({ registry, ownerModels: ['User'] });
    expect(found.length).toBe(1);
    expect(found[0] ?? '').toMatch(/^`token` is isolated by the tenant-scope extension, but it has no tenant column/u);
  });

  test('reports an owner the schema does not have', async () => {
    const found = await messages({ registry: BASE, ownerModels: ['Account'] });
    expect(found).toEqual([expect.stringMatching(/^`ownerModels` lists `Account`, but no model of that name/u)]);
  });

  test('a model with a tenant column is never classified as owned, and an empty list changes nothing', async () => {
    expect(await messages({ registry: BASE, ownerModels: [] })).toEqual([]);
    const withColumn = SOURCE.replace('  userId String\n', '  userId String\n  tenantId String\n');
    const found = await messages({ registry: BASE, ownerModels: ['User'] }, withColumn);
    // Token is tenant-bearing now, not owned, so Grant (owned only through Token) is not classified.
    expect(found.map((message) => /^`(\w+)` (\w+)/u.exec(message)?.slice(1).join(' '))).toEqual(['token carries']);
  });
});
