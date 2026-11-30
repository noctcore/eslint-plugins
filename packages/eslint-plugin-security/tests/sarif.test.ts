import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import Ajv from 'ajv-draft-04';
import addFormats from 'ajv-formats';
import { ESLint, type Linter } from 'eslint';
import { afterEach, describe, expect, it } from 'vitest';

import plugin from '../src/index';
import formatSarif from '../src/sarif';
import {
  artifactLocation,
  buildSarifLog,
  CORE_RULE_ID,
  securitySeverity,
  taxonomyTags,
  toFileUri,
  UNUSED_DIRECTIVE_RULE_ID,
  type SarifLog,
} from '../src/sarif-log';

type Docs = { cwe?: readonly string[]; owasp?: readonly string[]; securitySeverity?: number };
type RuleWithDocs = { meta: { docs: Docs } };

const rules = Object.entries(plugin.rules as Record<string, RuleWithDocs>);

// The OASIS SARIF 2.1.0 schema (errata 01), an unchanged copy of
// https://docs.oasis-open.org/sarif/sarif/v2.1.0/errata01/os/schemas/sarif-schema-2.1.0.json
const schema = JSON.parse(
  readFileSync(fileURLToPath(new URL('./fixtures/sarif-schema-2.1.0.json', import.meta.url)), 'utf8'),
) as object;
const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv);
const validateSarif = ajv.compile(schema);

function expectValid(log: unknown): void {
  const valid = validateSarif(log);
  expect(validateSarif.errors ?? []).toEqual([]);
  expect(valid).toBe(true);
}

function message(overrides: Partial<Linter.LintMessage> = {}): Linter.LintMessage {
  return {
    ruleId: 'noctcore-security/no-shell-interpolation',
    severity: 2,
    message: 'Shell command built from a runtime value.',
    line: 3,
    column: 5,
    endLine: 3,
    endColumn: 20,
    ...overrides,
  } as Linter.LintMessage;
}

function lintResult(filePath: string, overrides: Partial<ESLint.LintResult> = {}): ESLint.LintResult {
  return {
    filePath,
    messages: [],
    suppressedMessages: [],
    errorCount: 0,
    fatalErrorCount: 0,
    warningCount: 0,
    fixableErrorCount: 0,
    fixableWarningCount: 0,
    usedDeprecatedRules: [],
    ...overrides,
  } as ESLint.LintResult;
}

const rulesMeta = Object.fromEntries(
  rules.map(([id, rule]) => [`noctcore-security/${id}`, rule.meta]),
) as unknown as ESLint.LintResultData['rulesMeta'];

const run = (log: SarifLog) => log.runs[0]!;

/** Every result names a rule, and its index points at the descriptor with that id. */
function expectEveryResultTiedToARule(log: SarifLog): void {
  const descriptors = run(log).tool.driver.rules;
  for (const result of run(log).results) {
    expect(typeof result.ruleId).toBe('string');
    expect(Number.isInteger(result.ruleIndex)).toBe(true);
    expect(descriptors[result.ruleIndex]?.id).toBe(result.ruleId);
  }
  expect(new Set(descriptors.map((descriptor) => descriptor.id)).size).toBe(descriptors.length);
}

describe('rule taxonomy', () => {
  it.each(rules)('%s names at least one CWE as CWE-<n>', (_id, rule) => {
    const cwe = rule.meta.docs.cwe ?? [];
    expect(cwe.length).toBeGreaterThan(0);
    for (const id of cwe) {
      expect(id).toMatch(/^CWE-\d+$/u);
    }
  });

  it.each(rules)('%s names its OWASP Top 10 category as A<nn>:2021', (_id, rule) => {
    const owasp = rule.meta.docs.owasp ?? [];
    expect(owasp.length).toBeGreaterThan(0);
    for (const id of owasp) {
      expect(id).toMatch(/^A\d{2}:2021$/u);
    }
  });

  it.each(rules)('%s has a security severity between 0 and 10', (_id, rule) => {
    const score = rule.meta.docs.securitySeverity;
    expect(typeof score).toBe('number');
    expect(score).toBeGreaterThanOrEqual(0);
    expect(score).toBeLessThanOrEqual(10);
  });
});

