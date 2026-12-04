import type { IMetaRule, IViolation } from '@noctcore/harness';

import { DEFAULT_SKIP_DIRS, globFiles, readSourceText } from '../rules/shared';

/** What the project's env schema says about one environment. */
export type EnvValidation = { readonly ok: true } | { readonly ok: false; readonly message?: string };

/**
 * Validate one whole environment the way a production boot would (zod, Joi,
 * envalid, a hand-written check), sync or async. The rule never reads your
 * schema itself.
 */
export type EnvValidator = (env: Readonly<Record<string, string>>) => EnvValidation | Promise<EnvValidation>;

/** The committed files that hold secret-shaped values, by how their values are written. */
export interface EnvSecretSources {
  /** Globs of `KEY=value` files (`.env.example`). */
  readonly dotenv?: readonly string[];
  /** Globs of files with `KEY: value` lines (a workflow's `env:` block, a test fixture's env object). */
  readonly assignments?: readonly string[];
  /**
   * Globs of files whose every key-shaped run (64 hex characters, or a 43
   * character base64 body and its `=`) is tried in each `keySlots` key: test
   * fixtures, known-answer vectors, a secret scanner's allowlist.
   */
  readonly keyRuns?: readonly string[];
}

/** Options for {@link createEnvExampleSecretsRefusedInProdRule}. */
export interface EnvExampleSecretsRefusedInProdOptions {
  /** Rule id, for running more than one instance. Default `env-example-secrets-refused-in-prod`. */
  readonly id?: string;
  /** The project's env validator. Unset = inert: the rule reads nothing and reports nothing. */
  readonly validate?: EnvValidator;
  /**
   * A production environment the validator accepts, each committed value is
   * merged over it one key at a time. A function is called once per run, so it
   * can mint fresh secrets. Default `{}`.
   */
  readonly baseline?: Readonly<Record<string, string>> | (() => Readonly<Record<string, string>>);
  /** Where committed values are read from. Default none (inert). */
  readonly sources?: EnvSecretSources;
  /** Paths with any of these segments are skipped. Default `node_modules`, `.git`, `dist`, `.turbo`, `coverage`. */
  readonly skipDirs?: readonly string[];
  /** A regular expression (source text) a key must match to count as a secret. Default `SECRET|KEY|PASS|AUTH|TOKEN`. */
  readonly secretKeyPattern?: string;
  /** Only these keys are tried (the keys your schema declares). Default: every secret-named key. */
  readonly schemaKeys?: readonly string[];
  /** The keys a key-shaped run from `sources.keyRuns` is tried in. Default none. */
  readonly keySlots?: readonly string[];
  /** Key -> why its committed value may boot production (a boolean switch named like a secret, a public site key). */
  readonly waivers?: Readonly<Record<string, string>>;
  /** A refusal message that contains a committed value at least this long is reported as an echo. Default `6`. */
  readonly minEchoLength?: number;
  /** Path reported for a problem with the options themselves (a stale waiver, a refused baseline). Default `.`. */
  readonly registryFile?: string;
  /** Whether a violation fails CI. Default `true`. */
  readonly ciCritical?: boolean;
}

interface Candidate {
  readonly file: string;
  readonly line: number;
  readonly key: string;
  readonly value: string;
}

const DEFAULT_ID = 'env-example-secrets-refused-in-prod';
const DEFAULT_SECRET_KEY_PATTERN = 'SECRET|KEY|PASS|AUTH|TOKEN';
const DEFAULT_MIN_ECHO_LENGTH = 6;
const DOTENV_LINE = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/u;
const ASSIGNMENT_LINE = /^\s*([A-Z][A-Z0-9_]*):\s*(?:'([^']*)'|"([^"]*)"|([^\s#'"][^#]*?))\s*,?\s*(?:#.*)?$/u;
/** A key-shaped run, bounded on both sides by characters that could not extend it. */
const KEY_RUN = /(?<![0-9A-Za-z+/])(?:[0-9a-fA-F]{64}|[A-Za-z0-9+/]{43}=)(?![0-9A-Za-z+/=])/gu;

