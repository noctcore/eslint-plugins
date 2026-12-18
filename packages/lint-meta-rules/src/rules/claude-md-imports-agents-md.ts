import type { IMetaRule, IViolation } from '@noctcore/harness';

import { markdownLines } from './markdown';

/** Options for {@link createClaudeMdImportsAgentsMdRule}. */
export interface ClaudeMdImportsAgentsMdOptions {
  /** The agent-contract file that must be imported. Default `'AGENTS.md'`. */
  readonly docFile?: string;
  /** The Claude Code memory file that must carry the import. Default `'CLAUDE.md'`. */
  readonly claudeFile?: string;
  /** Whether a violation fails CI. Default `true`. */
  readonly ciCritical?: boolean;
}

/**
 * When both files exist, the Claude memory file must import the agent contract.
 *
 * Claude Code loads `CLAUDE.md` files only, so with one present the contract
 * reaches the context through an `@AGENTS.md` import line and in no other way:
 * a markdown link reads the same to a human and loads nothing. The import is a
 * line of its own, outside a code fence. Dormant when either file is absent.
 */
export function createClaudeMdImportsAgentsMdRule(options: ClaudeMdImportsAgentsMdOptions = {}): IMetaRule {
  const docFile = options.docFile ?? 'AGENTS.md';
  const claudeFile = options.claudeFile ?? 'CLAUDE.md';
  const importLine = `@${docFile}`;

  return {
    id: 'claude-md-imports-agents-md',
    category: 'config',
    ciCritical: options.ciCritical ?? true,
    description: `When ${claudeFile} and ${docFile} both exist, ${claudeFile} must contain an \`${importLine}\` import line outside a code fence, so Claude Code loads the agent contract.`,
    run(ctx) {
      const claude = ctx.read(claudeFile);
      if (claude === null || ctx.read(docFile) === null) return [];

      const imports = markdownLines(claude).some(({ text, fence }) => fence === null && text.trim() === importLine);
      if (imports) return [];

      const violation: IViolation = {
        file: claudeFile,
        rule: 'claude-md-imports-agents-md',
        message: `${claudeFile} does not import ${docFile}. Claude Code loads only CLAUDE.md files, so a link to ${docFile} leaves its rules out of every session. Add a line that is exactly \`${importLine}\`, outside any code fence.`,
      };
      return [violation];
    },
  };
}
