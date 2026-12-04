---
'@noctcore/lint-meta-rules': minor
---

Add five lint-meta rules (RLS policy coverage, tenant composite foreign keys, compose hardening, env secrets refused in production, recipient query filters) and a new `/env` entry.

Behaviour change: none for existing setups. `createAllRules()` is unchanged, because `compose-service-hardening` sits in `OPT_IN_RULE_IDS`; the four sub-entry rules (`rls-policy-coverage`, `tenant-relation-composite-fk` and `recipient-query-excludes-removed` on `/prisma`, `env-example-secrets-refused-in-prod` on the new `/env`) run only when you register them, and the env and recipient rules stay inert until configured. `tenant-model-registry-parity` gains `tenantFields` glob patterns and an `ownerModels` option; its defaults are unchanged.

Action needed: if you register `rls-policy-coverage` and an applied migration holds a `DO` block that touches row-level security, list that migration in `acknowledgedMigrations` with the reason and cover its tables with plain statements or `exempt` / `pending`, since statements inside a `DO` body are never applied.

Docs: /rules/lint-meta-rules/rls-policy-coverage/
