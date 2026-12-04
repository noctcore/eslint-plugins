import { ruleTester } from '@noctcore/eslint-test-utils';

import { noTimingUnsafeCompareRule } from '../../src/rules/no-timing-unsafe-compare';

const TS = 'webhook.ts';

ruleTester.run('no-timing-unsafe-compare', noTimingUnsafeCompareRule, {
  valid: [
    // The fix: a constant-time comparison.
    {
      code: `const expected = createHmac('sha256', key).update(body).digest();
const given = Buffer.from(signature, 'hex');
if (expected.length !== given.length || !timingSafeEqual(expected, given)) throw new Error();`,
      filename: TS,
    },
    // Unkeyed hashes are not secrets: ETags, cache keys, integrity checks.
    { code: `if (createHash('sha256').update(body).digest('hex') === etag) {}`, filename: TS },
    { code: `const key = crypto.createHash('md5').update(url).digest('hex'); if (cache.key === key) {}`, filename: TS },
    // A secret against a static value: nothing forged to measure.
    { code: `if (createHmac('sha1', k).digest('hex') === undefined) {}`, filename: TS },
    { code: `if (createHmac('sha256', k).update(b).digest('hex') !== '') {}`, filename: TS },
    { code: `if (createHmac('sha256', k).digest('hex') == null) {}`, filename: TS },
    { code: 'if (createHmac(`sha256`, k).digest(`hex`) === `abc`) {}', filename: TS },
    // Double HMAC: both sides secret is the documented mitigation.
    {
      code: `const a = createHmac('sha256', k).update(x).digest('hex');
const b = createHmac('sha256', k).update(y).digest('hex');
if (a === b) {}`,
      filename: TS,
    },
    // The length guard itself.
    { code: `const d = createHmac('sha256', k).digest(); if (d.length !== sig.length) {}`, filename: TS },
    // Name-based guessing is not provenance.
    { code: `if (token === providedToken) {}`, filename: TS },
    { code: `if (password === undefined) {}`, filename: TS },
    { code: `if (signature === expectedSignature) {}`, filename: TS },
    // `.digest` on something that is not an HMAC chain.
    { code: `if (report.digest() === other) {}`, filename: TS },
    { code: `if (hasher.update(a).digest('hex') === b) {}`, filename: TS },
    // A `let` can be reassigned: not proof.
    { code: `let h = createHmac('sha256', k); if (h.digest('hex') === sig) {}`, filename: TS },
    // `sign` on something that is not Web Crypto.
    { code: `if (jwt.sign(payload, key) === token) {}`, filename: TS },
    // `.equals` between two secrets, and on non-secrets.
    {
      code: `const a = createHmac('sha256', k).update(x).digest();
const b = createHmac('sha256', k).update(y).digest();
a.equals(b);`,
      filename: TS,
    },
    { code: `a.equals(b);`, filename: TS },
    // Configured sources only match what they name.
    {
      code: `if (process.env.API_KEY === undefined) {}`,
      filename: TS,
      options: [{ secretSources: ['process.env.API_KEY'] }],
    },
    {
      code: `if (process.env.NODE_ENV === mode) {}`,
      filename: TS,
      options: [{ secretSources: ['process.env.API_KEY'] }],
    },
    // Other operators.
    { code: `if (createHmac('sha256', k).digest().length > n) {}`, filename: TS },
  ],
  invalid: [
    // The webhook signature check, inline.
    {
      code: `if (createHmac('sha256', secret).update(body).digest('hex') !== signature) throw new Error();`,
      filename: TS,
      errors: [{ messageId: 'timingUnsafeCompare', data: { operator: '!==' } }],
    },
    // Through `crypto.` and a const.
    {
      code: `const expected = crypto.createHmac('sha256', secret).update(raw).digest('base64');
return expected === req.headers['x-signature'];`,
      filename: TS,
      errors: [{ messageId: 'timingUnsafeCompare', data: { operator: '===' } }],
    },
    // A const HMAC object fed by statements.
    {
      code: `const hmac = createHmac('sha256', secret);
hmac.update(body);
return signature == hmac.digest('hex');`,
      filename: TS,
      errors: [{ messageId: 'timingUnsafeCompare', data: { operator: '==' } }],
    },
    // Re-encoded.
    {
      code: `const mac = createHmac('sha1', k).update(b).digest(); if (mac.toString('hex') != sig) {}`,
      filename: TS,
      errors: [{ messageId: 'timingUnsafeCompare', data: { operator: '!=' } }],
    },
    {
      code: `if (createHmac('sha1', k).digest('hex').toLowerCase() === header.toLowerCase()) {}`,
      filename: TS,
      errors: [{ messageId: 'timingUnsafeCompare' }],
    },
    // Web Crypto.
    {
      code: `const sig = await crypto.subtle.sign('HMAC', key, data);
if (Buffer.from(sig).toString('hex') === provided) {}`,
      filename: TS,
      errors: [{ messageId: 'timingUnsafeCompare' }],
    },
    // Buffer#equals is not constant-time either.
    {
      code: `const expected = createHmac('sha256', k).update(b).digest(); if (!expected.equals(Buffer.from(sig, 'hex'))) {}`,
      filename: TS,
      errors: [{ messageId: 'timingUnsafeCompare', data: { operator: '.equals()' } }],
    },
    {
      code: `if (given.equals(new Uint8Array(await subtle.sign('HMAC', key, data)))) {}`,
      filename: TS,
      errors: [{ messageId: 'timingUnsafeCompare', data: { operator: '.equals()' } }],
    },
    // Configured secret sources.
    {
      code: `if (req.headers['x-api-key'] !== process.env.API_KEY) {}`,
      filename: TS,
      options: [{ secretSources: ['process.env.API_KEY'] }],
      errors: [{ messageId: 'timingUnsafeCompare' }],
    },
    {
      code: `if (token === getAdminToken()) {}`,
      filename: TS,
      options: [{ secretSources: ['getAdminToken()'] }],
      errors: [{ messageId: 'timingUnsafeCompare' }],
    },
  ],
});

