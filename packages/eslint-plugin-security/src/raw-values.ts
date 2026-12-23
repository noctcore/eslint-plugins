import type { TSESLint, TSESTree } from '@typescript-eslint/utils';

import { handOffs } from './hand-offs';
import { rawEvidence, type StringProofs } from './raw-evidence';
import { eitherReach, type Lasting, mayRunAfter, NEVER, passesCheck, type Reach, reachOf, usesOf } from './run-order';

/*
 * A check such as `/^\/[a-z]+$/.test(x)` reads `x` as text, so it passes for
 * `['/home']` as well as for `'/home'`. A string cannot change after that; an
 * array can, through any name and any call it is handed to. This module says
 * whether a value that may be an array or object (see `./raw-evidence`) can be
 * changed (see `./hand-offs`) between a check and its use (see `./run-order`).
 */

type SourceCode = Readonly<TSESLint.SourceCode>;

/** True when something may change the value after a check at this position and before its use. */
type ChangedAfter = (position: number) => boolean;

const CHANGED_AFTER = new WeakMap<TSESTree.Node, ChangedAfter>();

/**
 * Every guard in front of every sink asks about the same read, so the changes
 * are held against the uses once, and a guard only compares positions.
 */
function changedAfter(read: TSESTree.Node, sourceCode: SourceCode, isString: StringProofs): ChangedAfter {
  const known = CHANGED_AFTER.get(read);
  if (known !== undefined) {
    return known;
  }
  const { raw, names, members } = rawEvidence(read, sourceCode, isString);
  const answer = raw
    ? answerFor(
        [
          ...[...names].map((name) => handOffs(name, [], sourceCode)),
          ...members.map(({ root, path }) => handOffs(root, path, sourceCode, { exact: true })),
        ].flatMap(({ changes }) => [...changes]),
        usesOf(read, sourceCode),
        sourceCode,
      )
    : () => false;
  CHANGED_AFTER.set(read, answer);
  return answer;
}

function answerFor(
  found: readonly (readonly [TSESTree.Node, Lasting])[],
  uses: readonly TSESTree.Node[] | null,
  sourceCode: SourceCode,
): ChangedAfter {
  const changes = new Map<TSESTree.Node, boolean>();
  for (const [change, lasting] of found) {
    changes.set(change, lasting !== false || changes.get(change) === true);
  }
  if (uses === null) {
    const answers = new Map<number, boolean>();
    return (position) => {
      const answer =
        answers.get(position) ??
        [...changes].some(([change, deferred]) => mayRunAfter(change, deferred, position, sourceCode));
      answers.set(position, answer);
      return answer;
    };
  }
  let reach: Reach = NEVER;
  for (const [change, deferred] of changes) {
    for (const use of uses) {
      reach = eitherReach(reach, reachOf(change, deferred, use, sourceCode));
    }
  }
  return (position) => passesCheck(reach, position);
}

/**
 * True when the value read at `read` may be a raw request field and something
 * can change what it holds after the check at `position` and before it is
 * used. False without evidence that it is raw, and for a value that `isString`
 * says was proven to be a string.
 */
export function rawChangeBefore(
  read: TSESTree.Node,
  position: number,
  sourceCode: SourceCode,
  isString: StringProofs,
): boolean {
  return changedAfter(read, sourceCode, isString)(position);
}
