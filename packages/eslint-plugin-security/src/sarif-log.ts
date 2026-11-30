import type { ESLint, Linter } from 'eslint';

/*
 * A small SARIF 2.1.0 writer for ESLint results, with no dependency.
 *
 * Every rule that a result points at becomes a `reportingDescriptor` carrying
 * its description, docs URL and, when its `meta.docs` declares them, the tags
 * code scanning tools read (`security`, `external/cwe/cwe-078`,
 * `external/owasp/a03:2021`) and a `security-severity`. It reads the meta of
 * any rule, so a rule from another plugin with `meta.docs.cwe` is tagged too.
 *
 * Paths are written relative to the working directory under the `SRCROOT`
 * base id, which `originalUriBaseIds` resolves to the working directory as an
 * absolute file URI. A file outside the working directory, or every file when
 * `absoluteUris` is set, gets an absolute file URI instead.
 *
 * Every result names a rule (SARIF 2.1.0 section 3.27.5: a direct producer
 * emits `ruleId` or `rule.id`). ESLint reports some problems with no rule,
 * such as an unused `eslint-disable` comment, so those get one of the two
 * `CORE_RULES` ids, each described in `driver.rules` like any other rule.
 */

export const SARIF_SCHEMA_URI =
  'https://docs.oasis-open.org/sarif/sarif/v2.1.0/errata01/os/schemas/sarif-schema-2.1.0.json';
export const SRCROOT = 'SRCROOT';

export interface SarifOptions {
  /** The directory paths are relative to. Defaults to `data.cwd`, then `process.cwd()`. */
  readonly cwd?: string;
  /** Write every location as an absolute file URI and leave out `originalUriBaseIds`. */
  readonly absoluteUris?: boolean;
}

interface RuleDocs {
  readonly description?: unknown;
  readonly url?: unknown;
  readonly category?: unknown;
  readonly cwe?: readonly string[];
  readonly owasp?: readonly string[];
  readonly securitySeverity?: unknown;
}

/** The rule an unused `eslint-disable` or `eslint-enable` comment is reported under. */
export const UNUSED_DIRECTIVE_RULE_ID = 'eslint/unused-disable-directive';
/** The rule every other problem ESLint reports outside a rule is reported under. */
export const CORE_RULE_ID = 'eslint/core';

/** Descriptors for the problems ESLint reports with no rule id of its own. */
const CORE_RULES: ReadonlyMap<string, Omit<ReportingDescriptor, 'id'>> = new Map([
  [
    UNUSED_DIRECTIVE_RULE_ID,
    {
      shortDescription: { text: 'An eslint-disable or eslint-enable comment that silences nothing.' },
      helpUri: 'https://eslint.org/docs/latest/use/configure/rules#report-unused-eslint-disable-comments',
    },
  ],
  [CORE_RULE_ID, { shortDescription: { text: 'A problem ESLint reports itself, outside any rule.' } }],
]);

/** The id a message with no rule is filed under. */
function coreRuleId(message: Linter.LintMessage): string {
  return /^Unused eslint-(?:disable|enable) directive\b/u.test(message.message)
    ? UNUSED_DIRECTIVE_RULE_ID
    : CORE_RULE_ID;
}

type RulesMeta = Readonly<Record<string, { readonly docs?: unknown } | undefined>>;

interface ArtifactLocation {
  uri: string;
  uriBaseId?: string;
  index?: number;
}

interface Region {
  startLine: number;
  startColumn?: number;
  endLine?: number;
  endColumn?: number;
}

interface Location {
  physicalLocation: { artifactLocation: ArtifactLocation; region?: Region };
}

interface ReportingDescriptor {
  id: string;
  shortDescription?: { text: string };
  helpUri?: string;
  properties?: Record<string, unknown>;
}

interface Suppression {
  kind: 'inSource' | 'external';
  justification?: string;
}

interface Result {
  ruleId: string;
  ruleIndex: number;
  level: 'error' | 'warning';
  message: { text: string };
  locations: Location[];
  suppressions?: Suppression[];
}

interface Notification {
  level: 'error';
  message: { text: string };
  locations: Location[];
}

export interface SarifLog {
  $schema: string;
  version: '2.1.0';
  runs: {
    tool: { driver: { name: string; informationUri: string; rules: ReportingDescriptor[] } };
    originalUriBaseIds?: Record<string, { uri: string }>;
    artifacts: { location: ArtifactLocation }[];
    results: Result[];
    invocations: { executionSuccessful: boolean; toolConfigurationNotifications: Notification[] }[];
  }[];
}

/** The SARIF tags for one rule's docs, or an empty list when it carries no ids. */
export function taxonomyTags(docs: unknown): string[] {
  if (typeof docs !== 'object' || docs === null) {
    return [];
  }
  const { cwe, owasp } = docs as RuleDocs;
  const tags: string[] = [];
  for (const id of Array.isArray(cwe) ? cwe : []) {
    const match = /^CWE-(\d+)$/iu.exec(String(id));
    if (match?.[1] !== undefined) {
      tags.push(`external/cwe/cwe-${match[1].padStart(3, '0')}`);
    }
  }
  for (const id of Array.isArray(owasp) ? owasp : []) {
    tags.push(`external/owasp/${String(id).toLowerCase()}`);
  }
  return tags.length === 0 ? tags : ['security', ...tags];
}

