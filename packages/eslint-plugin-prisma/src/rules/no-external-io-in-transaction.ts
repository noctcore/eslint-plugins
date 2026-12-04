import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';
import { globToRegExp } from '../utils/allowlist';
import { nameListSchema } from '../utils/prisma-receiver';
import { isInsideTransactionCallback } from '../utils/prisma-transaction';
import { staticPropertyName } from '../utils/prisma-where';

const RULE_NAME = 'no-external-io-in-transaction';

export interface NoExternalIoInTransactionOptions {
  /**
   * The calls that leave the process. An entry without a dot names a function
   * or a receiver (`fetch`, `mailService`); an entry with one dot names a
   * method on a receiver (`*Queue.add`). `*` matches any run of characters
   * inside one name.
   */
  readonly receivers?: readonly string[];
}

type RuleOptions = [NoExternalIoInTransactionOptions];
type MessageIds = 'externalIoInTransaction';

/*
 * An interactive transaction holds a pooled connection, and every row lock it
 * has taken, until its callback returns. A network call inside the callback
 * (an HTTP request, a mail send, an object-store upload, a queue push) holds
 * all of that for as long as the remote end takes to answer, so one slow
 * provider stalls every request waiting on those rows and drains the pool. It
 * is also not undone by a rollback: the mail is sent and the file is uploaded
 * even when the transaction that justified them fails.
 *
 * The rule reports a call on a configured receiver anywhere inside a
 * `$transaction` callback, including callbacks nested in it. Which calls leave
 * the process is a per-project fact, so they are named in `receivers`:
 *
 *   - `name` matches a call of the bare function `name(...)` (`fetch(url)`),
 *     the same function called through a global host (`globalThis.fetch(url)`,
 *     `window.fetch(url)`, `self.fetch(url)`), and a method call whose receiver chain has a member or root named `name`
 *     (`this.mailService.send()`, `mailService.send()`,
 *     `this.storageService.client.put()`);
 *   - `receiver.method` matches only that method, called on a receiver whose
 *     last name matches `receiver` (`*Queue.add` matches
 *     `this.emailQueue.add(...)`, not `this.emailQueue.getJobCounts()`).
 *
 * The default is `['fetch']`, the one network call every runtime spells the
 * same way. Setting `receivers` replaces it, so list `fetch` again if you
 * want it; an empty list reports nothing.
 */
const DEFAULT_RECEIVERS: readonly string[] = ['fetch'];

/** The objects a global function is also reachable through. */
const GLOBAL_HOSTS: ReadonlySet<string> = new Set(['globalThis', 'window', 'self']);

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    receivers: nameListSchema,
  },
};

interface IReceiverMatcher {
  /** Matches a function name or a name in the receiver chain. */
  readonly receiver: RegExp;
  /** When set, the method name the call must use, and the receiver must be the last name. */
  readonly method: RegExp | null;
}

function compileMatcher(entry: string): IReceiverMatcher {
  const dot = entry.indexOf('.');
  if (dot === -1) {
    return { receiver: globToRegExp(entry), method: null };
  }
  return {
    receiver: globToRegExp(entry.slice(0, dot)),
    method: globToRegExp(entry.slice(dot + 1)),
  };
}

/** The names along a receiver chain, outermost last: `this.a.b` gives `['a', 'b']`. */
function chainNames(node: TSESTree.Node): string[] {
  const names: string[] = [];
  let current = node;
  while (current.type === AST_NODE_TYPES.MemberExpression) {
    const name = staticPropertyName(current);
    if (name !== null) {
      names.unshift(name);
    }
    current = current.object;
  }
  if (current.type === AST_NODE_TYPES.Identifier) {
    names.unshift(current.name);
  }
  return names;
}

function callMatches(callee: TSESTree.Node, matcher: IReceiverMatcher): boolean {
  if (callee.type === AST_NODE_TYPES.Identifier) {
    return matcher.method === null && matcher.receiver.test(callee.name);
  }
  if (callee.type !== AST_NODE_TYPES.MemberExpression) {
    return false;
  }
  const names = chainNames(callee.object);
  // `globalThis.fetch(url)`, `window.fetch(url)`: the global function, called through its host.
  if (
    matcher.method === null &&
    callee.object.type === AST_NODE_TYPES.Identifier &&
    GLOBAL_HOSTS.has(callee.object.name) &&
    matcher.receiver.test(staticPropertyName(callee) ?? '')
  ) {
    return true;
  }
  if (matcher.method === null) {
    return names.some((name) => matcher.receiver.test(name));
  }
  const method = staticPropertyName(callee);
  const last = names.at(-1);
  return (
    method !== null &&
    last !== undefined &&
    matcher.method.test(method) &&
    matcher.receiver.test(last)
  );
}

export const noExternalIoInTransactionRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow a call to a configured external service (HTTP, mail, storage, a queue) inside a Prisma `$transaction` callback, where it holds the connection and row locks for as long as the remote end takes and is not undone by a rollback.',
    },
    schema: [optionSchema],
    messages: {
      externalIoInTransaction:
        '`{{callee}}` leaves the process inside a $transaction callback: the connection and its row locks are held until it answers, and a rollback does not undo it. Make the call before the transaction or after it commits.',
    },
  },
  defaultOptions: [{ receivers: [...DEFAULT_RECEIVERS] }],
  create(context, [options]) {
    const matchers = (options.receivers ?? DEFAULT_RECEIVERS).map(compileMatcher);
    if (matchers.length === 0) {
      return {};
    }
    return {
      CallExpression(node): void {
        if (!matchers.some((matcher) => callMatches(node.callee, matcher))) {
          return;
        }
        if (isInsideTransactionCallback(node)) {
          context.report({
            node,
            messageId: 'externalIoInTransaction',
            data: { callee: context.sourceCode.getText(node.callee) },
          });
        }
      },
    };
  },
});
