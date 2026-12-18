import { describe, expect, test } from 'bun:test';

import { createAgentDocSizeRule } from '../../src/rules/agent-doc-size';
import { createFakeCtx } from '../test-utils/createFakeCtx';

const lines = (count: number): string => `${Array.from({ length: count }, () => 'line').join('\n')}\n`;

describe('agent-doc-size', () => {
  test('reports AGENTS.md and CLAUDE.md over the default 200 lines', () => {
    const ctx = createFakeCtx({
      files: { 'AGENTS.md': lines(201), 'CLAUDE.md': lines(205), 'README.md': lines(900) },
    });
    const violations = createAgentDocSizeRule().run?.(ctx) ?? [];
    expect(violations.map((v) => v.file)).toEqual(['AGENTS.md', 'CLAUDE.md']);
    expect(violations[0]?.rule).toBe('agent-doc-size');
    expect(violations[0]?.message).toContain('AGENTS.md is 201 lines');
    expect(violations[1]?.message).toContain('CLAUDE.md is 205 lines');
  });

  test('passes a file at the limit and ignores every other file', () => {
    const ctx = createFakeCtx({
      files: { 'AGENTS.md': lines(200), 'CLAUDE.md': lines(10), 'README.md': lines(900) },
    });
    expect(createAgentDocSizeRule().run?.(ctx)).toEqual([]);
  });

  test('counts a last line with no newline, and an empty file as zero', () => {
    const rule = createAgentDocSizeRule({ maxLines: 2 });
    expect(rule.run?.(createFakeCtx({ files: { 'AGENTS.md': 'a\nb\nc' } }))).toHaveLength(1);
    expect(rule.run?.(createFakeCtx({ files: { 'AGENTS.md': 'a\nb\n', 'CLAUDE.md': '' } }))).toEqual([]);
  });

  test('takes the limit, the files and the pointer as options', () => {
    const rule = createAgentDocSizeRule({ maxLines: 5, files: ['docs/AGENT.md'], moveTo: 'docs/harness.md' });
    const violations = rule.run?.(createFakeCtx({ files: { 'docs/AGENT.md': lines(6), 'AGENTS.md': lines(50) } })) ?? [];
    expect(violations).toHaveLength(1);
    expect(violations[0]?.file).toBe('docs/AGENT.md');
    expect(violations[0]?.message).toContain('limit is 5');
    expect(violations[0]?.message).toContain('docs/harness.md');
  });
});