describe('taxonomyTags and securitySeverity', () => {
  it('pads CWE numbers to three digits the way code scanning tags them', () => {
    expect(taxonomyTags({ cwe: ['CWE-78', 'CWE-1004'], owasp: ['A03:2021'] })).toEqual([
      'security',
      'external/cwe/cwe-078',
      'external/cwe/cwe-1004',
      'external/owasp/a03:2021',
    ]);
  });

  it('returns nothing for docs without ids', () => {
    expect(taxonomyTags({ description: 'x' })).toEqual([]);
    expect(taxonomyTags(undefined)).toEqual([]);
  });

  it('writes the score with one decimal and drops scores out of range', () => {
    expect(securitySeverity({ securitySeverity: 9.8 })).toBe('9.8');
    expect(securitySeverity({ securitySeverity: 7 })).toBe('7.0');
    expect(securitySeverity({ securitySeverity: 11 })).toBeUndefined();
    expect(securitySeverity({ securitySeverity: '7' })).toBeUndefined();
    expect(securitySeverity(null)).toBeUndefined();
  });
});

describe('artifact locations', () => {
  it('is relative to a POSIX working directory under SRCROOT', () => {
    expect(artifactLocation('/repo/src/run.js', '/repo', false)).toEqual({
      uri: 'src/run.js',
      uriBaseId: 'SRCROOT',
    });
    expect(artifactLocation('/repo/src/a b#c.js', '/repo/', false)).toEqual({
      uri: 'src/a%20b%23c.js',
      uriBaseId: 'SRCROOT',
    });
  });

  it('is relative to a Windows working directory, with forward slashes and no case check', () => {
    expect(artifactLocation('C:\\Repo\\src\\run.js', 'c:\\repo', false)).toEqual({
      uri: 'src/run.js',
      uriBaseId: 'SRCROOT',
    });
  });

  it('is an absolute file URI outside the working directory or when asked', () => {
    expect(artifactLocation('/other/run.js', '/repo', false)).toEqual({ uri: 'file:///other/run.js' });
    expect(artifactLocation('/repo/src/run.js', '/repo', true)).toEqual({ uri: 'file:///repo/src/run.js' });
    expect(artifactLocation('C:\\repo\\src\\run.js', 'C:\\repo', true)).toEqual({
      uri: 'file:///C:/repo/src/run.js',
    });
    expect(artifactLocation('\\\\server\\share\\run.js', 'C:\\repo', false)).toEqual({
      uri: 'file://server/share/run.js',
    });
  });

  it('encodes a folder named like a drive letter, so a relative URI never reads as a scheme', () => {
    const location = artifactLocation('/repo/c:/x.js', '/repo', false);
    expect(location).toEqual({ uri: 'c%3A/x.js', uriBaseId: 'SRCROOT' });
    // Resolved against the base, it stays under the base: `c:/x.js` would parse with scheme `c`.
    expect(new URL(location.uri, 'file:///repo/').href).toBe('file:///repo/c%3A/x.js');
    expect(new URL('c:/x.js', 'file:///repo/').protocol).toBe('c:');
    expect(artifactLocation('/repo/src/D:/x.js', '/repo', false).uri).toBe('src/D%3A/x.js');
    expect(artifactLocation('/repo/a:b/x.js', '/repo', false).uri).toBe('a%3Ab/x.js');
  });

  it('keeps the colon only on the drive letter that starts an absolute Windows path', () => {
    expect(toFileUri('C:\\repo\\src\\run.js')).toBe('file:///C:/repo/src/run.js');
    expect(toFileUri('C:\\repo\\d:\\run.js')).toBe('file:///C:/repo/d%3A/run.js');
    expect(toFileUri('/repo/c:/x.js')).toBe('file:///repo/c%3A/x.js');
    expect(toFileUri('\\\\server\\share\\c:\\x.js')).toBe('file://server/share/c%3A/x.js');
    expect(artifactLocation('/other/c:/x.js', '/repo', false)).toEqual({ uri: 'file:///other/c%3A/x.js' });
    expect(artifactLocation('C:\\repo\\d:\\run.js', 'C:\\repo', false)).toEqual({
      uri: 'd%3A/run.js',
      uriBaseId: 'SRCROOT',
    });
  });

  it('compares Windows paths without case and keeps the casing of the file', () => {
    expect(artifactLocation('C:\\Repo\\Src\\Run.JS', 'c:\\repo', false)).toEqual({
      uri: 'Src/Run.JS',
      uriBaseId: 'SRCROOT',
    });
    // The same name in both: a letter whose lower case is longer changes nothing.
    expect(artifactLocation('C:\\\u0130stanbul\\app\\src\\run.js', 'c:\\\u0130stanbul\\APP', false)).toEqual({
      uri: 'src/run.js',
      uriBaseId: 'SRCROOT',
    });
  });

  it('does not match two Windows folders whose names only fold to the same text', () => {
    // `\u0130` lower-cases to `i` plus a combining dot: the same folded text as the
    // second name, one unit shorter, and a different folder on disk.
    const dotted = 'C:\\\u0130\\src\\run.js';
    const combining = 'C:\\i\u0307';
    expect(dotted.toLowerCase().startsWith(`${combining.toLowerCase()}\\`)).toBe(true);
    expect(artifactLocation(dotted, combining, false)).toEqual({ uri: 'file:///C:/%C4%B0/src/run.js' });
    expect(artifactLocation('C:\\i\u0307\\src\\run.js', 'C:\\\u0130', false)).toEqual({
      uri: 'file:///C:/i%CC%87/src/run.js',
    });
  });

  it('folds only ASCII letters, so a name the file system may treat as different stays absolute', () => {
    // An ASCII case difference is the same folder on Windows.
    expect(artifactLocation('C:\\REPO\\App\\a.js', 'c:\\repo\\app', false)).toEqual({ uri: 'a.js', uriBaseId: 'SRCROOT' });
    // Identical letters outside ASCII are the same folder too, beside an ASCII case difference.
    expect(artifactLocation('C:\\\u00C9t\u00E9\\SRC\\a.js', 'c:\\\u00C9t\u00E9\\src', false)).toEqual({
      uri: 'a.js',
      uriBaseId: 'SRCROOT',
    });
    // Pairs JavaScript folds to the same letter, in either order: dotless i and I, long s and S,
    // the Kelvin sign and k, accented and Greek pairs.
    expect('\u0131\u017F'.toUpperCase()).toBe('IS');
    expect('\u212A'.toLowerCase()).toBe('k');
    for (const [inFile, inCwd, encoded] of [
      ['\u0131', 'I', '%C4%B1'],
      ['I', '\u0131', 'I'],
      ['\u017F', 'S', '%C5%BF'],
      ['\u212A', 'k', '%E2%84%AA'],
      ['\u00E9', '\u00C9', '%C3%A9'],
      ['\u00C9', '\u00E9', '%C3%89'],
      ['\u03C3', '\u03A3', '%CF%83'],
    ] as const) {
      expect(artifactLocation(`C:\\${inFile}\\a.js`, `C:\\${inCwd}`, false), `${inFile} under ${inCwd}`).toEqual({
        uri: `file:///C:/${encoded}/a.js`,
      });
    }
  });

  it('reads an extended-length Windows path as the path it names', () => {
    expect(toFileUri('\\\\?\\C:\\repo\\a.js')).toBe('file:///C:/repo/a.js');
    expect(toFileUri('\\\\?\\C:\\repo', true)).toBe('file:///C:/repo/');
    expect(toFileUri('\\\\?\\UNC\\server\\share\\a.js')).toBe('file://server/share/a.js');
    expect(toFileUri('\\\\?\\unc\\server\\share\\a.js')).toBe('file://server/share/a.js');
    // With or without the prefix on either side, the file is found under the working directory.
    expect(artifactLocation('\\\\?\\C:\\repo\\src\\a.js', 'C:\\repo', false)).toEqual({ uri: 'src/a.js', uriBaseId: 'SRCROOT' });
    expect(artifactLocation('C:\\repo\\src\\a.js', '\\\\?\\C:\\repo', false)).toEqual({ uri: 'src/a.js', uriBaseId: 'SRCROOT' });
    expect(artifactLocation('\\\\?\\UNC\\server\\share\\src\\a.js', '\\\\server\\share', false)).toEqual({
      uri: 'src/a.js',
      uriBaseId: 'SRCROOT',
    });
    expect(artifactLocation('\\\\?\\C:\\other\\a.js', 'C:\\repo', false)).toEqual({ uri: 'file:///C:/other/a.js' });
    expect(artifactLocation('\\\\?\\C:\\repo\\a.js', 'C:\\repo', true)).toEqual({ uri: 'file:///C:/repo/a.js' });
    const log = buildSarifLog([lintResult('\\\\?\\C:\\repo\\a.js', { messages: [message()] })], {
      cwd: '\\\\?\\C:\\repo',
      rulesMeta,
    });
    expectValid(log);
    expect(run(log).originalUriBaseIds).toEqual({ SRCROOT: { uri: 'file:///C:/repo/' } });
    expect(run(log).results[0]?.locations[0]?.physicalLocation.artifactLocation.uri).toBe('a.js');
  });

  it('compares POSIX paths with case, and whole segments only', () => {
    expect(artifactLocation('/Repo/src/run.js', '/repo', false)).toEqual({ uri: 'file:///Repo/src/run.js' });
    expect(artifactLocation('/repository/run.js', '/repo', false)).toEqual({ uri: 'file:///repository/run.js' });
    expect(artifactLocation('/repo', '/repo', false)).toEqual({ uri: 'file:///repo' });
    expect(artifactLocation('/src/run.js', '/', false)).toEqual({ uri: 'src/run.js', uriBaseId: 'SRCROOT' });
    expect(artifactLocation('C:\\run.js', 'C:\\', false)).toEqual({ uri: 'run.js', uriBaseId: 'SRCROOT' });
  });

  it('turns directories into file URIs that end with a slash', () => {
    expect(toFileUri('/repo', true)).toBe('file:///repo/');
    expect(toFileUri('C:\\repo\\', true)).toBe('file:///C:/repo/');
  });
});

