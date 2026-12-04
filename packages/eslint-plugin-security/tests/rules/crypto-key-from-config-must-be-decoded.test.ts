import { ruleTester } from '@noctcore/eslint-test-utils';

import { cryptoKeyFromConfigMustBeDecodedRule } from '../../src/rules/crypto-key-from-config-must-be-decoded';

const TS = 'seal.resolver.ts';

ruleTester.run('crypto-key-from-config-must-be-decoded', cryptoKeyFromConfigMustBeDecodedRule, {
  valid: [
    // Decoded from base64 / hex / base64url.
    { code: `createHmac('sha256', Buffer.from(this.configService.getOrThrow('ENCRYPTION_KEY'), 'base64'));`, filename: TS },
    { code: `const key = Buffer.from(process.env.MAC_KEY!, 'hex'); createHmac('sha256', key);`, filename: TS },
    { code: `createCipheriv('aes-256-gcm', Buffer.from(this.config.get('KEY'), 'base64url'), iv);`, filename: TS },
    // A Map parameter named \`config\` is not a config getter by default.
    { code: `function f(config: Map<string, string>) { return createHmac('sha256', config.get('k')!); }`, filename: TS },
    // Destructured, then decoded.
    { code: `const { KEY } = process.env; createHmac('sha256', Buffer.from(KEY!, 'base64'));`, filename: TS },
    { code: `const { KEY } = settings; createHmac('sha256', KEY);`, filename: TS },
    // Derived: HKDF, scrypt, PBKDF2.
    {
      code: `const master = this.configService.getOrThrow<string>('ENCRYPTION_KEY');
const subkey = Buffer.from(hkdfSync('sha256', Buffer.from(master, 'base64'), salt, 'mac', 32));
createHmac('sha256', subkey).update(label).digest('hex');`,
      filename: TS,
    },
    { code: `createHmac('sha256', crypto.hkdfSync('sha256', process.env.ROOT_KEY!, salt, 'mac', 32));`, filename: TS },
    { code: `createCipheriv('aes-256-gcm', scryptSync(process.env.PASSPHRASE!, salt, 32), iv);`, filename: TS },
    { code: `createDecipheriv('aes-256-gcm', pbkdf2Sync(process.env.PASSPHRASE!, salt, 1e5, 32, 'sha256'), iv);`, filename: TS },
    // A project decoder, or any call that is not a raw read.
    { code: `createHmac('sha256', parseSecretKey(this.configService.getOrThrow('ENCRYPTION_KEY')));`, filename: TS },
    { code: `const key = this.encryption.deriveKey('delivery'); createHmac('sha256', key);`, filename: TS },
    // Keys from elsewhere: parameters, fields, randomBytes.
    { code: `function sign(key: Buffer, body: string) { return createHmac('sha256', key).update(body).digest(); }`, filename: TS },
    { code: `createHmac('sha256', this.macKey);`, filename: TS },
    { code: `createCipheriv('aes-256-gcm', randomBytes(32), iv);`, filename: TS },
    // Not a key position.
    { code: `createHmac(process.env.HMAC_ALG!, key);`, filename: TS },
    { code: `createCipheriv('aes-256-gcm', key, process.env.IV!);`, filename: TS },
    // A config read that is not one of the getters, or a getter on something else.
    { code: `createHmac('sha256', this.configService.has('KEY'));`, filename: TS },
    { code: `createHmac('sha256', map.get('KEY'));`, filename: TS },
    // `let` bindings are not followed.
    { code: `let key = process.env.KEY!; createHmac('sha256', key);`, filename: TS },
    // Other crypto calls.
    { code: `createHash('sha256').update(process.env.KEY!);`, filename: TS },
  ],
  invalid: [
    // The raw master key read through a const and used as an HMAC key.
    {
      code: `const master = this.configService.getOrThrow<string>('ENCRYPTION_KEY');
const deliverySecret = createHmac('sha256', master).update(label, 'utf8').digest('hex');`,
      filename: TS,
      errors: [{ messageId: 'rawConfigKey', data: { call: 'createHmac', source: "this.configService.getOrThrow<string>('ENCRYPTION_KEY')" } }],
    },
    // Inline, through `crypto.`.
    {
      code: `crypto.createHmac('sha256', process.env.WEBHOOK_SECRET!);`,
      filename: TS,
      errors: [{ messageId: 'rawConfigKey', data: { call: 'createHmac', source: 'process.env.WEBHOOK_SECRET' } }],
    },
    { code: `createCipheriv('aes-256-gcm', process.env['DATA_KEY'] as string, iv);`, filename: TS, errors: [{ messageId: 'rawConfigKey' }] },
    { code: `createDecipheriv('aes-256-gcm', configService.get('DATA_KEY'), iv);`, filename: TS, errors: [{ messageId: 'rawConfigKey' }] },
    { code: `createHmac('sha256', this.config.get('MAC_KEY') ?? '');`, filename: TS, errors: [{ messageId: 'rawConfigKey' }] },
    // Destructured from process.env or a getter result.
    {
      code: `const { KEY } = process.env; createHmac('sha256', KEY!);`,
      filename: TS,
      errors: [{ messageId: 'rawConfigKey', data: { call: 'createHmac', source: 'process.env.KEY' } }],
    },
    {
      code: `const { KEY: k } = process.env; createCipheriv('aes-256-gcm', k as string, iv);`,
      filename: TS,
      errors: [{ messageId: 'rawConfigKey', data: { call: 'createCipheriv', source: 'process.env.KEY' } }],
    },
    {
      code: `const { macKey } = this.configService.getOrThrow('crypto'); createHmac('sha256', macKey);`,
      filename: TS,
      errors: [{ messageId: 'rawConfigKey', data: { call: 'createHmac', source: "this.configService.getOrThrow('crypto').macKey" } }],
    },
    // Optional chaining and an alias of process.env.
    { code: `createHmac('sha256', process.env?.KEY ?? '');`, filename: TS, errors: [{ messageId: 'rawConfigKey' }] },
    { code: `const vars = process.env; createHmac('sha256', vars.KEY!);`, filename: TS, errors: [{ messageId: 'rawConfigKey' }] },
    // TextEncoder gives the same UTF-8 bytes of the text.
    { code: `createHmac('sha256', new TextEncoder().encode(process.env.KEY));`, filename: TS, errors: [{ messageId: 'rawConfigKey' }] },
    // Buffer.from without a decoding encoding keeps the raw string bytes.
    { code: `createHmac('sha256', Buffer.from(process.env.MAC_KEY!));`, filename: TS, errors: [{ messageId: 'rawConfigKey' }] },
    { code: `createHmac('sha256', Buffer.from(process.env.MAC_KEY!, 'utf8'));`, filename: TS, errors: [{ messageId: 'rawConfigKey' }] },
    // Configured getters replace the defaults.
    {
      code: `createHmac('sha256', this.env.secret('MAC_KEY'));`,
      filename: TS,
      options: [{ configGetters: ['env.secret'] }],
      errors: [{ messageId: 'rawConfigKey' }],
    },
  ],
});
