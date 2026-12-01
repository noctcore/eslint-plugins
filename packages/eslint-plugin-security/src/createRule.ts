import { makeCreateRule } from '@noctcore/eslint-utils';

import { recordSourceType } from './value-flow';

const baseCreateRule = makeCreateRule('security');

/**
 * RuleCreator for this plugin; docs URLs resolve to the docs site under
 * `rules/security/`. Every rule notes its file's configured source type as
 * it is created, which the value flow reads (`recordSourceType`).
 */
export const createRule: typeof baseCreateRule = (rule) =>
  baseCreateRule({
    ...rule,
    create(context, options) {
      recordSourceType(context);
      return rule.create(context, options);
    },
  });
