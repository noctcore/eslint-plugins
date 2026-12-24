import { ruleTester } from '@noctcore/eslint-test-utils';

import { structuredLogArgumentsRule } from '../../src/rules/structured-log-arguments';

const TS = 'service.ts';

ruleTester.run('structured-log-arguments', structuredLogArgumentsRule, {
  valid: [
    // Static message + a structured context object — the target shape.
    { code: `logger.info('processing task', { taskId });`, filename: TS },
    // A template with no expressions carries no dynamic value.
    { code: 'logger.info(`ready`);', filename: TS },
    // A template nested inside a context object builds a value, not the message.
    { code: 'logger.info(`msg`, { url: `${base}/x` });', filename: TS },
    // An unknown object is not a configured logger.
    { code: 'metrics.info(`${x}`);', filename: TS },
    // Not a logger call at all.
    { code: 'format(`${x}`);', filename: TS },
    // A configured custom logger set excludes the default names.
    {
      code: 'logger.info(`${x}`);',
      filename: TS,
      options: [{ loggers: ['audit'] }],
    },
    // A narrowed method set leaves other methods alone.
    {
      code: 'console.log(`${x}`);',
      filename: TS,
      options: [{ methods: ['info', 'warn', 'error', 'debug'] }],
    },
  ],
  invalid: [
    // Dynamic value fused into the message string.
    {
      code: 'logger.info(`processing task ${taskId}`);',
      filename: TS,
      errors: [{ messageId: 'interpolatedMessage' }],
    },
    {
      code: 'console.error(`failed: ${err.message}`);',
      filename: TS,
      errors: [{ messageId: 'interpolatedMessage' }],
    },
    {
      code: 'log.debug(`x=${x}`);',
      filename: TS,
      errors: [{ messageId: 'interpolatedMessage' }],
    },
    // A logger held on `this` is still a logger.
    {
      code: 'this.logger.warn(`${a} then ${b}`);',
      filename: TS,
      errors: [{ messageId: 'interpolatedMessage' }],
    },
    // A configured custom logger is scanned.
    {
      code: 'audit.info(`${x}`);',
      filename: TS,
      options: [{ loggers: ['audit'] }],
      errors: [{ messageId: 'interpolatedMessage' }],
    },
    // `log`, `trace`, `fatal` and `verbose` are log methods by default.
    {
      code: 'this.logger.log(`processing task ${taskId}`);',
      filename: TS,
      errors: [{ messageId: 'interpolatedMessage', data: { method: 'log' } }],
    },
    {
      code: 'console.log(`x=${x}`);',
      filename: TS,
      errors: [{ messageId: 'interpolatedMessage' }],
    },
    {
      code: 'logger.trace(`x=${x}`);',
      filename: TS,
      errors: [{ messageId: 'interpolatedMessage' }],
    },
    // Further arguments do not excuse the template, and it may come after a tag.
    {
      code: 'logger.error(`could not read ${file}`, error);',
      filename: TS,
      errors: [{ messageId: 'interpolatedMessage' }],
    },
    {
      code: "log.info('auth', `user ${userId} signed in`);",
      filename: TS,
      errors: [{ messageId: 'interpolatedMessage' }],
    },
    // A configured method is scanned.
    {
      code: 'logger.notice(`x=${x}`);',
      filename: TS,
      options: [{ methods: ['notice'] }],
      errors: [{ messageId: 'interpolatedMessage' }],
    },
  ],
});
