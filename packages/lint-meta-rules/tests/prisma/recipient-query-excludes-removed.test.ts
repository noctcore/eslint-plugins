import { describe, expect, test } from 'bun:test';

import type { IViolation } from '@noctcore/harness';

import {
  createRecipientQueryExcludesRemovedRule,
  type RecipientQueryExcludesRemovedOptions,
} from '../../src/prisma';
import { createFakeCtx } from '../test-utils/createFakeCtx';

const FILE = 'src/members/member.repository.ts';

const OPTIONS: RecipientQueryExcludesRemovedOptions = {
  sourceGlobs: ['src/**/*.repository.ts'],
  methodPatterns: ['list*Recipients', 'listActiveUsers*'],
  requiredFilters: { deletedAt: 'null', membershipEndedAt: 'null', NOT: 'PENDING_INVITE_WHERE' },
};

const FENCED = `{ teamId, kind: 'STAFF', deletedAt: null, membershipEndedAt: null, NOT: PENDING_INVITE_WHERE }`;

async function run(
  body: string,
  options: RecipientQueryExcludesRemovedOptions = OPTIONS,
  files: Record<string, string> = {},
): Promise<IViolation[]> {
  const ctx = createFakeCtx({ files: { [FILE]: `class MemberRepository {\n${body}\n}\n`, ...files } });
  return (await createRecipientQueryExcludesRemovedRule(options).runAsync?.(ctx)) ?? [];
}

const messages = (violations: readonly IViolation[]): string[] => violations.map((violation) => violation.message);

describe('recipient-query-excludes-removed', () => {
  test('accepts a recipient query that filters out every inactive field', async () => {
    expect(
      await run(
        `  listStaffRecipients(teamId) {\n    return this.client.user.findMany({ where: ${FENCED}, select: { id: true } });\n  }`,
      ),
    ).toEqual([]);
    expect(
      await run(`  async listActiveUsersByTeam(teamId) {\n    return this.client.user.findMany({ where: ${FENCED} });\n  }`),
    ).toEqual([]);
  });

  test('reports the query as it stood before removed members were filtered out, at its line', async () => {
    const violations = await run(
      `  listStaffRecipients(teamId) {\n    return this.client.user.findMany({ where: { teamId, deletedAt: null, kind: 'STAFF' } });\n  }`,
    );
    expect(violations.length).toBe(1);
    expect(violations[0]).toMatchObject({ rule: 'recipient-query-excludes-removed', file: FILE, line: 3 });
    expect(violations[0]?.message ?? '').toMatch(
      /`listStaffRecipients` picks recipients without `membershipEndedAt: null`, `NOT: PENDING_INVITE_WHERE`/u,
    );
  });

  test('reports a deleted user let back in', async () => {
    const violations = await run(
      `  listDigestRecipients() {\n    return this.client.user.findMany({ where: { membershipEndedAt: null, NOT: PENDING_INVITE_WHERE } });\n  }`,
    );
    expect(messages(violations)).toEqual([expect.stringMatching(/without `deletedAt: null`/u)]);
  });

  test('refuses a where passed by name, a filter with the wrong value, and a recipient method with no query', async () => {
    const byName = await run(`  listStaffRecipients(where) {\n    return this.client.user.findMany({ where });\n  }`);
    expect(messages(byName)).toEqual([expect.stringMatching(/without an inline `where`/u)]);
    const wrong = await run(
      `  listStaffRecipients() {\n    return this.client.user.findMany({ where: { deletedAt: undefined, membershipEndedAt: null, NOT: PENDING_INVITE_WHERE } });\n  }`,
    );
    expect(messages(wrong)).toEqual([expect.stringMatching(/without `deletedAt: null`/u)]);
    const noQuery = await run(`  listStaffRecipients() {\n    return this.other.listStaffRecipients();\n  }`);
    expect(messages(noQuery)).toEqual([expect.stringMatching(/no findMany to check/u)]);
  });

  test('checks every query of a recipient method, and the configured query methods', async () => {
    const body = `  listStaffRecipients() {\n    const a = this.client.user.findMany({ where: ${FENCED} });\n    const b = this.client.user.findFirst({ where: { deletedAt: null } });\n    return [a, b];\n  }`;
    expect(await run(body)).toEqual([]);
    const violations = await run(body, { ...OPTIONS, queryMethods: ['findMany', 'findFirst'] });
    expect(violations.map((violation) => violation.line)).toEqual([4]);
  });

  test('leaves a method that is not a recipient query alone', async () => {
    expect(await run(`  listUsers() {\n    return this.client.user.findMany({ where: { teamId } });\n  }`)).toEqual([]);
  });

  test('reads functions and arrow functions bound to a matching name too', async () => {
    const files = {
      'src/digest.repository.ts': `export function listDigestRecipients(db) {\n  return db.user.findMany({ where: { deletedAt: null } });\n}\nexport const listWeeklyRecipients = (db) => db.user.findMany({ where: ${FENCED} });\n`,
    };
    const violations = await run('', OPTIONS, files);
    expect(violations.map((violation) => [violation.file, violation.line])).toEqual([['src/digest.repository.ts', 2]]);
  });

  test('skips tests and files outside the globs', async () => {
    const bad = `class R {\n  listStaffRecipients() {\n    return this.c.user.findMany({ where: {} });\n  }\n}\n`;
    const violations = await run('', OPTIONS, {
      'src/members/member.repository.spec.ts': bad,
      'src/members/member.service.ts': bad,
    });
    expect(violations).toEqual([]);
  });

  test('is inert without method patterns or required filters', async () => {
    const body = `  listStaffRecipients() {\n    return this.client.user.findMany({ where: {} });\n  }`;
    expect(await run(body, { ...OPTIONS, methodPatterns: [] })).toEqual([]);
    expect(await run(body, { ...OPTIONS, requiredFilters: {} })).toEqual([]);
    expect(await run(body, {})).toEqual([]);
  });

  test('compares a filter value with its whitespace normalised', async () => {
    const options = { ...OPTIONS, requiredFilters: { status: "{ not: 'REMOVED' }" } };
    const body = `  listStaffRecipients() {\n    return this.c.user.findMany({ where: { status: {not:  'REMOVED'} } });\n  }`;
    expect(await run(body, options)).toEqual([]);
  });

  test('a later spread or repeated key overrides a filter, so it no longer counts', async () => {
    const options = { ...OPTIONS, requiredFilters: { deletedAt: 'null' } };
    const query = (where: string): string => `  listStaffRecipients(extra) {\n    return this.c.user.findMany({ where: ${where} });\n  }`;
    expect(messages(await run(query('{ deletedAt: null, ...extra }'), options))).toEqual([
      expect.stringMatching(/without `deletedAt: null`/u),
    ]);
    expect(messages(await run(query('{ deletedAt: null, deletedAt: undefined }'), options))).toEqual([
      expect.stringMatching(/without `deletedAt: null`/u),
    ]);
    expect(await run(query('{ ...extra, deletedAt: null }'), options)).toEqual([]);
  });
});
