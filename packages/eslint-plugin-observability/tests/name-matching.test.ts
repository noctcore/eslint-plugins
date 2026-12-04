import { describe, expect, it } from 'vitest';

import { makeNameMatcher, nameSegments } from '../src/index';

describe('nameSegments', () => {
  const table: ReadonlyArray<readonly [string, readonly string[]]> = [
    ['token', ['token']],
    ['apiKey', ['api', 'key']],
    ['api_key', ['api', 'key']],
    ['API_KEY', ['api', 'key']],
    ['api-key', ['api', 'key']],
    ['accessToken', ['access', 'token']],
    ['base64Key', ['base64', 'key']],
    ['CSRFToken', ['csrf', 'token']],
    ['JWTSecret', ['jwt', 'secret']],
    ['userID', ['user', 'id']],
    ['userIDs', ['user', 'ids']],
    ['HTMLParser', ['html', 'parser']],
    ['myJWTSecretKey', ['my', 'jwt', 'secret', 'key']],
    ['OAuthToken', ['oauth', 'token']],
    ['SSN', ['ssn']],
    ['', []],
  ];

  it.each(table)('splits %s', (name, expected) => {
    expect(nameSegments(name)).toEqual(expected);
  });
});

describe('makeNameMatcher', () => {
  it('matches a single-word pattern by segment, acronym runs included', () => {
    const matches = makeNameMatcher(['token', 'secret']);
    expect(matches('CSRFToken')).toBe(true);
    expect(matches('JWTSecret')).toBe(true);
    expect(matches('accessToken')).toBe(true);
    expect(matches('tokenize')).toBe(false);
    expect(matches('secretary')).toBe(false);
  });

  it('matches a multi-word pattern on the compacted name', () => {
    const matches = makeNameMatcher(['apiKey']);
    expect(matches('myApiKey')).toBe(true);
    expect(matches('API_KEY')).toBe(true);
  });

  it('does not match plurals unless asked', () => {
    const matches = makeNameMatcher(['password', 'token']);
    expect(matches('passwords')).toBe(false);
    expect(matches('authTokens')).toBe(false);
  });

  describe('with matchPlurals', () => {
    const matches = makeNameMatcher(['password', 'email', 'address', 'policy', 'secret'], {
      matchPlurals: true,
    });

    it.each(['passwords', 'authEmails', 'addresses', 'policies', 'SECRETS', 'password', 'secret'])(
      'matches %s',
      (name) => {
        expect(matches(name)).toBe(true);
      },
    );

    it.each(['secretary', 'secretaries', 'passwordless', 'emailing', 'addressing', 'polices'])(
      'does not match %s',
      (name) => {
        expect(matches(name)).toBe(false);
      },
    );
  });
});
