import { describe, expect, test } from 'bun:test';

import { createClaudeMdImportsAgentsMdRule } from '../../src/rules/claude-md-imports-agents-md';
import { createFakeCtx } from '../test-utils/createFakeCtx';

const AGENTS = '# AGENTS.md\n\nThe contract.\n';
const rule = createClaudeMdImportsAgentsMdRule();

describe('claude-md-imports-agents-md', () => {
  test('reports a CLAUDE.md that only links to AGENTS.md', () => {
    const ctx = createFakeCtx({
      files: { 'AGENTS.md': AGENTS, 'CLAUDE.md': '# CLAUDE.md\n\nRead [AGENTS.md](./AGENTS.md) first.\n' },
    });
    const violations = rule.run?.(ctx) ?? [];
    expect(violations).toHaveLength(1);
    expect(violations[0]?.rule).toBe('claude-md-imports-agents-md');
    expect(violations[0]?.file).toBe('CLAUDE.md');
    expect(violations[0]?.message).toContain('`@AGENTS.md`');
  });

  test('does not count an import shown inside a code fence', () => {
    const ctx = createFakeCtx({
      files: { 'AGENTS.md': AGENTS, 'CLAUDE.md': '# CLAUDE.md\n\n```markdown\n@AGENTS.md\n```\n' },
    });
    expect(rule.run?.(ctx)).toHaveLength(1);
  });

  test('does not count the import written inline in a sentence', () => {
    const ctx = createFakeCtx({
      files: { 'AGENTS.md': AGENTS, 'CLAUDE.md': '# CLAUDE.md\n\nPut @AGENTS.md on its own line.\n' },
    });
    expect(rule.run?.(ctx)).toHaveLength(1);
  });

  test('passes a CLAUDE.md with the import on its own line', () => {
    const ctx = createFakeCtx({
      files: { 'AGENTS.md': AGENTS, 'CLAUDE.md': '# CLAUDE.md\n\n@AGENTS.md\n\nMore.\n' },
    });
    expect(rule.run?.(ctx)).toEqual([]);
  });

  test('is dormant when either file is absent', () => {
    expect(rule.run?.(createFakeCtx({ files: { 'CLAUDE.md': '# x\n' } }))).toEqual([]);
    expect(rule.run?.(createFakeCtx({ files: { 'AGENTS.md': AGENTS } }))).toEqual([]);
  });

  test('takes the file names as options', () => {
    const custom = createClaudeMdImportsAgentsMdRule({ docFile: 'docs/AGENT.md', claudeFile: 'docs/CLAUDE.md' });
    const files = { 'docs/AGENT.md': AGENTS, 'docs/CLAUDE.md': '# c\n' };
    expect(custom.run?.(createFakeCtx({ files }))).toHaveLength(1);
    expect(custom.run?.(createFakeCtx({ files: { ...files, 'docs/CLAUDE.md': '@docs/AGENT.md\n' } }))).toEqual([]);
  });
});
