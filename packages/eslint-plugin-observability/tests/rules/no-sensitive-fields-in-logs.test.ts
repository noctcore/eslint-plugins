import { ruleTester } from '@noctcore/eslint-test-utils';

import { noSensitiveFieldsInLogsRule } from '../../src/rules/no-sensitive-fields-in-logs';

const TS = 'service.ts';

/** The rule's name test as it was before acronym splitting, with the default options. */
function reportedOnMain(name: string): boolean {
  const plain = (n: string): string[] =>
    n
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .split(/[^a-zA-Z0-9]+/)
      .join(' ')
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
  const segs = plain(name);
  const flagged = ['is', 'has', 'should', 'can', 'did', 'was', 'needs', 'show'];
  const meta = ['count', 'length', 'size', 'ttl', 'at', 'in', 'expires', 'expiry', 'consent', 'enabled', 'required'];
  if (segs.length >= 2 && (flagged.includes(segs[0] ?? '') || meta.includes(segs[segs.length - 1] ?? ''))) {
    return false;
  }
  const flat = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  return (
    ['password', 'token', 'secret', 'authorization', 'cookie', 'ssn'].some((p) => segs.includes(p)) ||
    flat.includes('apikey')
  );
}

const REGRESSION_NAMES = [
  'DIDAccessToken', 'DIDAuthToken', 'DIDApiKey', 'ISApiKey', 'DIDToken', 'IDToken', 'HASPassword',
  'CANSecret', 'SHOWToken', 'XToken', 'OAuthToken', 'accessToken', 'userPassword', 'API_KEY', 'APIKey',
  'myApiKey', 'tokenCount', 'hasPassword', 'tokenExpiresAt', 'cookieConsent', 'tokenize', 'secretary',
  'userSSN', 'SSNs', 'WASSecret', 'ISPassword', 'passwordLength', 'userID', 'authorization', 'Cookie',
];

ruleTester.run('no-sensitive-fields-in-logs (still reports what it reported before acronym splitting)', noSensitiveFieldsInLogsRule, {
  // Only one direction: the acronym split may add reports (`DIDToken`), never drop one.
  valid: [{ code: `logger.info('x', { tokenize, secretary });`, filename: TS }],
  invalid: REGRESSION_NAMES.filter(reportedOnMain).map((name) => ({
    code: `logger.info('x', { ${name}: v });`,
    filename: TS,
    errors: [{ messageId: 'sensitiveField' as const }],
  })),
});

