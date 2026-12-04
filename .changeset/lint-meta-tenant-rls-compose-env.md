---
'@noctcore/lint-meta-rules': minor
---

Add five lint-meta rules (RLS policy coverage, tenant composite foreign keys, compose hardening, env secrets refused in production, recipient query filters) and a new `/env` entry.

Behaviour change: none for existing setups. `createAllRules()` is unchanged, because `compose-service-hardening` sits in `OPT_IN_RULE_IDS`; the four sub-entry rules (`rls-policy-coverage`, `tenant-relation-composite-fk` and `recipient-query-excludes-removed` on `/prisma`, `env-example-secrets-refused-in-prod` on the new `/env`) run only when you register them, and the env and recipient rules stay inert until configured. `tenant-model-registry-parity` gains `tenantFields` glob patterns and an `ownerModels` option; its defaults are unchanged.

Action needed: if you register `rls-policy-coverage` and an applied migration holds a `DO` block that touches row-level security (an idempotent `DROP POLICY IF EXISTS ...; CREATE POLICY ...`), list it in `acknowledgedMigrations` with the reason and the SHA-256 of its content (`migrationContentHash`); its findings are then silenced, and its statements that add coverage count only when they are sure to run (top level of the outermost block; one under any `IF`, a `pg_policies` guard included, adds nothing, so write idempotent coverage as a top-level `DROP POLICY IF EXISTS <name> ON <table>; CREATE POLICY <name> ...`). Unacknowledged, statements in a `DO` body that add coverage are assumed not to run and ones that remove or widen it are assumed to run. A rename inside a `DO` body cannot be acknowledged.

Docs: /rules/lint-meta-rules/rls-policy-coverage/
