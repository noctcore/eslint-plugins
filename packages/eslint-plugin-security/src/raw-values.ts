import { variableOf } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import { handOffs } from './hand-offs';
import { rawEvidence } from './raw-evidence';
import { peelChain } from './reading-calls';
import { mayRunBetween, usesOf } from './run-order';
import { memberKey } from './value-flow';

/*
 * A check such as `/^\/[a-z]+$/.test(x)` reads `x` as text, so it passes for
 * `['/home']` as well as for `'/home'`. A string cannot change after that; an
 * array can, through any name and any call it is handed to. This module says
 * whether a value that may be an array or object (see `./raw-evidence`) can be
 * changed (see `./hand-offs`) between a check and its use (see `./run-order`).
 */

type SourceCode = Readonly<TSESLint.SourceCode>;

interface RawValue {
  readonly changes: readonly TSESTree.Node[];
  /** The uses of the value, or a single null when they are not known. */
  readonly uses: readonly (TSESTree.Node | null)[];
}

const RAW_VALUES = new WeakMap<TSESTree.Node, RawValue | null>();

function rawValueAt(
  read: TSESTree.Node,
  sourceCode: SourceCode,
  isProvenString: (member: TSESTree.Node) => boolean,
): RawValue | null {
  const known = RAW_VALUES.get(read);
  if (known !== undefined) {
    return known;
  }
  const { raw, names, members } = rawEvidence(read, sourceCode, isProvenString);
  let value: RawValue | null = null;
  if (raw) {
    const found = [
      ...[...names].map((name) => handOffs(name, [], sourceCode)),
      ...members.map(({ root, path }) => handOffs(root, path, sourceCode, { exact: true })),
    ];
    value = {
      changes: [...new Set(found.flatMap(({ changes }) => [...changes]))],
      uses: usesOf(read, sourceCode) ?? [null],
    };
  }
  RAW_VALUES.set(read, value);
  return value;
}

/**
 * True when the value read at `read` may be a raw request field and something
 * can change what it holds after the check at `position` and before it is
 * used. False without evidence that it is raw. `isProvenString` says whether a
 * read of a request member was proven to be a string where it stands.
 */
export function rawChangeBefore(
  read: TSESTree.Node,
  position: number,
  sourceCode: SourceCode,
  isProvenString: (member: TSESTree.Node) => boolean,
): boolean {
  const value = rawValueAt(read, sourceCode, isProvenString);
  return (
    value !== null &&
    value.changes.some((change) => value.uses.some((use) => mayRunBetween(change, position, use, sourceCode)))
  );
}

/** True when something can change what the member expression `member` holds in place before it is used. */
export function memberMayChange(member: TSESTree.Node, sourceCode: SourceCode): boolean {
  const path: (string | null)[] = [];
  let root = peelChain(member);
  while (root.type === AST_NODE_TYPES.MemberExpression) {
    path.unshift(memberKey(root));
    root = peelChain(root.object);
  }
  const variable = root.type === AST_NODE_TYPES.Identifier ? variableOf(root, sourceCode) : null;
  if (variable === null) {
    return true;
  }
  const uses = usesOf(member, sourceCode) ?? [null];
  return [...handOffs(variable, path, sourceCode, { exact: true }).changes].some((change) =>
    uses.some((use) => mayRunBetween(change, 0, use, sourceCode)),
  );
}
