/**
 * `@noctcore/lint-meta-rules/prisma`: whole-repo Prisma guardrails.
 *
 * A separate entry point because some of these rules read the Prisma method
 * sets and schema parser from `@noctcore/eslint-plugin-prisma`, and the
 * registry parity check resolves an ESLint config (async, so it implements
 * `runAsync`): importing this entry needs the optional peer `eslint`. The
 * recipient query check loads the optional peer `typescript` only when it
 * runs. Importing the main entry never loads any of them. None is in
 * `RULE_FACTORIES`: each needs the project's own paths and names.
 */
export {
  createPrismaMethodSurfaceRule,
  parseDelegateSurfaces,
  type DelegateSurface,
  type PrismaMethodSurfaceOptions,
} from './prisma/prisma-method-surface';
export {
  createTenantModelRegistryParityRule,
  parseObjectLiteralKeys,
  type ScopedModelsSource,
  type TenantModelRegistryParityOptions,
  type TenantRegistryEslintOptions,
} from './prisma/tenant-model-registry-parity';
export type { TenantRegistry } from '@noctcore/eslint-plugin-prisma';
export {
  createRlsPolicyCoverageRule,
  migrationContentHash,
  type RlsAcknowledgedMigration,
  type RlsPendingEntry,
  type RlsPolicyCoverageOptions,
} from './prisma/rls-policy-coverage';
export {
  createTenantRelationCompositeFkRule,
  type CompositeFkWaiver,
  type TenantRelationCompositeFkOptions,
} from './prisma/tenant-relation-composite-fk';
export {
  createRecipientQueryExcludesRemovedRule,
  type RecipientQueryExcludesRemovedOptions,
} from './prisma/recipient-query-excludes-removed';
