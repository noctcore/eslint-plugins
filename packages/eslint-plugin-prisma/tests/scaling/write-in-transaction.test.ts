import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

import { prismaWriteInTransactionRule } from '../../src/rules/prisma-write-in-transaction';

/*
 * The rule asks, for each write, whether its receiver is a helper's transaction
 * client, which takes reading every call of that helper. Asked afresh for every
 * write that is quadratic in a helper with many writes and many callers.
 */
const linter = new Linter({ configType: 'flat' });

function lint(code: string): number {
  return linter.verify(code, [
    {
      plugins: { p: { rules: { rule: prismaWriteInTransactionRule } } },
      rules: { 'p/rule': 'error' },
    },
  ] as never).length;
}

describe('prisma-write-in-transaction stays near-linear', () => {
  /** One helper with `count` writes in separate branches, called from `count` transactions. */
  const source = (count: number): string => {
    const writes: string[] = [];
    const calls: string[] = [];
    for (let index = 0; index < count; index += 1) {
      writes.push(`if (x) { await tx.m${String(index)}.create({ data }); }`);
      calls.push(`await prisma.$transaction(async (tx) => { await helper(tx); });`);
    }
    return `async function helper(tx) {\n${writes.join('\n')}\n}\nasync function run() {\n${calls.join('\n')}\n}`;
  };

  it('scales near-linearly with the writes and calls of one helper', () => {
    expect(lint(source(4))).toBe(0);
    expect(lint(`${source(4)}\nhelper(prisma);`)).toBe(1);
    expectLinearScaling(150, 1200, (count) => {
      lint(source(count));
    });
  }, 60_000);
});
