import type { IMetaRule, IViolation } from '@noctcore/harness';

import { countLines } from './shared';

/** Options for {@link createAgentDocSizeRule}. */
export interface AgentDocSizeOptions {
  /** The agent docs the limit applies to. Default `['AGENTS.md', 'CLAUDE.md']`. */
  readonly files?: readonly string[];
  /** The most lines a doc may have. Default `200`. */
  readonly maxLines?: number;
  /** A page to name in the message as the home of procedure. Default: none. */
  readonly moveTo?: string;
  /** Whether a violation fails CI. Default `true`. */
  readonly ciCritical?: boolean;
}

/**
 * Agent docs stay under a line limit. They are loaded into every agent session,
 * so their length is a token cost paid on every run; procedure belongs in a
 * linked page, and the doc keeps the contract. Counts lines the way `wc -l`
 * does for a file that ends in a newline. A doc that does not exist is skipped
 * (`agents-doc-presence` owns that).
 *
 * A separate rule, not a `file-size-ratchet` instance: that rule caps source files
 * with a baseline of grandfathered offenders and cannot name a handful of
 * root docs, and not an `agents-doc-presence` option: presence and size fail for
 * different reasons and are switched on separately.
 */
export function createAgentDocSizeRule(options: AgentDocSizeOptions = {}): IMetaRule {
  const files = options.files ?? ['AGENTS.md', 'CLAUDE.md'];
  const maxLines = options.maxLines ?? 200;
  const where = options.moveTo === undefined ? 'a linked page' : options.moveTo;

  return {
    id: 'agent-doc-size',
    category: 'config',
    ciCritical: options.ciCritical ?? true,
    description: `Agent docs (${files.join(', ')}) are at most ${String(maxLines)} lines each. Procedure belongs in a linked page, not in the file every agent session loads.`,
    run(ctx) {
      const violations: IViolation[] = [];
      for (const file of files) {
        const source = ctx.read(file);
        if (source === null) continue;
        const lines = countLines(source);
        if (lines > maxLines) {
          violations.push({
            file,
            rule: 'agent-doc-size',
            message: `${file} is ${String(lines)} lines. The limit is ${String(maxLines)}. Move procedure to ${where} and keep the contract here.`,
          });
        }
      }
      return violations;
    },
  };
}