/**
 * A dotenv value as the `dotenv` package (16.x) parses it: a value opened by
 * `'`, `"` or a backtick runs to the matching quote (a backslash before one
 * keeps it inside, and stays in the value), anything after it is dropped, and
 * inside double quotes `\n` and `\r` become a line feed and a carriage return;
 * an unquoted value ends at the first `#`, whitespace before it or not, and is
 * trimmed.
 */
function unquoteDotenv(raw: string): string {
  const value = raw.trim();
  const quote = value[0];
  if (quote === "'" || quote === '"' || quote === '`') {
    for (let index = 1; index < value.length; index += 1) {
      if (value[index] === '\\') {
        index += 1;
        continue;
      }
      if (value[index] === quote) {
        const body = value.slice(1, index);
        return quote === '"' ? body.replaceAll('\\n', '\n').replaceAll('\\r', '\r') : body;
      }
    }
  }
  const hash = value.indexOf('#');
  return (hash === -1 ? value : value.slice(0, hash)).trim();
}

/** `KEY=value` lines of a dotenv file. */
function dotenvCandidates(file: string, text: string): Candidate[] {
  const out: Candidate[] = [];
  text.split('\n').forEach((raw, index) => {
    const match = DOTENV_LINE.exec(raw.trim());
    if (match?.[1] !== undefined && match[2] !== undefined) {
      out.push({ file, line: index + 1, key: match[1], value: unquoteDotenv(match[2]) });
    }
  });
  return out;
}

/** `KEY: value` lines, skipping an expression (`${{ secrets.X }}`, `${VAR}`, a call). */
function assignmentCandidates(file: string, text: string): Candidate[] {
  const out: Candidate[] = [];
  text.split('\n').forEach((raw, index) => {
    const match = ASSIGNMENT_LINE.exec(raw);
    const value = match?.[2] ?? match?.[3] ?? match?.[4];
    if (match?.[1] === undefined || value === undefined) return;
    if (value.includes('$') || value.includes('(')) return;
    out.push({ file, line: index + 1, key: match[1], value });
  });
  return out;
}

/** Every key-shaped run of a file, in every slot. A regex `\b` around one (a scanner allowlist) does not hide it. */
function keyRunCandidates(file: string, text: string, slots: readonly string[]): Candidate[] {
  const out: Candidate[] = [];
  const scanned = text.replace(/\\[bB]/gu, '  ');
  for (const match of scanned.matchAll(KEY_RUN)) {
    const line = text.slice(0, match.index).split('\n').length;
    for (const key of slots) out.push({ file, line, key, value: match[0] });
  }
  return out;
}

/**
 * Every secret value the repository commits is refused by the app's env schema
 * under production.
 *
 * Env examples, CI workflows, test fixtures and a secret scanner's allowlist
 * all hold secret-shaped values in plain text. Each one is public, so a
 * deployment that copied one has no secret at all. The rule feeds every
 * committed value back through the project's own validator, one key at a time
 * over an otherwise valid production environment, and reports a value that
 * boots, or a refusal whose message prints the value. A finding names the key
 * and the file, never the value.
 */
