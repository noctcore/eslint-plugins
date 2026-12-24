import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

import type { Rule } from 'eslint';
import { expect } from 'vitest';

import type { Location } from '../src/precision/baseline';
import { fetchProject } from '../src/precision/fetch';
import type { PrecisionProject } from '../src/precision/manifest';
import { settle, type TriageEntry } from '../src/precision/triage';
import type { LoadedPlugin } from '../src/score';
import { archive, SHA, TOP } from './tar-fixture';

export function projectNamed(repo: string, commit = SHA): PrecisionProject {
  return { repo, commit, license: 'MIT', ecosystems: ['express'], paths: ['src'], exclude: [], note: 'A demo.' };
}

export const DEMO = projectNamed('owner/demo');

/** Puts files in a fresh cache through the real fetch. */
export async function cached(files: Record<string, string>): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), 'noctcore-precision-'));
  const bytes = gzipSync(archive(Object.entries(files).map(([path, content]) => ({ name: `${TOP}/${path}`, content }))));
  expect(await fetchProject(DEMO, root, { fetcher: () => Promise.resolve(new Response(Uint8Array.from(bytes))) })).toBeNull();
  return root;
}

export function scratch(): string {
  return mkdtempSync(join(tmpdir(), 'noctcore-precision-work-'));
}

/** A plugin of throwaway rules, all in its `recommended` preset. */
export function pluginOf(rules: Record<string, Rule.RuleModule['create']>): LoadedPlugin {
  return {
    short: 'demo',
    packageName: 'demo',
    namespace: 'noctcore-demo',
    plugin: { rules: Object.fromEntries(Object.entries(rules).map(([name, create]) => [name, { meta: { schema: [] }, create }])) as LoadedPlugin['plugin']['rules'], configs: {} },
    recommended: new Set(Object.keys(rules)),
  };
}

export const reportIdentifiers: Rule.RuleModule['create'] = (context) => ({
  Identifier(node) {
    context.report({ node, message: 'an identifier' });
  },
});

export function location(n: number, project = 'owner/demo', path = 'src/a.ts'): Location {
  // Spread the keys, so their order is not the order they were made in.
  return { key: ((n * 2654435761) >>> 0).toString(16).padStart(16, '0'), project, rule: 'demo/x', path, line: n + 1 };
}

export function entry(l: Location, judged: TriageEntry['judged'], overrides: Record<string, unknown> = {}): TriageEntry {
  return { ...l, commit: SHA, verdict: settle(judged), reason: 'Read the code.', reviewer: 'agent', judged, ...overrides } as TriageEntry;
}