/** The `security-severity` string for a docs object, or undefined when it has no valid score. */
export function securitySeverity(docs: unknown): string | undefined {
  if (typeof docs !== 'object' || docs === null) {
    return undefined;
  }
  const score = (docs as RuleDocs).securitySeverity;
  if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 10) {
    return undefined;
  }
  return score.toFixed(1);
}

/**
 * Forward slashes, no trailing slash (a root keeps its slash), and no Windows
 * extended-length prefix: `\\?\C:\repo` is `C:/repo` and
 * `\\?\UNC\server\share` is `//server/share`. Left in, the `?` would be
 * written as the host of the file URI.
 */
function normalisePath(path: string): string {
  const forward = path
    .replace(/\\/gu, '/')
    .replace(/^\/\/\?\/UNC\//iu, '//')
    .replace(/^\/\/\?\/(?=[A-Za-z]:(?:\/|$))/u, '');
  return forward.length > 1 && forward.endsWith('/') && !/^[A-Za-z]:\/$/u.test(forward)
    ? forward.slice(0, -1)
    : forward;
}

function isWindowsPath(path: string): boolean {
  return /^[A-Za-z]:\//u.test(path) || path.startsWith('//');
}

/** Percent-encode every segment, colons included: `c:` in a relative reference would read as a scheme. */
function encodeSegments(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

/** An absolute path (POSIX, `C:\...` or a UNC `\\server\share`) as a file URI. */
export function toFileUri(path: string, directory = false): string {
  const normalised = normalisePath(path);
  const withSlash = directory && !normalised.endsWith('/') ? `${normalised}/` : normalised;
  if (withSlash.startsWith('//')) {
    return `file:${encodeSegments(withSlash)}`;
  }
  if (/^[A-Za-z]:\//u.test(withSlash)) {
    // The drive letter keeps its colon: it is the first segment of an absolute path, nowhere else.
    return `file:///${withSlash.slice(0, 2)}${encodeSegments(withSlash.slice(2))}`;
  }
  return `file://${encodeSegments(withSlash)}`;
}

/** `text` with its ASCII letters in upper case and every other unit as it is. */
function foldAscii(text: string): string {
  return text.replace(/[a-z]/gu, (letter) => letter.toUpperCase());
}

/**
 * The part of `file` below the directory `root`, in the file's own casing, or
 * null when the file is not inside it. Both are normalised paths.
 *
 * Compared segment by segment, so nothing is ever sliced at an offset taken
 * from another string. Windows paths compare without case for ASCII letters
 * only. The file system folds other letters with its own table, which is not
 * the one JavaScript has (`ı` upper-cases to `I` here and is a different name
 * on disk), so any other difference counts as a different folder. A file that
 * is really inside then gets an absolute URI, which still points at it; a
 * relative URI for a file that is not inside would point at another file.
 */
function pathBelow(file: string, root: string): string | null {
  const rootSegments = (root.endsWith('/') ? root.slice(0, -1) : root).split('/');
  const fileSegments = file.split('/');
  if (fileSegments.length <= rootSegments.length) {
    return null;
  }
  const fold = isWindowsPath(root) ? foldAscii : (segment: string): string => segment;
  for (const [index, segment] of rootSegments.entries()) {
    if (fold(segment) !== fold(fileSegments[index] as string)) {
      return null;
    }
  }
  return fileSegments.slice(rootSegments.length).join('/');
}

/**
 * The artifact location of `filePath`: relative to `cwd` under `SRCROOT` when
 * the file is inside it and `absoluteUris` is off, else an absolute file URI.
 */
export function artifactLocation(filePath: string, cwd: string, absoluteUris: boolean): ArtifactLocation {
  const file = normalisePath(filePath);
  if (!absoluteUris) {
    const below = pathBelow(file, normalisePath(cwd));
    if (below !== null && below.length > 0) {
      return { uri: encodeSegments(below), uriBaseId: SRCROOT };
    }
    if (!file.startsWith('/') && !isWindowsPath(file) && !file.startsWith('<')) {
      // Already relative (`lintText` without a path keeps `<text>`).
      return { uri: encodeSegments(file.replace(/^\.\//u, '')), uriBaseId: SRCROOT };
    }
  }
  if (file.startsWith('<')) {
    return { uri: encodeURIComponent(file) };
  }
  return { uri: toFileUri(file) };
}

function region(message: Linter.LintMessage): Region | undefined {
  if (!Number.isInteger(message.line) || message.line < 1) {
    return undefined;
  }
  const result: Region = { startLine: message.line };
  if (Number.isInteger(message.column) && message.column >= 1) {
    result.startColumn = message.column;
  }
  if (message.endLine !== undefined && Number.isInteger(message.endLine) && message.endLine >= message.line) {
    result.endLine = message.endLine;
    if (message.endColumn !== undefined && Number.isInteger(message.endColumn) && message.endColumn >= 1) {
      result.endColumn = message.endColumn;
    }
  }
  return result;
}

function suppressionsOf(message: Linter.SuppressedLintMessage): Suppression[] {
  const list = Array.isArray(message.suppressions) ? message.suppressions : [];
  const mapped = list.map((entry): Suppression => {
    const suppression: Suppression = { kind: entry.kind === 'directive' ? 'inSource' : 'external' };
    const justification = typeof entry.justification === 'string' ? entry.justification.trim() : '';
    if (justification.length > 0) {
      suppression.justification = justification;
    }
    return suppression;
  });
  return mapped.length > 0 ? mapped : [{ kind: 'inSource' }];
}

/** Builds the SARIF 2.1.0 log for ESLint results. */
export function buildSarifLog(
  results: readonly ESLint.LintResult[],
  data?: Partial<ESLint.LintResultData> | null,
  options: SarifOptions = {},
): SarifLog {
  const cwd = options.cwd ?? data?.cwd ?? process.cwd();
  const absoluteUris = options.absoluteUris === true;
  const rulesMeta: RulesMeta = data?.rulesMeta ?? {};

  const rules: ReportingDescriptor[] = [];
  const ruleIndex = new Map<string, number>();
  const artifacts: { location: ArtifactLocation }[] = [];
  const artifactIndex = new Map<string, number>();
  const sarifResults: Result[] = [];
  const notifications: Notification[] = [];

  const indexRule = (id: string): number => {
    const known = ruleIndex.get(id);
    if (known !== undefined) {
      return known;
    }
    // Own keys only: a rule id such as `constructor` names nothing on a plain object.
    const meta = Object.hasOwn(rulesMeta, id) ? rulesMeta[id] : undefined;
    // A real rule that happens to carry one of these ids keeps its own meta.
    const core = meta === undefined ? CORE_RULES.get(id) : undefined;
    if (core !== undefined) {
      rules.push({ id, ...core });
      ruleIndex.set(id, rules.length - 1);
      return rules.length - 1;
    }
    const docs = meta?.docs as RuleDocs | undefined;
    const descriptor: ReportingDescriptor = { id };
    if (typeof docs?.description === 'string' && docs.description.length > 0) {
      descriptor.shortDescription = { text: docs.description };
    }
    if (typeof docs?.url === 'string' && /^https?:\/\//u.test(docs.url)) {
      descriptor.helpUri = docs.url;
    }
    const properties: Record<string, unknown> = {};
    if (typeof docs?.category === 'string') {
      properties.category = docs.category;
    }
    const tags = taxonomyTags(docs);
    if (tags.length > 0) {
      properties.tags = tags;
    }
    const severity = securitySeverity(docs);
    if (severity !== undefined) {
      properties['security-severity'] = severity;
    }
    if (Object.keys(properties).length > 0) {
      descriptor.properties = properties;
    }
    rules.push(descriptor);
    ruleIndex.set(id, rules.length - 1);
    return rules.length - 1;
  };

  const locate = (filePath: string, message: Linter.LintMessage): Location => {
    const location = artifactLocation(filePath, cwd, absoluteUris);
    const key = `${location.uriBaseId ?? ''}|${location.uri}`;
    let index = artifactIndex.get(key);
    if (index === undefined) {
      artifacts.push({ location: { ...location } });
      index = artifacts.length - 1;
      artifactIndex.set(key, index);
    }
    const physicalLocation: Location['physicalLocation'] = { artifactLocation: { ...location, index } };
    const span = region(message);
    if (span !== undefined) {
      physicalLocation.region = span;
    }
    return { physicalLocation };
  };

  const toResult = (filePath: string, message: Linter.LintMessage): Result => {
    const ruleId =
      typeof message.ruleId === 'string' && message.ruleId.length > 0 ? message.ruleId : coreRuleId(message);
    return {
      ruleId,
      ruleIndex: indexRule(ruleId),
      level: message.severity === 2 ? 'error' : 'warning',
      message: { text: message.message },
      locations: [locate(filePath, message)],
    };
  };

  for (const lintResult of results) {
    for (const message of lintResult.messages) {
      if (message.fatal === true) {
        notifications.push({
          level: 'error',
          message: { text: message.message },
          locations: [locate(lintResult.filePath, message)],
        });
        continue;
      }
      sarifResults.push(toResult(lintResult.filePath, message));
    }
    for (const message of lintResult.suppressedMessages ?? []) {
      sarifResults.push({ ...toResult(lintResult.filePath, message), suppressions: suppressionsOf(message) });
    }
  }

  const run: SarifLog['runs'][number] = {
    tool: { driver: { name: 'ESLint', informationUri: 'https://eslint.org', rules } },
    artifacts,
    results: sarifResults,
    invocations: [{ executionSuccessful: notifications.length === 0, toolConfigurationNotifications: notifications }],
  };
  if (!absoluteUris) {
    run.originalUriBaseIds = { [SRCROOT]: { uri: toFileUri(cwd, true) } };
  }
  return { $schema: SARIF_SCHEMA_URI, version: '2.1.0', runs: [run] };
}
