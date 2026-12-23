/**
 * The classes of flaw the comparison scores: the ones the security corpus has
 * cases for. A finding belongs to a class by the CWE its rule declares, and
 * tools name one flaw with different members of the same CWE family.
 */
export const CLASSES = [
  { id: 'command-injection', title: 'Command injection', cwes: [78, 77, 88] },
  { id: 'path-traversal', title: 'Path traversal', cwes: [22, 23, 36, 73] },
  { id: 'xss', title: 'Cross-site scripting', cwes: [79, 80, 116] },
  { id: 'ssrf', title: 'Server-side request forgery', cwes: [918] },
  { id: 'open-redirect', title: 'Open redirect', cwes: [601] },
  { id: 'cookie-flags', title: 'Cookie flags', cwes: [614, 1004, 1275] },
] as const satisfies readonly { readonly id: string; readonly title: string; readonly cwes: readonly number[] }[];

export type ClassId = (typeof CLASSES)[number]['id'];

const CLASS_BY_CWE: ReadonlyMap<number, ClassId> = new Map(CLASSES.flatMap((c) => c.cwes.map((cwe) => [cwe, c.id] as const)));

/** The classes a list of CWE numbers falls in, in the order of {@link CLASSES}; empty when it falls in none. */
export function classesOf(cwes: Iterable<number>): ClassId[] {
  const found = new Set([...cwes].map((cwe) => CLASS_BY_CWE.get(cwe)));
  return CLASSES.map((c) => c.id).filter((id) => found.has(id));
}

/** Every CWE number in a list of SARIF tags: `external/cwe/cwe-079`, `CWE-79: Improper ...`, `cwe-79`. */
export function cwesInTags(tags: readonly unknown[]): number[] {
  return tags.flatMap((tag) => (typeof tag === 'string' ? [...tag.matchAll(/\bcwe-0*(\d+)\b/giu)].map((match) => Number(match[1])) : []));
}

/**
 * Rules whose own metadata names no CWE, or one outside the family of the flaw
 * they look for. Added to what a rule declares, never in place of it.
 */
export const RULE_CWES: Readonly<Record<string, readonly number[]>> = {
  // eslint-plugin-security declares no CWE at all.
  'security/detect-child-process': [78],
  'security/detect-non-literal-fs-filename': [22],
  'security/detect-disable-mustache-escape': [79],
  // Filed under CWE-522, but what they look for is a cookie without the flag.
  'javascript.express.security.audit.express-cookie-session-no-secure': [614],
  'javascript.express.security.audit.express-cookie-session-no-httponly': [1004],
};
