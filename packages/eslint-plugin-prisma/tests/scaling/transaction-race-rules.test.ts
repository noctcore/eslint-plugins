import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

import { createAfterFindNeedsUniqueMappingRule } from '../../src/rules/create-after-find-needs-unique-mapping';
import { readBeforeLockInTransactionRule } from '../../src/rules/read-before-lock-in-transaction';

/*
 * Both rules read one function (or one transaction callback) as a whole, so a
 * long one is where a per-read or per-create rescan turns quadratic or worse.
 * Each sample lints a fresh source, parse included: the rule's own work at
 * these sizes is large enough that a super-linear rule fails the ratio long
 * before the parser's linear cost could hide it. The sizes are small enough
 * that the rules as first written (a rescan of every later declarator per
 * read, a walk of the whole catch handler per create) fail in seconds instead
 * of hanging the suite.
 */
const linter = new Linter({ configType: 'flat' });

function lintWith(rule: unknown, options: object, code: string): number {
  return linter.verify(code, [
    {
      plugins: { p: { rules: { rule } } },
      rules: { 'p/rule': ['error', options] },
    },
  ] as never).length;
}

describe('read-before-lock-in-transaction stays near-linear', () => {
  /** `count` reads in one callback, each carried through a chain of locals into a write. */
  const source = (count: number): string => {
    const lines: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const previous = index > 0 ? `d${String(index - 1)}` : '0';
      lines.push(`const r${String(index)} = await tx.account.findUnique({ where: { id: 'a${String(index)}' } });`);
      lines.push(`const d${String(index)} = r${String(index)}.balance + ${previous};`);
      lines.push(`await tx.account.update({ where: { id: 'a${String(index)}' }, data: { balance: d${String(index)} } });`);
    }
    return `async function run(prisma) {\n  await prisma.$transaction(async (tx) => {\n${lines.join('\n')}\n  });\n}`;
  };

  it('scales near-linearly with the reads in one transaction', () => {
    expect(lintWith(readBeforeLockInTransactionRule, { lockFunctions: ['lockAccount'] }, source(4))).toBe(4);
    expectLinearScaling(60, 480, (count) => {
      lintWith(readBeforeLockInTransactionRule, { lockFunctions: ['lockAccount'] }, source(count));
    });
  }, 60_000);
});

describe('create-after-find-needs-unique-mapping stays near-linear', () => {
  /** `count` find-then-create pairs in one `try`, whose `catch` is `count` statements long and maps nothing. */
  const source = (count: number): string => {
    const body: string[] = [];
    const handler: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const model = `m${String(index % 50)}`;
      body.push(`await prisma.${model}.findUnique({ where: { email } }); await prisma.${model}.create({ data: { email } });`);
      handler.push(`log(error, ${String(index)});`);
    }
    return `async function run(prisma, email) {\n  try {\n${body.join('\n')}\n  } catch (error) {\n${handler.join('\n')}\n    throw error;\n  }\n}`;
  };

  it('scales near-linearly with the creates under one large catch', () => {
    expect(lintWith(createAfterFindNeedsUniqueMappingRule, {}, source(4))).toBe(4);
    expectLinearScaling(150, 1200, (count) => {
      lintWith(createAfterFindNeedsUniqueMappingRule, {}, source(count));
    });
  }, 60_000);
});
