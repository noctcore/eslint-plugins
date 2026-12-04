import { ruleTester } from '@noctcore/eslint-test-utils';

import { noInsecureRandomInSecurityContextRule } from '../../src/rules/no-insecure-random-in-security-context';

const TS = 'src/util.ts';

ruleTester.run('no-insecure-random-in-security-context', noInsecureRandomInSecurityContextRule, {
  valid: [
    // The fix: a CSPRNG.
    { code: `function generateToken() { return randomBytes(32).toString('hex'); }`, filename: TS },
    { code: `const resetToken = crypto.randomUUID();`, filename: TS },
    // Math.random where nothing is named like a secret.
    { code: `const jitter = Math.random() * 100;`, filename: TS },
    { code: `function shuffle(items: string[]) { return items.sort(() => Math.random() - 0.5); }`, filename: TS },
    // Segment-aware: `monkey`, `keyboard`, `tokenizer`, `passwordless` hold the letters, not the word.
    { code: `const monkey = Math.random();`, filename: TS },
    { code: `function keyboardDelay() { return Math.random() * 50; }`, filename: TS },
    { code: `const tokenizerSeed = Math.random();`, filename: TS },
    { code: `const turkey = { weight: Math.random() };`, filename: TS },
    { code: `const x = Math.random();`, filename: 'src/monkey-patch.ts' },
    // allowIn skips files.
    { code: `const sessionToken = Math.random().toString(36);`, filename: 'src/demo/seed.ts', options: [{ allowIn: ['**/demo/**'] }] },
    // Configured names replace the defaults.
    { code: `const apiKey = Math.random();`, filename: TS, options: [{ names: ['token'] }] },
    // Not Math.random.
    { code: `const token = random();`, filename: TS },
    { code: `const token = rng.random();`, filename: TS },
    { code: `let r = Math.random; r = secure; const token = r();`, filename: TS },
    { code: `const { random } = rng; const token = random();`, filename: TS },
  ],
  invalid: [
    {
      code: `function generateToken() { return Math.random().toString(36).slice(2); }`,
      filename: TS,
      errors: [{ messageId: 'insecureRandom', data: { where: 'the function `generateToken`' } }],
    },
    {
      code: `const resetToken = Math.random().toString(36).slice(2);`,
      filename: TS,
      errors: [{ messageId: 'insecureRandom', data: { where: 'the binding `resetToken`' } }],
    },
    { code: `const apiKey = String(Math.random());`, filename: TS, errors: [{ messageId: 'insecureRandom' }] },
    { code: `const API_KEY = Math.random();`, filename: TS, errors: [{ messageId: 'insecureRandom' }] },
    { code: `user.passwordSalt = Math.random().toString(16);`, filename: TS, errors: [{ messageId: 'insecureRandom' }] },
    { code: `const invite = { nonce: Math.floor(Math.random() * 1e9) };`, filename: TS, errors: [{ messageId: 'insecureRandom' }] },
    {
      code: `class Otp { private makeOtpCode() { return Math.floor(Math.random() * 1e6); } }`,
      filename: TS,
      errors: [{ messageId: 'insecureRandom' }],
    },
    { code: `const issue = () => { const value = Math.random(); return value; }; export const secrets = { issue };`, filename: 'src/secrets.ts', errors: [{ messageId: 'insecureRandom', data: { where: 'the file `secrets.ts`' } }] },
    { code: `const createSessionTokens = () => Math['random']();`, filename: TS, errors: [{ messageId: 'insecureRandom' }] },
    {
      code: `const value = Math.random();`,
      filename: 'src/auth/token.service.ts',
      errors: [{ messageId: 'insecureRandom', data: { where: 'the file `token.service.ts`' } }],
    },
    // Aliases of Math.random.
    { code: `const r = Math.random; const resetToken = r();`, filename: TS, errors: [{ messageId: 'insecureRandom' }] },
    { code: `const { random } = Math; const resetToken = random();`, filename: TS, errors: [{ messageId: 'insecureRandom' }] },
    { code: `const resetToken = globalThis.Math.random();`, filename: TS, errors: [{ messageId: 'insecureRandom' }] },
    // Multi-word configured names match consecutive segments.
    {
      code: `const inviteCode = Math.random();`,
      filename: TS,
      options: [{ names: ['inviteCode'] }],
      errors: [{ messageId: 'insecureRandom' }],
    },
  ],
});
