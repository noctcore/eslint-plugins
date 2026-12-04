---
'@noctcore/lint-meta-rules': minor
---

Add five lint-meta rules (RLS policy coverage, tenant composite foreign keys, compose hardening, env secrets refused in production, recipient query filters) and a new `/env` entry.

Behaviour change: none for existing setups. `createAllRules()` is unchanged, because `compose-service-hardening` sits in `OPT_IN_RULE_IDS`; the four sub-entry rules (`rls-policy-coverage`, `tenant-relation-composite-fk` and `recipient-query-excludes-removed` on `/prisma`, `env-example-secrets-refused-in-prod` on the new `/env`) run only when you register them, and the env and recipient rules stay inert until configured. `tenant-model-registry-parity` gains `tenantFields` glob patterns and an `ownerModels` option; its defaults are unchanged.

Action needed: if you register `rls-policy-coverage` and an applied migration holds a `DO` block that only adds row-level security (an idempotent `IF NOT EXISTS ... CREATE POLICY`), list it in `acknowledgedMigrations` with the reason and the SHA-256 of its content (`migrationContentHash`), and cover its tables with plain statements or `exempt` / `pending`: statements in a `DO` body that add coverage are assumed not to run, and ones that remove or widen it are assumed to run and are always reported.

Docs: /rules/lint-meta-rules/rls-policy-coverage/