describe('buildSarifLog', () => {
  it('is checked against a schema that rejects a broken log', () => {
    const log = buildSarifLog([], { cwd: '/repo', rulesMeta: {} }) as unknown as Record<string, unknown>;
    expect(validateSarif({ ...log, version: '2.0.0' })).toBe(false);
    expect(validateSarif({ ...log, runs: [{ results: [] }] })).toBe(false);
  });

  it('writes an empty run with empty results and rules', () => {
    const log = buildSarifLog([], { cwd: '/repo', rulesMeta: {} });
    expectValid(log);
    expect(log.version).toBe('2.1.0');
    expect(run(log).results).toEqual([]);
    expect(run(log).tool.driver.rules).toEqual([]);
    expect(run(log).invocations).toEqual([{ executionSuccessful: true, toolConfigurationNotifications: [] }]);
    expect(run(log).originalUriBaseIds).toEqual({ SRCROOT: { uri: 'file:///repo/' } });
  });

  it('survives missing data', () => {
    const log = buildSarifLog([lintResult('/x/a.js', { messages: [message()] })], undefined, { cwd: '/x' });
    expectValid(log);
    expect(run(log).tool.driver.rules).toEqual([{ id: 'noctcore-security/no-shell-interpolation' }]);
  });

  it('describes each reported rule once, with tags and security severity', () => {
    const log = buildSarifLog(
      [
        lintResult('/repo/a.js', { messages: [message(), message({ line: 9 })] }),
        lintResult('/repo/b.js', { messages: [message({ ruleId: 'no-console', severity: 1 })] }),
      ],
      { cwd: '/repo', rulesMeta: { ...rulesMeta, 'no-console': { docs: { description: 'No console.' } } } },
    );
    expectValid(log);
    const [shell, consoleRule] = run(log).tool.driver.rules;
    expect(shell?.id).toBe('noctcore-security/no-shell-interpolation');
    expect(shell?.helpUri).toMatch(/^https:\/\//u);
    expect(shell?.properties).toEqual({
      tags: ['security', 'external/cwe/cwe-078', 'external/owasp/a03:2021'],
      'security-severity': '9.8',
    });
    expect(consoleRule).toEqual({ id: 'no-console', shortDescription: { text: 'No console.' } });
    expect(run(log).results.map((result) => [result.ruleIndex, result.level])).toEqual([
      [0, 'error'],
      [0, 'error'],
      [1, 'warning'],
    ]);
    expect(run(log).results[0]?.locations[0]).toEqual({
      physicalLocation: {
        artifactLocation: { uri: 'a.js', uriBaseId: 'SRCROOT', index: 0 },
        region: { startLine: 3, startColumn: 5, endLine: 3, endColumn: 20 },
      },
    });
    expect(run(log).artifacts).toEqual([
      { location: { uri: 'a.js', uriBaseId: 'SRCROOT' } },
      { location: { uri: 'b.js', uriBaseId: 'SRCROOT' } },
    ]);
  });

  it('files a message with no rule under a described rule, so every result has a valid ruleIndex', () => {
    const unusedDisable = message({
      ruleId: null,
      severity: 1,
      message: "Unused eslint-disable directive (no problems were reported from 'no-console').",
    });
    const unusedEnable = message({
      ruleId: null,
      severity: 1,
      message: 'Unused eslint-enable directive (no matching eslint-disable directives were found).',
    });
    const inlineConfig = message({
      ruleId: null,
      severity: 1,
      message: "Unused inline config ('no-console' is already configured to 'error').",
    });
    const ignored = message({
      ruleId: null,
      severity: 1,
      message: 'File ignored because of a matching ignore pattern.',
      line: undefined,
      column: undefined,
      endLine: undefined,
      endColumn: undefined,
    } as Partial<Linter.LintMessage>);
    const log = buildSarifLog(
      [
        lintResult('/repo/a.js', { messages: [message(), unusedDisable, inlineConfig, unusedEnable] }),
        lintResult('/repo/b.js', { messages: [ignored, message({ ruleId: '' })] }),
      ],
      { cwd: '/repo', rulesMeta },
    );
    expectValid(log);
    expectEveryResultTiedToARule(log);
    expect(run(log).results.map((result) => [result.ruleId, result.ruleIndex, result.level])).toEqual([
      ['noctcore-security/no-shell-interpolation', 0, 'error'],
      [UNUSED_DIRECTIVE_RULE_ID, 1, 'warning'],
      [CORE_RULE_ID, 2, 'warning'],
      [UNUSED_DIRECTIVE_RULE_ID, 1, 'warning'],
      [CORE_RULE_ID, 2, 'warning'],
      [CORE_RULE_ID, 2, 'error'],
    ]);
    expect(run(log).tool.driver.rules.slice(1)).toEqual([
      {
        id: 'eslint/unused-disable-directive',
        shortDescription: { text: 'An eslint-disable or eslint-enable comment that silences nothing.' },
        helpUri: 'https://eslint.org/docs/latest/use/configure/rules#report-unused-eslint-disable-comments',
      },
      { id: 'eslint/core', shortDescription: { text: 'A problem ESLint reports itself, outside any rule.' } },
    ]);
    // The message with no position still has a location, without a region.
    expect(run(log).results[4]?.locations[0]?.physicalLocation).toEqual({
      artifactLocation: { uri: 'b.js', uriBaseId: 'SRCROOT', index: 1 },
    });
  });

  it('keeps the meta of a real rule that carries one of the ids used for rule-less messages', () => {
    const log = buildSarifLog(
      [lintResult('/repo/a.js', { messages: [message({ ruleId: CORE_RULE_ID }), message({ ruleId: null })] })],
      { cwd: '/repo', rulesMeta: { [CORE_RULE_ID]: { docs: { description: 'A rule a plugin named.' } } } },
    );
    expectValid(log);
    expectEveryResultTiedToARule(log);
    expect(run(log).tool.driver.rules).toEqual([
      { id: CORE_RULE_ID, shortDescription: { text: 'A rule a plugin named.' } },
    ]);
  });

  it('describes a rule whose id is a name every object has like any other rule', () => {
    const ids = ['constructor', '__proto__', 'toString', 'hasOwnProperty'];
    const log = buildSarifLog(
      [lintResult('/repo/a.js', { messages: ids.map((ruleId) => message({ ruleId })) })],
      { cwd: '/repo', rulesMeta: { toString: { docs: { description: 'A rule named toString.' } } } },
    );
    expectValid(log);
    expectEveryResultTiedToARule(log);
    expect(run(log).tool.driver.rules).toEqual([
      { id: 'constructor' },
      { id: '__proto__' },
      { id: 'toString', shortDescription: { text: 'A rule named toString.' } },
      { id: 'hasOwnProperty' },
    ]);
    expect(run(log).results.map((result) => result.ruleIndex)).toEqual([0, 1, 2, 3]);
  });

  it('writes Windows results relative to the working directory', () => {
    const log = buildSarifLog([lintResult('D:\\work\\app\\src\\run.ts', { messages: [message()] })], {
      cwd: 'D:\\work\\app',
      rulesMeta,
    });
    expectValid(log);
    expect(run(log).originalUriBaseIds).toEqual({ SRCROOT: { uri: 'file:///D:/work/app/' } });
    expect(run(log).results[0]?.locations[0]?.physicalLocation.artifactLocation.uri).toBe('src/run.ts');
  });

  it('writes absolute URIs and no base ids when asked', () => {
    const log = buildSarifLog(
      [lintResult('/repo/a.js', { messages: [message()] })],
      { cwd: '/repo', rulesMeta },
      { absoluteUris: true },
    );
    expectValid(log);
    expect(run(log).originalUriBaseIds).toBeUndefined();
    expect(run(log).results[0]?.locations[0]?.physicalLocation.artifactLocation).toEqual({
      uri: 'file:///repo/a.js',
      index: 0,
    });
  });

  it('writes suppressed messages as suppressed results with the directive justification', () => {
    const suppressed = [
      { ...message(), suppressions: [{ kind: 'directive', justification: 'the branch name is validated upstream' }] },
      { ...message({ line: 7 }), suppressions: [{ kind: 'directive', justification: '' }] },
    ] as Linter.SuppressedLintMessage[];
    const log = buildSarifLog([lintResult('/repo/a.js', { suppressedMessages: suppressed })], {
      cwd: '/repo',
      rulesMeta,
    });
    expectValid(log);
    expect(run(log).results.map((result) => result.suppressions)).toEqual([
      [{ kind: 'inSource', justification: 'the branch name is validated upstream' }],
      [{ kind: 'inSource' }],
    ]);
  });

  it('writes fatal parse errors as configuration notifications and marks the run unsuccessful', () => {
    const fatal = message({ ruleId: null, fatal: true, message: 'Parsing error: Unexpected token' });
    const log = buildSarifLog([lintResult('/repo/broken.js', { messages: [fatal] })], { cwd: '/repo', rulesMeta });
    expectValid(log);
    expect(run(log).results).toEqual([]);
    expect(run(log).invocations[0]?.executionSuccessful).toBe(false);
    expect(run(log).invocations[0]?.toolConfigurationNotifications).toEqual([
      {
        level: 'error',
        message: { text: 'Parsing error: Unexpected token' },
        locations: [
          {
            physicalLocation: {
              artifactLocation: { uri: 'broken.js', uriBaseId: 'SRCROOT', index: 0 },
              region: { startLine: 3, startColumn: 5, endLine: 3, endColumn: 20 },
            },
          },
        ],
      },
    ]);
  });
});

describe('formatSarif with ESLint', () => {
  const lint = async (code: string, filePath: string): Promise<[ESLint.LintResult[], ESLint]> => {
    const eslint = new ESLint({
      overrideConfigFile: true,
      overrideConfig: [
        {
          linterOptions: { reportUnusedDisableDirectives: 'warn' },
          plugins: { 'noctcore-security': plugin },
          rules: { 'noctcore-security/no-shell-interpolation': 'error' },
        },
      ],
    });
    return [await eslint.lintText(code, { filePath }), eslint];
  };

  afterEach(() => {
    delete process.env.NOCTCORE_SARIF_ABSOLUTE_URIS;
  });

  it('writes a valid log with relative paths, tags, suppressions and parse errors', async () => {
    const [results, eslint] = await lint(
      [
        'exec(`git checkout ${branch}`);',
        '// eslint-disable-next-line noctcore-security/no-shell-interpolation -- branch is one of ours',
        'exec(`git checkout ${other}`);',
      ].join('\n'),
      'src/run.js',
    );
    const [broken] = await lint('const = ;', 'src/broken.js');
    const all = [...results, ...broken];
    const log = JSON.parse(
      formatSarif(all, { cwd: process.cwd(), rulesMeta: eslint.getRulesMetaForResults(all) }),
    ) as SarifLog;
    expectValid(log);
    expect(run(log).tool.driver.rules[0]?.properties?.tags).toEqual([
      'security',
      'external/cwe/cwe-078',
      'external/owasp/a03:2021',
    ]);
    expect(run(log).results.map((result) => result.locations[0]?.physicalLocation.artifactLocation.uri)).toEqual([
      'src/run.js',
      'src/run.js',
    ]);
    expect(run(log).results[1]?.suppressions).toEqual([
      { kind: 'inSource', justification: 'branch is one of ours' },
    ]);
    expect(run(log).invocations[0]?.executionSuccessful).toBe(false);
    expectEveryResultTiedToARule(log);
  });

  it('ties the unused eslint-disable warning ESLint reports with no rule to a rule', async () => {
    const [results, eslint] = await lint(
      [
        'exec(`git checkout ${branch}`);',
        '// eslint-disable-next-line noctcore-security/no-shell-interpolation -- nothing to silence here',
        'exec("git status");',
      ].join('\n'),
      'src/run.js',
    );
    expect(results[0]?.messages.map((entry) => entry.ruleId)).toEqual([
      'noctcore-security/no-shell-interpolation',
      null,
    ]);
    const log = JSON.parse(
      formatSarif(results, { cwd: process.cwd(), rulesMeta: eslint.getRulesMetaForResults(results) }),
    ) as SarifLog;
    expectValid(log);
    expectEveryResultTiedToARule(log);
    expect(run(log).results.map((result) => [result.ruleId, result.ruleIndex, result.level])).toEqual([
      ['noctcore-security/no-shell-interpolation', 0, 'error'],
      ['eslint/unused-disable-directive', 1, 'warning'],
    ]);
    expect(run(log).tool.driver.rules.map((descriptor) => descriptor.id)).toEqual([
      'noctcore-security/no-shell-interpolation',
      'eslint/unused-disable-directive',
    ]);
  });

  it('writes absolute URIs when NOCTCORE_SARIF_ABSOLUTE_URIS is set, and copes without data', async () => {
    const [results] = await lint('exec(`git checkout ${branch}`);', 'src/run.js');
    process.env.NOCTCORE_SARIF_ABSOLUTE_URIS = '1';
    const log = JSON.parse(formatSarif(results)) as SarifLog;
    expectValid(log);
    expect(run(log).results[0]?.locations[0]?.physicalLocation.artifactLocation.uri).toMatch(/^file:\/\/\//u);
    expect(run(log).originalUriBaseIds).toBeUndefined();
  });
});

describe('the built formatter', () => {
  const dist = (file: string): string => fileURLToPath(new URL(`../dist/${file}`, import.meta.url));

  it.each(['sarif.js', 'sarif.cjs'])('dist/%s loads as an ESLint formatter by path', async (file) => {
    expect(existsSync(dist(file)), `run \`bun run build\` before the tests: ${file} is missing`).toBe(true);
    const formatter = await new ESLint().loadFormatter(dist(file));
    const log = JSON.parse(await formatter.format([])) as SarifLog;
    expectValid(log);
    expect(run(log).results).toEqual([]);
  });
});
