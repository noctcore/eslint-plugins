import { describeAuthMatchesMiddlewareRule } from './describe-auth-matches-middleware';
import { envVarSchemaParityRule } from './env-var-schema-parity';
import { fetchMustCheckOkRule } from './fetch-must-check-ok';
import { moneyMustBeDecimalRule } from './money-must-be-decimal';
import { noChecksumWeightsOutsideModuleRule } from './no-checksum-weights-outside-module';
import { noDirectProcessEnvRule } from './no-direct-process-env';
import { noErrorStringifyRule } from './no-error-stringify';
import { requireErrorCauseRule } from './require-error-cause';
import { requireExplicitLocaleRule } from './require-explicit-locale';
import { requireRegisteredKeysRule } from './require-registered-keys';
import { requireSchemaParseAtBoundaryRule } from './require-schema-parse-at-boundary';
import { restrictThrowToTaxonomyRule } from './restrict-throw-to-taxonomy';
import { routeHandlerOrderRule } from './route-handler-order';
import { routeParamsValidatedRule } from './route-params-validated';
import { schemaEnumFieldConsistencyRule } from './schema-enum-field-consistency';
import { translationKeyExistsRule } from './translation-key-exists';
import { wireMessageNamingRule } from './wire-message-naming';
import { zodFieldDescribeRule } from './zod-field-describe';
import { zodSchemaNamingRule } from './zod-schema-naming';

/** Every rule this plugin exposes, keyed by its (unprefixed) rule id. */
export const rules = {
  'zod-schema-naming': zodSchemaNamingRule,
  'wire-message-naming': wireMessageNamingRule,
  'no-error-stringify': noErrorStringifyRule,
  'no-direct-process-env': noDirectProcessEnvRule,
  'money-must-be-decimal': moneyMustBeDecimalRule,
  'require-error-cause': requireErrorCauseRule,
  'restrict-throw-to-taxonomy': restrictThrowToTaxonomyRule,
  'require-registered-keys': requireRegisteredKeysRule,
  'env-var-schema-parity': envVarSchemaParityRule,
  'require-schema-parse-at-boundary': requireSchemaParseAtBoundaryRule,
  'schema-enum-field-consistency': schemaEnumFieldConsistencyRule,
  'fetch-must-check-ok': fetchMustCheckOkRule,
  'translation-key-exists': translationKeyExistsRule,
  'zod-field-describe': zodFieldDescribeRule,
  'route-handler-order': routeHandlerOrderRule,
  'describe-auth-matches-middleware': describeAuthMatchesMiddlewareRule,
  'route-params-validated': routeParamsValidatedRule,
  'require-explicit-locale': requireExplicitLocaleRule,
  'no-checksum-weights-outside-module': noChecksumWeightsOutsideModuleRule,
};
