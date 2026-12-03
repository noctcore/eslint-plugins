// What the changelog page must hold, shared by changelog.test.ts (against the
// data the page renders) and check-build.ts (against the built HTML). Not a
// test file: bun only runs *.test.ts.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  idsIn,
  loadReleaseNotesConfig,
  pageProblems,
  publishedVersions,
  requiredAnchors,
} from '@noctcore/harness/release-notes';

export const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const config = loadReleaseNotesConfig(REPO);

/**
 * Versions before these are one summarised block, not a section each: the
 * release data starts at the first Version Packages release, 2026-09-21, and
 * the releases of 2026-07-13 before it are covered by the summary. Plugins
 * whose first release already came from changesets are in full from 0.1.0
 * (a package missing here is shown from its first version).
 */
export const FIRST_IN_FULL: Readonly<Record<string, string>> = {
  '@noctcore/eslint-plugin-architecture': '0.3.0',
  '@noctcore/eslint-plugin-async-safety': '0.2.0',
  '@noctcore/eslint-plugin-code-quality': '0.2.0',
  '@noctcore/eslint-plugin-contracts': '0.3.0',
  '@noctcore/eslint-plugin-monorepo': '0.2.1',
  '@noctcore/eslint-plugin-observability': '0.2.0',
  '@noctcore/eslint-plugin-react': '0.2.1',
  '@noctcore/eslint-plugin-security': '0.2.0',
  '@noctcore/eslint-utils': '0.1.1',
  '@noctcore/lint-meta-rules': '0.2.0',
};

/** The anchors the page must define: one per published version of each package. */
export function requiredIds(): string[] {
  return requiredAnchors(publishedVersions(REPO, config), config, FIRST_IN_FULL);
}

/** What is wrong with a built changelog page: a published version missing, or an id used twice. */
export function changelogProblems(html: string, required = requiredIds()): string[] {
  return pageProblems(idsIn(html), required);
}
