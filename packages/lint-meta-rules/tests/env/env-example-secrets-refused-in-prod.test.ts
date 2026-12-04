import { randomBytes } from 'node:crypto';

import { describe, expect, test } from 'bun:test';

import type { IViolation } from '@noctcore/harness';

import {
  createEnvExampleSecretsRefusedInProdRule,
  type EnvExampleSecretsRefusedInProdOptions,
  type EnvValidation,
} from '../../src/env';
import { createFakeCtx } from '../test-utils/createFakeCtx';

/** A fresh 32-byte key per run: shaped like a secret, committed nowhere. */
const HEX_KEY = randomBytes(32).toString('hex');

const BASELINE = { NODE_ENV: 'production', SESSION_SECRET: randomBytes(32).toString('hex') };

/** A schema that refuses exactly the values it is told to, optionally echoing the value. */
const refusing =
  (refused: readonly string[], echo = false) =>
  (env: Readonly<Record<string, string>>): EnvValidation => {
    for (const [key, value] of Object.entries(env)) {
      if (refused.includes(value)) return { ok: false, message: echo ? `"${key}" with value "${value}"` : `"${key}" refused` };
    }
    return { ok: true };
  };

async function run(
  files: Record<string, string>,
  options: EnvExampleSecretsRefusedInProdOptions,
): Promise<IViolation[]> {
  const rule = createEnvExampleSecretsRefusedInProdRule({ baseline: BASELINE, ...options });
  return (await rule.runAsync?.(createFakeCtx({ files }))) ?? [];
}

const messages = (violations: readonly IViolation[]): string[] => violations.map((violation) => violation.message);

