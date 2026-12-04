/**
 * `@noctcore/lint-meta-rules/env`: checks on the environment a production boot
 * reads.
 *
 * A separate entry point because every rule here is meaningless without the
 * project's own env schema, passed in as a validator callback: with no options
 * each is inert, so none belongs in `RULE_FACTORIES` or `createAllRules()`.
 * They load nothing beyond the harness contract.
 */
export {
  createEnvExampleSecretsRefusedInProdRule,
  type EnvExampleSecretsRefusedInProdOptions,
  type EnvSecretSources,
  type EnvValidation,
  type EnvValidator,
} from './env/env-example-secrets-refused-in-prod';
