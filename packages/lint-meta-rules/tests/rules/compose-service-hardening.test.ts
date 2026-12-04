import { describe, expect, test } from 'bun:test';

import {
  createComposeServiceHardeningRule,
  type ComposeServiceHardeningOptions,
} from '../../src/rules/compose-service-hardening';
import { createFakeCtx } from '../test-utils/createFakeCtx';

const PROD = 'docker-compose.prod.yml';

const HARDENED_WEB = `services:
  web:
    image: web
    ports:
      - '127.0.0.1:8080:8080'
    read_only: true
    tmpfs:
      - /tmp
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
`;

const HARDENING_LINES = `    cap_drop: [ALL]
    security_opt: ['no-new-privileges:true']
`;

/** The prod file with one service whose lines are `body`. */
const prod = (body: string): Record<string, string> => ({
  [PROD]: `services:\n  web:\n    image: web\n${body}`,
});

function check(files: Record<string, string>, options: ComposeServiceHardeningOptions = {}): string[] {
  return createComposeServiceHardeningRule(options)
    .run(createFakeCtx({ files }))
    .map((violation) => {
      expect(violation.rule).toBe('compose-service-hardening');
      return violation.message;
    });
}

describe('compose-service-hardening', () => {
  test('passes a service with both keys, block or flow sequences alike', () => {
    expect(check({ [PROD]: HARDENED_WEB })).toEqual([]);
    expect(check(prod(HARDENING_LINES))).toEqual([]);
    expect(check(prod('    cap_drop: [all]\n    security_opt: [no-new-privileges]\n'))).toEqual([]);
  });

  test('reports a service with no cap_drop ALL, naming the file, the service and its line', () => {
    const found = check(prod(`    security_opt: [no-new-privileges:true]\n`));
    expect(found.length).toBe(1);
    expect(found[0] ?? '').toMatch(/^docker-compose\.prod\.yml: service `web` \(line 2\) has no `cap_drop: \[ALL\]`/u);
    expect(check(prod(HARDENING_LINES.replace('[ALL]', '[NET_RAW]'))).length).toBe(1);
  });

  test('reports a service without no-new-privileges, or with it set to false', () => {
    const found = check(prod(`    cap_drop: [ALL]\n`));
    expect(found.length).toBe(1);
    expect(found[0] ?? '').toMatch(/has no `security_opt: \[no-new-privileges:true\]`/u);
    expect(check(prod(`    cap_drop: [ALL]\n    security_opt: ['no-new-privileges:false']\n`)).length).toBe(1);
  });

  test('allows an explicit cap_add list by default, and holds it to `allowedCapabilities` when set', () => {
    const adds = prod(`${HARDENING_LINES}    cap_add:\n      - CHOWN\n      - CAP_SETUID\n`);
    expect(check(adds)).toEqual([]);
    const found = check(adds, { allowedCapabilities: ['CHOWN'] });
    expect(found.length).toBe(1);
    expect(found[0] ?? '').toMatch(/adds `CAP_SETUID` back with `cap_add`, which `allowedCapabilities` does not list/u);
    expect(check(adds, { allowedCapabilities: ['chown', 'setuid'] })).toEqual([]);
  });

  test('checks a read-only root only when `requireReadOnly` is set', () => {
    expect(check(prod(HARDENING_LINES))).toEqual([]);
    const found = check(prod(HARDENING_LINES), { requireReadOnly: true });
    expect(found.length).toBe(1);
    expect(found[0] ?? '').toMatch(/has no `read_only: true`/u);
    expect(check(prod(`${HARDENING_LINES}    read_only: true\n`), { requireReadOnly: true })).toEqual([]);
  });

  test('refuses privileged mode only when `forbidPrivileged` is set', () => {
    const privileged = prod(`${HARDENING_LINES}    privileged: true\n`);
    expect(check(privileged)).toEqual([]);
    const found = check(privileged, { forbidPrivileged: true });
    expect(found.length).toBe(1);
    expect(found[0] ?? '').toMatch(/runs `privileged: true`/u);
  });

  test('refuses each shared host namespace only when `forbidHostNamespaces` is set', () => {
    for (const [line, said] of [
      ['    network_mode: host\n', '`network_mode: host`'],
      ["    pid: 'host'\n", '`pid: host`'],
      ['    ipc: host\n', '`ipc: host`'],
      ['    uts: host\n', '`uts: host`'],
      ['    userns_mode: host\n', '`userns_mode: host`'],
      ['    cgroup: host\n', '`cgroup: host`'],
    ] as const) {
      expect(check(prod(`${HARDENING_LINES}${line}`))).toEqual([]);
      const found = check(prod(`${HARDENING_LINES}${line}`), { forbidHostNamespaces: true });
      expect(found.length).toBe(1);
      expect(found[0] ?? '').toContain(said);
    }
    expect(
      check(prod(`${HARDENING_LINES}    network_mode: bridge\n    pid: 'service:db'\n`), { forbidHostNamespaces: true }),
    ).toEqual([]);
  });

  test('reads no key from a comment', () => {
    expect(check(prod(`    cap_drop: [ALL] # security_opt: [no-new-privileges:true]\n`)).length).toBe(1);
  });

  test('reads a service built from an anchor and a merge key', () => {
    const files = {
      [PROD]: `x-hardening: &hardening\n  cap_drop: [ALL]\n  security_opt: ['no-new-privileges:true']\nservices:\n  api:\n    <<: *hardening\n    image: api\n  worker:\n    image: worker\n`,
    };
    const found = check(files);
    expect(found.length).toBe(2);
    expect(found.every((message) => message.includes('service `worker` (line 8)'))).toBe(true);
  });

  test('checks every compose file it finds by default, and only `composeGlobs` when set', () => {
    const files = {
      [PROD]: HARDENED_WEB,
      'docker-compose.yml': 'services:\n  db:\n    image: pg\n',
      'deploy/compose.yaml': 'services:\n  api:\n    image: api\n',
      'node_modules/x/docker-compose.yml': 'services:\n  junk:\n    image: x\n',
    };
    const files2 = check(files).map((message) => message.split(':')[0]);
    expect([...new Set(files2)].sort()).toEqual(['deploy/compose.yaml', 'docker-compose.yml']);
    expect(check(files, { composeGlobs: [PROD] })).toEqual([]);
  });

  test('takes a reasoned exemption per file, service and check, and reports one that is not needed', () => {
    const writable = prod(`    security_opt: [no-new-privileges:true]\n`);
    expect(check(writable, { exemptions: { [PROD]: { web: { capDropAll: 'the image drops to its own user at start' } } } })).toEqual(
      [],
    );
    const stale = check(
      { [PROD]: HARDENED_WEB },
      {
        exemptions: {
          [PROD]: { web: { capDropAll: 'old reason', noNewPrivileges: 'old reason' }, worker: { capDropAll: 'old reason' } },
        },
      },
    );
    expect(stale).toEqual([
      expect.stringMatching(/exemption of service `web` from `capDropAll` \(old reason\) is no longer needed: it meets/u),
      expect.stringMatching(/exemption of service `web` from `noNewPrivileges` .* it meets/u),
      expect.stringMatching(/service `worker` from `capDropAll` .* the service is gone/u),
    ]);
    const silent = check(writable, { exemptions: { [PROD]: { web: { capDropAll: ' ' } } } });
    expect(silent).toEqual([expect.stringMatching(/exemption of service `web` from `capDropAll` gives no reason/u)]);
  });

  test('fails closed on a file it cannot parse and on a service that is not a mapping', () => {
    const broken = check({ [PROD]: 'services:\n  web: [unclosed\n' });
    expect(broken.length).toBe(1);
    expect(broken[0] ?? '').toMatch(/^docker-compose\.prod\.yml cannot be parsed as YAML/u);
    const scalar = check({ [PROD]: 'services:\n  web: nginx\n' });
    expect(scalar).toEqual([expect.stringMatching(/service `web` \(line 2\) is not a mapping/u)]);
  });

  test('skips a file with no services and a service that extends another, saying so for the latter', () => {
    expect(check({ 'compose.yaml': 'volumes:\n  data: {}\n' })).toEqual([]);
    const found = check(prod(`    extends:\n      file: base.yml\n      service: web\n`));
    expect(found).toEqual([expect.stringMatching(/service `web` \(line 2\) uses `extends`/u)]);
  });

  test('ships opt-in: a bare createAllRules() does not run it', async () => {
    const { OPT_IN_RULE_IDS } = await import('../../src/rules');
    expect(OPT_IN_RULE_IDS).toContain('compose-service-hardening');
  });
});