describe('env-example-secrets-refused-in-prod', () => {
  test('is inert with no validator', async () => {
    const rule = createEnvExampleSecretsRefusedInProdRule({ sources: { dotenv: ['.env.example'] } });
    expect(await rule.runAsync?.(createFakeCtx({ files: { '.env.example': 'SESSION_SECRET=dev\n' } }))).toEqual([]);
  });

  test('reports a committed value the schema accepts in production, naming the key and file but never the value', async () => {
    const violations = await run(
      { '.env.example': 'APP_NAME=demo\nSESSION_SECRET=dev-session-sample\n' },
      { validate: refusing([]), sources: { dotenv: ['.env.example'] } },
    );
    expect(violations.length).toBe(1);
    expect(violations[0]).toMatchObject({ rule: 'env-example-secrets-refused-in-prod', file: '.env.example', line: 2 });
    expect(violations[0]?.message ?? '').toMatch(/accepts the SESSION_SECRET value committed in \.env\.example:2/u);
    expect(violations[0]?.message ?? '').not.toContain('dev-session-sample');
  });

  test('passes a value the schema refuses, and reports one it refuses by echoing it', async () => {
    const files = { '.env.example': 'SESSION_SECRET=dev-session-sample\n' };
    const sources = { dotenv: ['.env.example'] };
    expect(await run(files, { validate: refusing(['dev-session-sample']), sources })).toEqual([]);
    const loud = messages(await run(files, { validate: refusing(['dev-session-sample'], true), sources }));
    expect(loud.length).toBe(1);
    expect(loud[0] ?? '').toMatch(/prints that value in its message/u);
    expect(loud[0] ?? '').not.toContain('dev-session-sample');
  });

  test('validates one key at a time over the baseline, and awaits an async validator', async () => {
    const seen: Record<string, string>[] = [];
    const validate = async (env: Readonly<Record<string, string>>): Promise<EnvValidation> => {
      seen.push({ ...env });
      await Promise.resolve();
      return env['API_TOKEN'] === 'sample-token' ? { ok: false } : { ok: true };
    };
    const violations = await run(
      { '.env.example': 'API_TOKEN=sample-token\nSESSION_SECRET=sample-session\n' },
      { validate, sources: { dotenv: ['.env.example'] } },
    );
    expect(messages(violations)).toEqual([expect.stringMatching(/the SESSION_SECRET value/u)]);
    // The baseline alone, then each key over it.
    expect(seen).toEqual([
      BASELINE,
      { ...BASELINE, API_TOKEN: 'sample-token' },
      { ...BASELINE, SESSION_SECRET: 'sample-session' },
    ]);
  });

  test('fails closed when the baseline itself is refused, without echoing the message', async () => {
    const violations = await run(
      { '.env.example': 'SESSION_SECRET=x\n' },
      { validate: () => ({ ok: false, message: `bad ${BASELINE.SESSION_SECRET}` }), sources: { dotenv: ['.env.example'] } },
    );
    expect(messages(violations)).toEqual([expect.stringMatching(/the production baseline is refused/iu)]);
    expect(violations[0]?.message ?? '').not.toContain(BASELINE.SESSION_SECRET);
  });

  test('reads workflow and fixture assignments, skipping expressions', async () => {
    const workflow = [
      'env:',
      `  ENCRYPTION_KEY: ${HEX_KEY}`,
      "  SESSION_SECRET: 'quoted-sample-value',",
      '  SIGNING_KEY: ${{ secrets.SIGNING }}',
      '  ENCRYPTION_KEY: randomBytes(32).toString()',
    ].join('\n');
    const violations = await run(
      { '.github/workflows/ci.yml': workflow },
      { validate: refusing([]), sources: { assignments: ['.github/workflows/*.yml'] } },
    );
    expect(violations.map((violation) => [violation.line, /the (\w+) value/u.exec(violation.message)?.[1]])).toEqual([
      [2, 'ENCRYPTION_KEY'],
      [3, 'SESSION_SECRET'],
    ]);
  });

  test('offers every key-shaped run of a keyRuns file to every key slot, regex escapes included', async () => {
    const base64Key = Buffer.from(HEX_KEY, 'hex').toString('base64');
    const second = randomBytes(32).toString('hex');
    const files = {
      'src/crypto.spec.ts': `const A = '${HEX_KEY}';\nexpect(k).toBe("${base64Key}");\nconst longer = '${second}ab';\nconst short = 'abc123';\n`,
      '.gitleaks.toml': `regexes = [\n  '''\\b${second}\\b''',\n]\n`,
    };
    const violations = await run(files, {
      validate: refusing([]),
      sources: { keyRuns: ['src/**/*.spec.ts', '.gitleaks.toml'] },
      keySlots: ['ENCRYPTION_KEY', 'SIGNING_KEY'],
    });
    // Two runs in the spec (the longer hex run is not a key) and one in the allowlist, each in two slots.
    expect(violations.map((violation) => `${violation.file}:${String(violation.line)}`)).toEqual([
      '.gitleaks.toml:2',
      '.gitleaks.toml:2',
      'src/crypto.spec.ts:1',
      'src/crypto.spec.ts:1',
      'src/crypto.spec.ts:2',
      'src/crypto.spec.ts:2',
    ]);
  });

  test('skips blanks, non-secret names, keys outside schemaKeys, and waived keys', async () => {
    const violations = await run(
      { '.env.example': 'SESSION_SECRET=\nAPP_NAME=demo\nPOSTGRES_PASSWORD=pw\nOAUTH_ALLOW_SIGNUP=true\n' },
      {
        validate: refusing([]),
        sources: { dotenv: ['.env.example'] },
        schemaKeys: ['SESSION_SECRET', 'OAUTH_ALLOW_SIGNUP'],
        waivers: { OAUTH_ALLOW_SIGNUP: 'a boolean switch whose name contains AUTH, not a secret' },
      },
    );
    expect(violations).toEqual([]);
  });

  test('takes another secret name pattern', async () => {
    const files = { '.env.example': 'DB_CREDENTIAL=sample\nSESSION_SECRET=sample\n' };
    const violations = await run(files, {
      validate: refusing([]),
      sources: { dotenv: ['.env.example'] },
      secretKeyPattern: 'CREDENTIAL$',
    });
    expect(messages(violations)).toEqual([expect.stringMatching(/the DB_CREDENTIAL value/u)]);
  });

  test('reports a stale waiver, and one with no reason', async () => {
    const violations = await run(
      { '.env.example': 'OAUTH_ALLOW_SIGNUP=true\n' },
      {
        validate: refusing([]),
        sources: { dotenv: ['.env.example'] },
        waivers: { OAUTH_ALLOW_SIGNUP: ' ', PUBLIC_SITE_KEY: 'a public site key, shown to every browser' },
      },
    );
    expect(messages(violations)).toEqual([
      expect.stringMatching(/waiver for OAUTH_ALLOW_SIGNUP gives no reason/u),
      expect.stringMatching(/waives PUBLIC_SITE_KEY, but no committed PUBLIC_SITE_KEY value is left/u),
    ]);
  });

  test('checks each key and value once, however many files commit it', async () => {
    const files = { '.env.example': 'SESSION_SECRET=same\n', '.env.staging.example': 'SESSION_SECRET=same\n' };
    const violations = await run(files, { validate: refusing([]), sources: { dotenv: ['.env*.example'] } });
    expect(violations.length).toBe(1);
  });

  test('a validator that throws is a finding, not a crash, and its error is not echoed', async () => {
    const violations = await run(
      { '.env.example': 'SESSION_SECRET=boom-sample\n' },
      {
        validate: (env) => {
          if (env['SESSION_SECRET'] === 'boom-sample') throw new Error('boom-sample');
          return { ok: true };
        },
        sources: { dotenv: ['.env.example'] },
      },
    );
    expect(messages(violations)).toEqual([expect.stringMatching(/the validator threw on the SESSION_SECRET value/iu)]);
    expect(violations[0]?.message ?? '').not.toContain('boom-sample');
  });

  test('reads dotenv lines as dotenv does: spaces around =, export, quotes and trailing comments', async () => {
    const lines = [
      'API_TOKEN = spaced-sample',
      'export SESSION_SECRET="double-sample" # a note',
      "SIGNING_KEY='single-sample' # another",
      'WEBHOOK_SECRET=`tick-sample`',
      'DB_PASSWORD=bare-sample # trailing',
      'CACHE_TOKEN=hash-sample#cut here',
      'ESCAPED_SECRET="quote \\" inside"',
      'NEWLINE_SECRET="line\\nbreak"',
    ];
    const tried: string[] = [];
    const validate = (candidate: Readonly<Record<string, string>>): EnvValidation => {
      for (const [key, value] of Object.entries(candidate)) {
        if ((BASELINE as Readonly<Record<string, string>>)[key] !== value) tried.push(`${key}=${value}`);
      }
      return { ok: true };
    };
    const violations = await run({ '.env.example': `${lines.join('\n')}\n` }, { validate, sources: { dotenv: ['.env.example'] } });
    expect(violations.length).toBe(8);
    expect(tried.sort()).toEqual([
      'API_TOKEN=spaced-sample',
      'CACHE_TOKEN=hash-sample',
      'DB_PASSWORD=bare-sample',
      'ESCAPED_SECRET=quote \\" inside',
      'NEWLINE_SECRET=line\nbreak',
      'SESSION_SECRET=double-sample',
      'SIGNING_KEY=single-sample',
      'WEBHOOK_SECRET=tick-sample',
    ]);
  });

  test('a quoted value with a trailing comment is unquoted before the echo check', async () => {
    const files = { '.env.example': 'JWT_KEY="quoted-secret-sample" # note\n' };
    const loud = messages(
      await run(files, { validate: refusing(['quoted-secret-sample'], true), sources: { dotenv: ['.env.example'] } }),
    );
    expect(loud).toEqual([expect.stringMatching(/prints that value in its message/u)]);
  });
});