export function createEnvExampleSecretsRefusedInProdRule(options: EnvExampleSecretsRefusedInProdOptions = {}): IMetaRule {
  const id = options.id ?? DEFAULT_ID;
  const sources = options.sources ?? {};
  const skipDirs = options.skipDirs ?? DEFAULT_SKIP_DIRS;
  const schemaKeys = options.schemaKeys === undefined ? null : new Set(options.schemaKeys);
  const keySlots = options.keySlots ?? [];
  const waivers = options.waivers ?? {};
  const minEcho = options.minEchoLength ?? DEFAULT_MIN_ECHO_LENGTH;
  const registryFile = options.registryFile ?? '.';

  return {
    id,
    category: 'config',
    ciCritical: options.ciCritical ?? true,
    description:
      'Every secret value the repository commits (env examples, workflow env, fixtures, scanner allowlists) is refused by the env schema under production, and the refusal does not echo it.',
    async runAsync(ctx) {
      const validate = options.validate;
      if (validate === undefined) return [];
      const violations: IViolation[] = [];
      const report = (file: string, message: string, line?: number): void => {
        violations.push({ file, rule: id, message, ...(line === undefined ? {} : { line }) });
      };

      let secretName: RegExp;
      try {
        secretName = new RegExp(options.secretKeyPattern ?? DEFAULT_SECRET_KEY_PATTERN, 'u');
      } catch {
        report(registryFile, `\`secretKeyPattern\` is not a valid regular expression (${options.secretKeyPattern ?? ''}). Fix the option.`);
        return violations;
      }

      const baseline = typeof options.baseline === 'function' ? options.baseline() : (options.baseline ?? {});
      const check = async (env: Readonly<Record<string, string>>): Promise<EnvValidation | 'threw'> => {
        try {
          return await validate(env);
        } catch {
          return 'threw';
        }
      };
      const base = await check(baseline);
      if (base === 'threw' || !base.ok) {
        report(
          registryFile,
          'The production baseline is refused by the validator (or the validator threw on it), so no committed value can be tested on its own. Give `baseline` an environment a production boot accepts.',
        );
        return violations;
      }

      const read = (file: string): string => readSourceText(ctx.read, file) ?? '';
      const files = (globs: readonly string[] | undefined): string[] =>
        globFiles((pattern) => ctx.glob(pattern), globs ?? [], skipDirs);
      const candidates: Candidate[] = [
        ...files(sources.dotenv).flatMap((file) => dotenvCandidates(file, read(file))),
        ...files(sources.assignments).flatMap((file) => assignmentCandidates(file, read(file))),
        ...files(sources.keyRuns).flatMap((file) => keyRunCandidates(file, read(file), keySlots)),
      ];

      const waived = new Set<string>();
      const seen = new Set<string>();
      for (const { file, line, key, value } of candidates) {
        if (value === '' || !secretName.test(key)) continue;
        if (schemaKeys !== null && !schemaKeys.has(key)) continue;
        if (Object.hasOwn(waivers, key)) {
          waived.add(key);
          continue;
        }
        const fingerprint = `${key}\u0000${value}`;
        if (seen.has(fingerprint)) continue;
        seen.add(fingerprint);

        const where = `${file}:${String(line)}`;
        const result = await check({ ...baseline, [key]: value });
        if (result === 'threw') {
          report(
            file,
            `The validator threw on the ${key} value committed in ${where} instead of answering. Make it return a refusal, so a bad value reads as a finding and not a crash.`,
            line,
          );
        } else if (result.ok) {
          report(
            file,
            `The env schema accepts the ${key} value committed in ${where} under production. A committed value is public: refuse it in the schema (a denylist of committed values, or a strength check it fails), or, for a key that is not a secret, waive it with the reason.`,
            line,
          );
        } else if (value.length >= minEcho && (result.message ?? '').includes(value)) {
          report(
            file,
            `Refusing the ${key} value committed in ${where} prints that value in its message, which reaches stderr and the log pipeline. Give the refusal a message that names the key only.`,
            line,
          );
        }
      }

      for (const [key, reason] of Object.entries(waivers)) {
        if ((reason ?? '').trim() === '') {
          report(registryFile, `The waiver for ${key} gives no reason. Say why its committed value may boot production.`);
        }
        if (!waived.has(key)) {
          report(registryFile, `\`waivers\` waives ${key}, but no committed ${key} value is left to waive. Delete the stale waiver.`);
        }
      }
      return violations;
    },
  };
}
