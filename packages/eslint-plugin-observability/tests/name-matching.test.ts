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
    ['SSNs', ['ssns']],
    ['userSSNs', ['user', 'ssns']],
    ['TOKENs', ['tokens']],
    ['NIPs', ['nips']],
    ['JWTs', ['jwts']],
    ['EMAILs', ['emails']],
    ['APIsToken', ['apis', 'token']],
    ['CSRFTokens', ['csrf', 'tokens']],
    ['XToken', ['xtoken']],
    ['DIDToken', ['did', 'token']],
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

  it('matches acronym plurals with matchPlurals', () => {
    expect(makeNameMatcher(['ssn', 'token'], { matchPlurals: true })('userSSNs')).toBe(true);
    expect(makeNameMatcher(['nips', 'ssns', 'tokens', 'emails'])('clientNIPs')).toBe(true);
    expect(makeNameMatcher(['nips', 'ssns', 'tokens', 'emails'])('EMAILs')).toBe(true);
  });

  it('keeps matching a compact pattern against an acronym name', () => {
    const matches = makeNameMatcher(['apikey', 'csrftoken', 'jwtsecret']);
    expect(matches('APIKey')).toBe(true);
    expect(matches('CSRFToken')).toBe(true);
    expect(matches('JWTSecret')).toBe(true);
  });

  it('never stops matching a name that matched under the pre-split algorithm', () => {
    const legacy = (name: string): string[] =>
      name
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .split(/[^a-zA-Z0-9]+/)
        .join(' ')
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean);
    const compact = (n: string): string => n.toLowerCase().replace(/[^a-z0-9]/g, '');
    const patternSets = [
      ['token', 'secret', 'apiKey', 'ssn'],
      ['apikey', 'csrftoken', 'jwtsecret', 'userid'],
      ['nips', 'ssns', 'tokens', 'emails'],
      ['CSRFToken', 'JWTSecret', 'userID', 'HTMLParser'],
    ];
    const names = [
      'APIKey', 'CSRFToken', 'JWTSecret', 'userID', 'HTMLParser', 'clientNIPs', 'userSSNs',
      'TOKENs', 'EMAILs', 'OAuthToken', 'accessToken', 'API_KEY', 'tokenize', 'myAPIKeyValue',
    ];
    for (const patterns of patternSets) {
      const old = (name: string): boolean => {
        const single = patterns.filter((p) => legacy(p).length <= 1).map(compact);
        const multi = patterns.filter((p) => legacy(p).length > 1).map(compact);
        return single.some((p) => legacy(name).includes(p)) || multi.some((p) => compact(name).includes(p));
      };
      const now = makeNameMatcher(patterns);
      for (const name of names) {
        if (old(name)) {
          expect(now(name), `${name} with ${patterns.join(',')}`).toBe(true);
        }
      }
    }
  });

  it('classifies a custom acronym-shaped pattern by its plain segments, so it does not widen', () => {
    const matches = makeNameMatcher(['IDToken']);
    expect(matches('IDToken')).toBe(true);
    expect(matches('validToken')).toBe(false);
    expect(matches('androidToken')).toBe(false);
    expect(matches('idToken')).toBe(false);
  });

  it('strips es only after s, x, z, ch and sh', () => {
    const matches = makeNameMatcher(['pin', 'cod', 'secret', 'box', 'match'], { matchPlurals: true });
    expect(matches('pines')).toBe(false);
    expect(matches('codes')).toBe(false);
    expect(matches('secretes')).toBe(false);
    expect(matches('pins')).toBe(true);
    expect(matches('boxes')).toBe(true);
    expect(matches('matches')).toBe(true);
  });

  describe('with matchPlurals', () => {
    const matches = makeNameMatcher(['password', 'email', 'address', 'policy', 'secret'], {
      matchPlurals: true,
    });

    it.each([
      'passwords', 'authEmails', 'addresses', 'policies', 'SECRETS', 'password', 'secret', 'userEmails',
    ])(
      'matches %s',
      (name) => {
        expect(matches(name)).toBe(true);
      },
    );

    it.each(['secretary', 'secretaries', 'secretes', 'passwordless', 'emailing', 'addressing', 'polices'])(
      'does not match %s',
      (name) => {
        expect(matches(name)).toBe(false);
      },
    );
  });
});