ruleTester.run('no-sensitive-fields-in-logs', noSensitiveFieldsInLogsRule, {
  valid: [
    // A string LITERAL mentioning a sensitive word is fine — only names match.
    { code: `logger.info('password reset sent');`, filename: TS },
    // No sensitive names present.
    { code: `logger.info('logged in', { userId });`, filename: TS },
    // `tokenizer` merely contains `token`; segment matching does not flag it.
    { code: `logger.info('parsed', { tokenizer });`, filename: TS },
    // Not a logger call.
    { code: `save({ password });`, filename: TS },
    // The advised fix: a redactor call is a boundary, and its key is not reported.
    { code: `logger.info('login', { token: redact(token) });`, filename: TS },
    { code: `logger.info('login', { password: mask(user.password) });`, filename: TS },
    { code: `logger.info('login', redact(token));`, filename: TS },
    { code: `logger.info('login', { token: this.redactor.redact(token) });`, filename: TS },
    // A configured redactor.
    {
      code: `logger.info('login', { token: scrub(token) });`,
      filename: TS,
      options: [{ redactors: ['scrub'] }],
    },
    // Flags, counts and timestamps about a secret are not the secret.
    { code: `logger.info('stats', { tokenCount, hasPassword, cookieConsent });`, filename: TS },
    { code: `logger.info('stats', { isTokenValid, passwordLength, tokenExpiresAt });`, filename: TS },
    // An explicit allow list.
    {
      code: `logger.info('x', { csrfToken });`,
      filename: TS,
      options: [{ allowNames: ['csrfToken'] }],
    },
    // A method outside a narrowed set.
    {
      code: `logger.trace({ secret });`,
      filename: TS,
      options: [{ methods: ['info', 'warn', 'error'] }],
    },
    // A logger name outside a narrowed set.
    {
      code: `console.log(password);`,
      filename: TS,
      options: [{ loggers: ['logger'] }],
    },
    // Plurals are not matched unless `matchPlurals` is on.
    { code: `logger.info('x', { authTokens: v });`, filename: TS },
    // A longer word that merely starts with a pattern, with the plural option on.
    {
      code: `logger.info('x', { secretary: x, tokenize: y });`,
      filename: TS,
      options: [{ matchPlurals: true }],
    },
    // A key over a fixed value writes only what the source already says.
    { code: `logger.info({ user: 'ada', password: 'not-a-real-password' }, 'login');`, filename: TS },
    { code: `logger.info({ headers: { 'authorization': 'Bearer x' } });`, filename: TS },
    { code: 'logger.info({ token: `fixed`, secret: null });', filename: TS },
    // Only a length, a size or other metadata is read from the match.
    { code: 'console.error(`bad key, got ${secret.length} characters`);', filename: TS },
    { code: `logger.info(user.password.length, token.size);`, filename: TS },
    { code: 'logger.debug(`expires at ${session.accessToken.expires_at}`);', filename: TS },
    { code: `logger.info(new Date(this.accessToken?.expires_at * 1000));`, filename: TS },
    { code: `logger.info(token!.length, secretRow.tokenId);`, filename: TS },
    // The id of a token or API key record.
    { code: `logger.info('removed token %s', tokenId);`, filename: TS },
    { code: `logger.info(model?.tokenId, apiKeyId, APIKeyID, api_key_id);`, filename: TS },
    // The exemptions come before the denylist, so `denyNames` does not undo them.
    {
      code: `logger.info(tokenId, apiKeyId);`,
      filename: TS,
      options: [{ denyNames: ['tokenId', 'apiKeyId'] }],
    },
    // A fixed value that no later spread or source can write over is still fixed.
    { code: `logger.info({ ...user, password: '***' });`, filename: TS },
    { code: `logger.info({ headers: { ...req.headers, authorization: '[redacted]' } });`, filename: TS },
    { code: `logger.info(Object.assign({}, user, { password: '***' }));`, filename: TS },
    // An expiry countdown is metadata, whichever way it is written.
    { code: `logger.info(session.accessToken.expiresIn, session.accessToken.expires_in);`, filename: TS },
    // Metadata read from what a call returns, or called on, is still a read.
    { code: `logger.info(token.expiresAt.toISOString(), decode(token).length);`, filename: TS },
  ],
  invalid: [
    ...[
      'logger.info(`session ${res.sessionToken}`);',
      'logger.info(`session ${request.sessionToken}`);',
      `logger.verbose('%s', sessionToken);`,
      `console.log('pending', token);`,
      `logger.info({ password: input });`,
      'logger.info({ password: `p-${input}` });',
      `logger.info({ [token]: 'x' });`,
      `logger.info({ secret: { value: input } });`,
      `logger.info(secretId);`,
      `logger.info(cookieId);`,
      `logger.info(passwordId);`,
      `logger.info({ tokenKey });`,
      `logger.info(token.value);`,
      `logger.info(token.id);`,
      `logger.info(token['length']);`,
      `logger.info(rows.size, token);`,
    ].map((code) => ({ code, filename: TS, errors: [{ messageId: 'sensitiveField' as const }] })),
    // A method call writes what the method returns, whatever the method is named.
    ...[
      'logger.info(token.charAt(0));',
      'logger.info(secret.charCodeAt(i));',
      'logger.info(token.codePointAt(0));',
      `logger.info(secret.getIn(['db', 'value']));`,
      'logger.info(token?.charAt(0));',
      'logger.info(token.charAt!(0));',
      'logger.info((token.charAt as Reader)(0));',
      'logger.info(token.isExpired());',
      'logger.info(secret.size());',
    ].map((code) => ({ code, filename: TS, errors: [{ messageId: 'sensitiveField' as const }] })),
    // A later spread or source wins over the mask, so the runtime value is logged.
    ...[
      `logger.info({ password: '***', ...user });`,
      `logger.info({ password: '', ...req.body }, 'signup');`,
      `logger.info({ headers: { authorization: '[redacted]', ...req.headers } });`,
      `logger.info({ headers: { authorization: '[redacted]' }, ...req });`,
      `logger.info(Object.assign({ password: '' }, user));`,
      `logger.info(Object.assign(entry, { password: '' }, user));`,
      // `in` without an expiry word is part of a name.
      `logger.info(config.secret.linkedIn);`,
      `logger.info(config.secret.didPrivateKey);`,
      'logger.debug(`using ${user.accessToken.linkedIn}`);',
      `logger.debug({ key: settings.apiKey.linked_in });`,
      `logger.info(session.token.linkedIn.value);`,
    ].map((code) => ({ code, filename: TS, errors: [{ messageId: 'sensitiveField' as const }] })),
    // Pre-existing reports are kept: a plural acronym is one segment, never `ss`, `ns`.
    ...[
      ['clientNIPs', { denyNames: ['nips'] }],
      ['userSSNs', { denyNames: ['ssns'] }],
      ['TOKENs', { denyNames: ['tokens'] }],
      ['EMAILs', { denyNames: ['emails'] }],
      ['userSSNs', { matchPlurals: true }],
      ['APIKey', { denyNames: ['apikey'] }],
      ['CSRFToken', { denyNames: ['csrftoken'] }],
      ['JWTSecret', { denyNames: ['jwtsecret'] }],
    ].map(([key, option]) => ({
      code: `logger.info('x', { ${key as string}: v });`,
      filename: TS,
      options: [option as Record<string, unknown>],
      errors: [{ messageId: 'sensitiveField' as const }],
    })),
    // An upper-case acronym run is split before its last capital.
    {
      code: `logger.info('x', { CSRFToken: v });`,
      filename: TS,
      errors: [{ messageId: 'sensitiveField' }],
    },
    {
      code: `logger.info('x', { JWTSecret: v });`,
      filename: TS,
      errors: [{ messageId: 'sensitiveField' }],
    },
    // A plural segment matches its singular pattern with `matchPlurals`.
    {
      code: `logger.info('x', { authTokens: v });`,
      filename: TS,
      options: [{ matchPlurals: true }],
      errors: [{ messageId: 'sensitiveField' }],
    },
    {
      code: `logger.info('x', { passwords, secrets });`,
      filename: TS,
      options: [{ matchPlurals: true }],
      errors: [{ messageId: 'sensitiveField' }, { messageId: 'sensitiveField' }],
    },
    // Object shorthand carrying a denied name.
    {
      code: `logger.info('login', { password });`,
      filename: TS,
      errors: [{ messageId: 'sensitiveField' }],
    },
    // A camelCase key whose segment matches (`userPassword` → `password`).
    {
      code: `logger.error('auth', { userPassword: p });`,
      filename: TS,
      errors: [{ messageId: 'sensitiveField' }],
    },
    // A member-access property name (`user.token`).
    {
      code: `logger.info('session', user.token);`,
      filename: TS,
      errors: [{ messageId: 'sensitiveField' }],
    },
    // A multi-word denyName matches the compacted name (`apiKey`).
    {
      code: `logger.debug('call', { apiKey });`,
      filename: TS,
      errors: [{ messageId: 'sensitiveField' }],
    },
    // A configured denylist.
    {
      code: `logger.info('x', { pin });`,
      filename: TS,
      options: [{ denyNames: ['pin'] }],
      errors: [{ messageId: 'sensitiveField' }],
    },
    // Common sinks outside info / warn / error / debug.
    {
      code: `console.log(password);`,
      filename: TS,
      errors: [{ messageId: 'sensitiveField' }],
    },
    {
      code: `this.logger.log('x', { password });`,
      filename: TS,
      errors: [{ messageId: 'sensitiveField' }],
    },
    {
      code: `logger.fatal({ token });`,
      filename: TS,
      errors: [{ messageId: 'sensitiveField' }],
    },
    {
      code: `logger.trace({ secret });`,
      filename: TS,
      errors: [{ messageId: 'sensitiveField' }],
    },
    {
      code: `this.logger.verbose('x', { apiKey });`,
      filename: TS,
      errors: [{ messageId: 'sensitiveField' }],
    },
    // A configured logger name (the option was ignored before).
    {
      code: `pino.info({ password });`,
      filename: TS,
      options: [{ loggers: ['pino'] }],
      errors: [{ messageId: 'sensitiveField' }],
    },
    // A non-redactor call still exposes its argument.
    {
      code: `logger.info('login', { token: String(token) });`,
      filename: TS,
      errors: [{ messageId: 'sensitiveField' }, { messageId: 'sensitiveField' }],
    },
    // A bare secret name is not metadata.
    {
      code: `logger.info('x', { accessToken, refresh_token: t });`,
      filename: TS,
      errors: [{ messageId: 'sensitiveField' }, { messageId: 'sensitiveField' }],
    },
  ],
});