const SERVICE = 'service.ts';
const BLIND = { bothSecret: true, secretSources: ['this.blindIndex.index()', 'existing.ssnHash'] };
const BIND = { bothSecret: true, secretSources: ['sha256Hex()', 'flow.browserBindHash'] };

// `bothSecret`: a secret compared with another secret, except the double-HMAC pattern.
ruleTester.run('no-timing-unsafe-compare (bothSecret)', noTimingUnsafeCompareRule, {
  valid: [
    // Off by default: the same shapes stay silent without the option.
    {
      code: `const ssnHash = this.blindIndex.index(input.ssn, firmId);
if (ssnHash !== existing.ssnHash) {}`,
      filename: SERVICE,
      options: [{ secretSources: ['this.blindIndex.index()', 'existing.ssnHash'] }],
    },
    {
      code: `if (sha256Hex(cookie) !== flow.browserBindHash) {}`,
      filename: SERVICE,
      options: [{ bothSecret: false, secretSources: ['sha256Hex()', 'flow.browserBindHash'] }],
    },
    // Double HMAC: both sides minted here, under the same key, in the same function.
    {
      code: `function verify(expected: string, given: string) {
  const k = randomBytes(32);
  const a = createHmac('sha256', k).update(expected).digest('hex');
  const b = createHmac('sha256', k).update(given).digest('hex');
  return a === b;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
    },
    {
      code: `const k = randomBytes(32);
if (crypto.createHmac('sha256', k).update(x).digest().equals(crypto.createHmac('sha256', k).update(y).digest())) {}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
    },
    // A proven key: one const binding, or the same expression over settled bindings.
    {
      code: `const config = loadConfig();
function f(a: string, b: string) {
  const x = createHmac('sha256', config.macKey).update(a).digest('hex');
  const y = createHmac('sha256', config.macKey).update(b).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
    },
    {
      code: `const SECRET = process.env.MAC_SECRET!;
function f(a: string, b: string) {
  const key = \`\${SECRET}:compare\`;
  const x = createHmac('sha256', key).update(a).digest('hex');
  const y = createHmac('sha256', key).update(b).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
    },
    // A global or module receiver is not data: these keys are still proven.
    {
      code: `import crypto from 'node:crypto';
function f(stored: string, token: string) {
  const key = crypto.randomBytes(32);
  const salted = Buffer.from(process.env.MAC_SECRET!.trim());
  const x = createHmac('sha256', key).update(stored).digest('hex');
  const y = createHmac('sha256', key).update(token).digest('hex');
  return x === y && createHmac('sha256', salted).update(stored).digest('hex') === createHmac('sha256', salted).update(token).digest('hex');
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
    },
    // Reading calls do not change a key source; a string read from process.env does not write it.
    {
      code: `import { randomBytes } from 'node:crypto';
const K = randomBytes(32);
console.log(K.length);
console.debug(K);
function f(stored: string, token: string) {
  const x = createHmac('sha256', K).update(stored).digest('hex');
  const y = createHmac('sha256', K).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
    },
    {
      code: `import { loadConfig } from './config';
const cfg = loadConfig();
Object.freeze(cfg);
if (!Object.isFrozen(cfg.mac)) throw new Error('not frozen');
function f(stored: string, token: string) {
  const x = createHmac('sha256', cfg.mac.key).update(stored).digest('hex');
  const y = createHmac('sha256', cfg.mac.key).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
    },
    {
      code: `connect(process.env.DATABASE_URL);
function f(stored: string, token: string) {
  const x = createHmac('sha256', process.env.MAC!).update(stored).digest('hex');
  const y = createHmac('sha256', process.env.MAC!).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
    },
    // Reads through global. and keys named like globals do not write them.
    {
      code: `const settings = { process: 'worker', env: 'prod' };
connect(global.process.env.URL, settings);
function f(stored: string, token: string) {
  const x = createHmac('sha256', process.env.MAC!).update(stored).digest('hex');
  const y = createHmac('sha256', process.env.MAC!).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
    },
    // A runtime-keyed read of process.env is not a write.
    {
      code: `export function read(name: string) { return process.env[name] ?? ''; }
function f(stored: string, token: string) {
  const x = createHmac('sha256', process.env.MAC!).update(stored).digest('hex');
  const y = createHmac('sha256', process.env.MAC!).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
    },
    // The fix for the hit shapes.
    {
      code: `const ssnHash = this.blindIndex.index(input.ssn, firmId);
if (!this.blindIndex.matches(ssnHash, existing.ssnHash)) {}`,
      filename: SERVICE,
      options: [BLIND],
    },
    // Still silent on static values and lengths.
    { code: `if (sha256Hex(cookie) !== undefined) {}`, filename: SERVICE, options: [BIND] },
    { code: `if (sha256Hex(cookie).length !== flow.browserBindHash.length) {}`, filename: SERVICE, options: [BIND] },
  ],
  invalid: [
    // A blind index computed now against the stored one.
    {
      code: `const ssnHash = this.blindIndex.index(input.ssn, firmId);
if (ssnHash !== existing.ssnHash) {}`,
      filename: SERVICE,
      options: [BLIND],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret', data: { operator: '!==' } }],
    },
    // A browser-bind hash against the stored hash.
    {
      code: `if (cookie === undefined || sha256Hex(cookie) !== flow.browserBindHash) {}`,
      filename: SERVICE,
      options: [BIND],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret', data: { operator: '!==' } }],
    },
    // An HMAC digest against a stored secret is not a double HMAC.
    {
      code: `const index = createHmac('sha256', key).update(ssn).digest('hex');
if (index === existing.ssnHash) {}`,
      filename: SERVICE,
      options: [BLIND],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret', data: { operator: '===' } }],
    },
    // Two HMACs under different keys: neither side is a fresh per-comparison MAC.
    {
      code: `const a = createHmac('sha256', keyA).update(x).digest('hex');
const b = createHmac('sha256', keyB).update(y).digest('hex');
if (a === b) {}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    // Same key text, but minted in different functions.
    {
      code: `const a = createHmac('sha256', key).update(x).digest('hex');
function check(y: string) {
  return a === createHmac('sha256', key).update(y).digest('hex');
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    // The key must be proven the same value, not just the same text.
    {
      code: `function f(key: Buffer, other: Buffer) {
  const x = createHmac('sha256', key).update(a).digest('hex');
  {
    const key = other;
    const y = createHmac('sha256', key).update(b).digest('hex');
    return x === y;
  }
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `function f() {
  let key = k1;
  const x = createHmac('sha256', key).update(a).digest('hex');
  key = k2;
  const y = createHmac('sha256', key).update(b).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `function f() {
  const x = createHmac('sha256', randomBytes(32)).update(a).digest('hex');
  const y = createHmac('sha256', randomBytes(32)).update(b).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `function f(req: Request) {
  const x = createHmac('sha256', req.body.key).update(a).digest('hex');
  const y = createHmac('sha256', req.body.key).update(b).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `function f(ctx: Context) {
  const key = ctx.request.query.k;
  const x = createHmac('sha256', key).update(a).digest('hex');
  const y = createHmac('sha256', key).update(b).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    // Keys the caller could influence: parameters, request reads, anything built from them.
    {
      code: `function f(req: Request, stored: string, token: string) {
  const k = req.body.key;
  const x = createHmac('sha256', \`\${k}\`).update(stored).digest('hex');
  const y = createHmac('sha256', \`\${k}\`).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `function f(req: Request, stored: string, token: string) {
  const k = req.body.key;
  const x = createHmac('sha256', k + '').update(stored).digest('hex');
  const y = createHmac('sha256', k + '').update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `const h = (r, s) => {
  const k = r.body.k;
  const x = createHmac('sha256', \`\${k}\`).update(stored).digest('hex');
  const y = createHmac('sha256', \`\${k}\`).update(token).digest('hex');
  return x === y;
};`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `function f(dto: KeyDto, stored: string, token: string) {
  const x = createHmac('sha256', dto.key).update(stored).digest('hex');
  const y = createHmac('sha256', dto.key).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `function f(dto: KeyDto, stored: string, token: string) {
  const key = Buffer.from(dto.key);
  const x = createHmac('sha256', key).update(stored).digest('hex');
  const y = createHmac('sha256', key).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `function f(req: Request, stored: string, token: string) {
  const key = deriveKey(req);
  const x = createHmac('sha256', key).update(stored).digest('hex');
  const y = createHmac('sha256', key).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `function f(clientKey: string, stored: string, token: string) {
  const key = Buffer.from(clientKey);
  const x = createHmac('sha256', key).update(stored).digest('hex');
  const y = createHmac('sha256', key).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `function f(clientKey: string, stored: string, token: string) {
  const x = createHmac('sha256', \`\${clientKey}\`).update(stored).digest('hex');
  const y = createHmac('sha256', \`\${clientKey}\`).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `function f(opts: { key: string }, stored: string, token: string) {
  const x = createHmac('sha256', opts.key).update(stored).digest('hex');
  const y = createHmac('sha256', opts.key).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `function f(clientKey: string, stored: string, token: string) {
  const x = createHmac('sha256', clientKey + '').update(stored).digest('hex');
  const y = createHmac('sha256', clientKey + '').update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `function f(context: Context, stored: string, token: string) {
  const k = context.request.query.k;
  const x = createHmac('sha256', \`\${k}\`).update(stored).digest('hex');
  const y = createHmac('sha256', \`\${k}\`).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `function f(key: Buffer, stored: string, token: string) {
  const x = createHmac('sha256', key).update(stored).digest('hex');
  const y = createHmac('sha256', key).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `const SECRET = process.env.MAC_SECRET!;
function f(t: string, stored: string, token: string) {
  const x = createHmac('sha256', \`\${t}:\${SECRET}\`).update(stored).digest('hex');
  const y = createHmac('sha256', \`\${t}:\${SECRET}\`).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    // Call receivers are part of the value; contents that change are not proven.
    {
      code: `function f(clientKey: string, stored: string, token: string) {
  const key = clientKey.trim();
  const x = createHmac('sha256', key).update(stored).digest('hex');
  const y = createHmac('sha256', key).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `function f(input: { getKey(): string }, stored: string, token: string) {
  const key = input.getKey();
  const x = createHmac('sha256', key).update(stored).digest('hex');
  const y = createHmac('sha256', key).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `function f(dto: KeyDto, stored: string, token: string) {
  const key = dto.key.toString();
  const x = createHmac('sha256', key).update(stored).digest('hex');
  const y = createHmac('sha256', key).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `function f(clientKey: string, stored: string, token: string) {
  const key = Buffer.from(clientKey.slice(0));
  const x = createHmac('sha256', key).update(stored).digest('hex');
  const y = createHmac('sha256', key).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `const keys: string[] = [];
export function onReq(req: Request) { keys.push(req.body.key); }
function f(stored: string, token: string) {
  const x = createHmac('sha256', keys[0]).update(stored).digest('hex');
  const y = createHmac('sha256', keys[0]).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `const cfg = loadConfig();
export function onReq(req: Request) { Object.assign(cfg, req.body); }
function f(stored: string, token: string) {
  const x = createHmac('sha256', cfg.macKey).update(stored).digest('hex');
  const y = createHmac('sha256', cfg.macKey).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `const box: string[] = [];
export function onReq(req: Request) { box[0] = req.body.key; }
function f(stored: string, token: string) {
  const key = Buffer.from(box[0]);
  const x = createHmac('sha256', key).update(stored).digest('hex');
  const y = createHmac('sha256', key).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `let lastBody = '';
export function onReq(raw: string) { lastBody = raw; }
function getKey() { return JSON.parse(lastBody).key; }
function f(stored: string, token: string) {
  const key = getKey();
  const x = createHmac('sha256', key).update(stored).digest('hex');
  const y = createHmac('sha256', key).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    // A member chain that escapes or is handed to a changing call; a global this file writes.
    {
      code: `import { loadConfig } from './config';
const cfg = loadConfig();
export function onReq(req: Request) { Object.assign(cfg.mac, req.body); }
function f(stored: string, token: string) {
  const x = createHmac('sha256', cfg.mac.key).update(stored).digest('hex');
  const y = createHmac('sha256', cfg.mac.key).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `import { loadConfig } from './config';
const cfg = loadConfig();
export function onReq(req: Request) { req.body.buf.copy(cfg.mac.key); }
function f(stored: string, token: string) {
  const x = createHmac('sha256', cfg.mac.key).update(stored).digest('hex');
  const y = createHmac('sha256', cfg.mac.key).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `import { loadConfig } from './config';
const cfg = loadConfig();
export function onReq(req: Request) { const inner = cfg.mac; inner.key = req.body.key; }
function f(stored: string, token: string) {
  const x = createHmac('sha256', cfg.mac.key).update(stored).digest('hex');
  const y = createHmac('sha256', cfg.mac.key).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `import { loadConfig } from './config';
const cfg = loadConfig();
function mac() { return cfg.mac; }
export function onReq(req: Request) { mac().key = req.body.key; }
function f(stored: string, token: string) {
  const x = createHmac('sha256', cfg.mac.key).update(stored).digest('hex');
  const y = createHmac('sha256', cfg.mac.key).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `export function onReq(req: Request) { process.env.MAC = req.body.key; }
function f(stored: string, token: string) {
  const x = createHmac('sha256', process.env.MAC!).update(stored).digest('hex');
  const y = createHmac('sha256', process.env.MAC!).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `export function onReq(req: Request) { Object.assign(process.env, req.body); }
function f(stored: string, token: string) {
  const x = createHmac('sha256', process.env.MAC!).update(stored).digest('hex');
  const y = createHmac('sha256', process.env.MAC!).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    // process.env or the global object aliased, or reached through global.
    {
      code: `const vars = process.env;
export function onReq(req: Request) { vars.MAC = req.body.key; }
function f(stored: string, token: string) {
  const x = createHmac('sha256', process.env.MAC!).update(stored).digest('hex');
  const y = createHmac('sha256', process.env.MAC!).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `export function onReq(req: Request) { Object.assign(global.process.env, req.body); }
function f(stored: string, token: string) {
  const x = createHmac('sha256', process.env.MAC!).update(stored).digest('hex');
  const y = createHmac('sha256', process.env.MAC!).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `export function onReq(req: Request) { globalThis.process.env.MAC = req.body.key; }
function f(stored: string, token: string) {
  const x = createHmac('sha256', process.env.MAC!).update(stored).digest('hex');
  const y = createHmac('sha256', process.env.MAC!).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `const g = globalThis;
export function onReq(req: Request) { g.SECRET = req.body.key; }
function f(stored: string, token: string) {
  const x = createHmac('sha256', SECRET).update(stored).digest('hex');
  const y = createHmac('sha256', SECRET).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    // Bracketed and runtime keys on process.env; request members on any object.
    {
      code: `export function onReq(req: Request) { process.env['MAC'] = req.body.key; }
function f(stored: string, token: string) {
  const x = createHmac('sha256', process.env.MAC!).update(stored).digest('hex');
  const y = createHmac('sha256', process.env.MAC!).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `export function load(pairs: [string, string][]) { for (const [k, v] of pairs) { process.env[k] = v; } }
function f(stored: string, token: string) {
  const x = createHmac('sha256', process.env.MAC!).update(stored).digest('hex');
  const y = createHmac('sha256', process.env.MAC!).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `export function onReq(req: Request) { process.env[req.body.k] = req.body.v; }
function f(stored: string, token: string) {
  const x = createHmac('sha256', process.env.MAC!).update(stored).digest('hex');
  const y = createHmac('sha256', process.env.MAC!).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `export function onReq(req: Request) { delete process.env[req.body.k]; }
function f(stored: string, token: string) {
  const x = createHmac('sha256', process.env.MAC!).update(stored).digest('hex');
  const y = createHmac('sha256', process.env.MAC!).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `const v = globalThis['process'].env;
export function onReq(req: Request) { v.MAC = req.body.key; }
function f(stored: string, token: string) {
  const x = createHmac('sha256', process.env.MAC!).update(stored).digest('hex');
  const y = createHmac('sha256', process.env.MAC!).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `export function onReq(req: Request) { globalThis['process'].env.MAC = req.body.key; }
function f(stored: string, token: string) {
  const x = createHmac('sha256', process.env.MAC!).update(stored).digest('hex');
  const y = createHmac('sha256', process.env.MAC!).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `function f(stored: string, token: string) {
  const x = createHmac('sha256', globalThis.lastRequest.body.key).update(stored).digest('hex');
  const y = createHmac('sha256', globalThis.lastRequest.body.key).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `function f(stored: string, token: string) {
  const x = createHmac('sha256', globalThis.session.cookies.mac).update(stored).digest('hex');
  const y = createHmac('sha256', globalThis.session.cookies.mac).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    {
      code: `const v = process['e' + 'nv'];
export function onReq(req: Request) { v.MAC = req.body.key; }
function f(stored: string, token: string) {
  const x = createHmac('sha256', process.env.MAC!).update(stored).digest('hex');
  const y = createHmac('sha256', process.env.MAC!).update(token).digest('hex');
  return x === y;
}`,
      filename: SERVICE,
      options: [{ bothSecret: true }],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret' }],
    },
    // Two configured sources through Buffer#equals.
    {
      code: `if (Buffer.from(sha256Hex(cookie)).equals(Buffer.from(flow.browserBindHash))) {}`,
      filename: SERVICE,
      options: [BIND],
      errors: [{ messageId: 'timingUnsafeCompareBothSecret', data: { operator: '.equals()' } }],
    },
  ],
});

// A `with` object may stand in for any name its body reads that is declared
// outside the body, so a proof cannot rely on what that binding holds (#403).
const WITH_SCRIPT = { filename: 'handler.js', languageOptions: { parserOptions: { sourceType: 'script' } } } as const;
ruleTester.run("no-timing-unsafe-compare: a value read inside a with body", noTimingUnsafeCompareRule, {
  valid: [
    // A key const declared inside the body is read as written.
    { code: "const { createHmac } = require('crypto'); function f(req, stored) { with (req.query) { const KEY = 'k'; const a = createHmac('sha256', KEY).update('x').digest('hex'); const b = createHmac('sha256', KEY).update(stored).digest('hex'); return a === b; } }", ...WITH_SCRIPT, options: [{ bothSecret: true }] },
  ],
  invalid: [
    // A const key.
    { code: "const { createHmac } = require('crypto'); function f(req, stored) { const KEY = 'k'; with (req.query) { const a = createHmac('sha256', KEY).update('x').digest('hex'); const b = createHmac('sha256', KEY).update(stored).digest('hex'); return a === b; } }", ...WITH_SCRIPT, options: [{ bothSecret: true }], errors: [{ messageId: 'timingUnsafeCompareBothSecret' }] },
    // A global key.
    { code: "const { createHmac } = require('crypto'); function f(req, stored) { with (req.query) { const a = createHmac('sha256', KEY).update('x').digest('hex'); const b = createHmac('sha256', KEY).update(stored).digest('hex'); return a === b; } }", ...WITH_SCRIPT, options: [{ bothSecret: true }], errors: [{ messageId: 'timingUnsafeCompareBothSecret' }] },
    // A secret read inside the body is still reported.
    { code: "const { createHmac } = require('crypto'); function f(req, k, b) { const expected = createHmac('sha256', k).update(b).digest('hex'); with (req.query) { return expected === sig; } }", ...WITH_SCRIPT, errors: [{ messageId: 'timingUnsafeCompare' }] },
  ],
});
