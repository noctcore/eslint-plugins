import { findmanyRequiresBoundRule } from './findmany-requires-bound';
import { mutationEntryMustReachAuditRule } from './mutation-entry-must-reach-audit';
import { noAuditWriteInTransactionRule } from './no-audit-write-in-transaction';
import { noCrossTenantIdInWhereRule } from './no-cross-tenant-id-in-where';
import { noExternalIoInTransactionRule } from './no-external-io-in-transaction';
import { noQueryInIterationRule } from './no-query-in-iteration';
import { noRawSqlOutsideAllowlistRule } from './no-raw-sql-outside-allowlist';
import { noRequestBodyInWriteRule } from './no-request-body-in-write';
import { noUnscopedPrismaOutsideAllowlistRule } from './no-unscoped-prisma-outside-allowlist';
import { prismaContainsRequiresEscapedInputRule } from './prisma-contains-requires-escaped-input';
import { prismaTxUsesTxNotClientRule } from './prisma-tx-uses-tx-not-client';
import { prismaWriteInTransactionRule } from './prisma-write-in-transaction';
import { restrictModelWritesRule } from './restrict-model-writes';
import { softDeletableTablesRequireDeletedAtRule } from './soft-deletable-tables-require-deleted-at';
import { tenantScopedTablesRequireWhereRule } from './tenant-scoped-tables-require-where';
import { tenantWriteMustCarryTenantIdRule } from './tenant-write-must-carry-tenant-id';

/** Every rule this plugin exposes, keyed by its (unprefixed) rule id. */
export const rules = {
  'findmany-requires-bound': findmanyRequiresBoundRule,
  'mutation-entry-must-reach-audit': mutationEntryMustReachAuditRule,
  'no-audit-write-in-transaction': noAuditWriteInTransactionRule,
  'no-cross-tenant-id-in-where': noCrossTenantIdInWhereRule,
  'no-external-io-in-transaction': noExternalIoInTransactionRule,
  'no-query-in-iteration': noQueryInIterationRule,
  'no-raw-sql-outside-allowlist': noRawSqlOutsideAllowlistRule,
  'no-request-body-in-write': noRequestBodyInWriteRule,
  'no-unscoped-prisma-outside-allowlist': noUnscopedPrismaOutsideAllowlistRule,
  'prisma-contains-requires-escaped-input': prismaContainsRequiresEscapedInputRule,
  'prisma-tx-uses-tx-not-client': prismaTxUsesTxNotClientRule,
  'prisma-write-in-transaction': prismaWriteInTransactionRule,
  'restrict-model-writes': restrictModelWritesRule,
  'soft-deletable-tables-require-deleted-at': softDeletableTablesRequireDeletedAtRule,
  'tenant-scoped-tables-require-where': tenantScopedTablesRequireWhereRule,
  'tenant-write-must-carry-tenant-id': tenantWriteMustCarryTenantIdRule,
};
