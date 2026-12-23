/**
 * Summarises an advisory replay, renders it as Markdown, and holds it to a
 * committed baseline (`bench/advisories/baseline.json`).
 *
 * Rates count in-scope advisories only, at default options: the configured
 * outcomes of an entry with `options` are recorded and ratcheted on their own.
 * Out-of-scope advisories are linted
 * all the same and get their own columns, so a rule that catches one anyway
 * shows, and the tagging cannot hide anything: the case is still listed.
 */
import { percent, scoreOf, signedPercent, type Score } from '../metrics';
import type { Outcome } from '../score';
import { SCOPE_REASONS, type ScopeReason } from './manifest';
import type { ConfiguredOutcome, ReplayResult, RuleOutcome } from './score';

export interface ReplayRow extends Score {
  /** Advisories in this row, in and out of scope. */
  readonly advisories: number;
  readonly outOfScope: number;
  /** Out-of-scope advisories whose vulnerable code was reported anyway. */
  readonly outOfScopeDetected: number;
  /** Out-of-scope advisories whose fixed code was reported. */
  readonly outOfScopeFalseAlarms: number;
  /** In-scope advisories with a side that could not be fetched or parsed. */
  readonly unavailable: number;
}

export interface ReplaySummary {
  readonly advisories: number;
  readonly inScope: number;
  readonly outOfScope: Readonly<Record<string, number>>;
  readonly total: ReplayRow;
  readonly cwes: Readonly<Record<string, ReplayRow>>;
  readonly rules: Readonly<Record<string, ReplayRow>>;
}

/** One rule's or one CWE's verdict on one advisory. */
interface Verdict {
  readonly result: ReplayResult;
  readonly outcome: RuleOutcome;
}

/** A CWE's verdict: any of the category's rules reporting counts. */
function anyRule(result: ReplayResult): RuleOutcome {
  const outcomes = Object.values(result.rules);
  const side = (pick: (o: RuleOutcome) => Outcome | null, hit: Outcome, miss: Outcome): Outcome | null =>
    outcomes.some((o) => pick(o) === null) ? null : outcomes.some((o) => pick(o) === hit) ? hit : miss;
  return { before: side((o) => o.before, 'TP', 'FN'), after: side((o) => o.after, 'FP', 'TN') };
}

function row(verdicts: readonly Verdict[]): ReplayRow {
  const inScope = verdicts.filter((v) => v.result.scope === 'in');
  const out = verdicts.filter((v) => v.result.scope === 'out');
  const outcomes = inScope.flatMap((v) => [v.outcome.before, v.outcome.after]).filter((o): o is Outcome => o !== null);
  return {
    ...scoreOf(outcomes.map((outcome) => ({ outcome }))),
    advisories: verdicts.length,
    outOfScope: out.length,
    outOfScopeDetected: out.filter((v) => v.outcome.before === 'TP').length,
    outOfScopeFalseAlarms: out.filter((v) => v.outcome.after === 'FP').length,
    unavailable: inScope.filter((v) => v.outcome.before === null || v.outcome.after === null).length,
  };
}

function grouped(verdicts: readonly (Verdict & { readonly key: string })[]): Record<string, ReplayRow> {
  const keys = [...new Set(verdicts.map((v) => v.key))].sort();
  return Object.fromEntries(keys.map((key) => [key, row(verdicts.filter((v) => v.key === key))]));
}

export function summarize(results: readonly ReplayResult[]): ReplaySummary {
  const perCwe = results.map((result) => ({ result, outcome: anyRule(result), key: result.cwe }));
  const perRule = results.flatMap((result) =>
    Object.entries(result.rules).map(([rule, outcome]) => ({ result, outcome, key: rule })),
  );
  const outOfScope: Record<string, number> = {};
  for (const r of results) {
    if (r.scopeReason !== null) outOfScope[r.scopeReason] = (outOfScope[r.scopeReason] ?? 0) + 1;
  }
  return {
    advisories: results.length,
    inScope: results.filter((r) => r.scope === 'in').length,
    outOfScope,
    total: row(perCwe),
    cwes: grouped(perCwe),
    rules: grouped(perRule),
  };
}

// The committed baseline ------------------------------------------------------

export interface ReplayBaseline {
  readonly plugin: string;
  /** `<GHSA>#<rule>`: the outcome of each side. */
  readonly outcomes: Readonly<Record<string, RuleOutcome>>;
  /** `<GHSA>`: the scope the manifest gave the advisory when it was recorded. Absent from a baseline written before scopes were recorded. */
  readonly scopes?: Readonly<Record<string, Scope>>;
  /** `<GHSA>#<rule>`: the outcome with the manifest's options, and those options. Absent when no entry gives any. */
  readonly configured?: Readonly<Record<string, ConfiguredOutcome>>;
  readonly summary: ReplaySummary;
}

type Scope = ReplayResult['scope'];

/** A recorded outcome the manifest no longer produces: its advisory was dropped, or its `rules` no longer name the rule. */
export interface RemovedOutcome {
  readonly id: string;
  readonly before: Outcome | null;
  readonly after: Outcome | null;
}

export interface ScopeChange {
  readonly id: string;
  /** Null when the baseline holds outcomes for the advisory but no scope: the scope it had cannot be shown. */
  readonly from: Scope | null;
  readonly to: Scope;
}

/** A configured outcome recorded under other options than the manifest gives now; the two are not compared. */
export interface OptionChange {
  readonly id: string;
  readonly from: ConfiguredOutcome['options'];
  readonly to: ConfiguredOutcome['options'];
  /** The recorded outcome. */
  readonly before: Outcome | null;
  readonly after: Outcome | null;
}

export interface ReplayChange {
  readonly id: string;
  readonly side: 'before' | 'after';
  readonly from: Outcome | null;
  readonly to: Outcome | null;
}

export interface ReplayComparison {
  /** TP to FN (stopped catching a real advisory) or TN to FP (started reporting its fix). */
  readonly regressions: readonly ReplayChange[];
  readonly improvements: readonly ReplayChange[];
  /** A side recorded in the baseline that could not be linted this run: not a regression, not forgotten, and judged by {@link gateReplay}. */
  readonly unavailable: readonly ReplayChange[];
  readonly added: readonly string[];
  readonly removed: readonly string[];
  /**
   * The removed outcomes that were ever linted (a side is not null). Dropping
   * a TP or a TN ends a protection, and dropping an FN or an FP lifts the
   * rates, so each is the other way to hide a result.
   */
  readonly removedOutcomes: readonly RemovedOutcome[];
  /**
   * Advisories whose manifest scope differs from the recorded one, or whose
   * recorded scope is missing while their outcomes are not. A change to `out`
   * takes a case out of the rates.
   */
  readonly scopeChanges: readonly ScopeChange[];
  readonly optionChanges: readonly OptionChange[];
  readonly upToDate: boolean;
}

/** How a configured outcome's id reads apart from the default one of the same advisory and rule. */
const CONFIGURED = ' (configured)';

/** JSON with the keys of every object sorted, so only a change of value or array order tells two options apart. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_, v: unknown) =>
    typeof v === 'object' && v !== null && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

/** A recorded configured outcome, when it was recorded under these options and so says something about them. */
function recordedUnder(committed: ReplayBaseline | null, id: string, now: ConfiguredOutcome): ConfiguredOutcome | undefined {
  const was = committed?.configured?.[id];
  return was !== undefined && canonical(was.options) === canonical(now.options) ? was : undefined;
}

/** `now`, with each side this run could not lint taken from what was recorded. */
function carriedOver(now: RuleOutcome, was: RuleOutcome | undefined): RuleOutcome {
  return { before: now.before ?? was?.before ?? null, after: now.after ?? was?.after ?? null };
}

function sortedById<T>(entries: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(entries).sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * The outcomes to record: this run's, except that a side this run could not
 * lint keeps its committed value, so a flaky fetch never erases a result (a
 * configured outcome only one recorded under the same options). The
 * summary is computed from the outcomes written, carried-over ones included,
 * so the recorded totals never describe a run that linted less.
 */
export function buildReplayBaseline(
  plugin: string,
  results: readonly ReplayResult[],
  committed: ReplayBaseline | null,
): ReplayBaseline {
  const outcomes: Record<string, RuleOutcome> = {};
  const configured: Record<string, ConfiguredOutcome> = {};
  const written = results.map((result) => {
    const rules: Record<string, RuleOutcome> = {};
    for (const [rule, outcome] of Object.entries(result.rules)) {
      const id = `${result.id}#${rule}`;
      rules[rule] = outcomes[id] = carriedOver(outcome, committed?.outcomes[id]);
    }
    for (const [rule, now] of Object.entries(result.configured ?? {})) {
      const id = `${result.id}#${rule}`;
      configured[id] = { options: now.options, ...carriedOver(now, recordedUnder(committed, id, now)) };
    }
    return { ...result, rules };
  });
  const scopes = sortedById(Object.fromEntries(results.map((r) => [r.id, r.scope] as const)));
  return {
    plugin,
    outcomes: sortedById(outcomes),
    scopes,
    ...(Object.keys(configured).length === 0 ? {} : { configured: sortedById(configured) }),
    summary: summarize(written),
  };
}

const WORSE: Readonly<Record<string, Outcome>> = { TP: 'FN', TN: 'FP' };

/** Whether either side was ever linted, so there is a result to lose. */
function linted(o: { readonly before: Outcome | null; readonly after: Outcome | null } | undefined): boolean {
  return o !== undefined && (o.before !== null || o.after !== null);
}

export function compareReplay(committed: ReplayBaseline | null, results: readonly ReplayResult[]): ReplayComparison {
  const current = new Map<string, RuleOutcome>(
    results.flatMap((r) => Object.entries(r.rules).map(([rule, o]) => [`${r.id}#${rule}`, o] as const)),
  );
  const before = committed?.outcomes ?? {};
  const regressions: ReplayChange[] = [];
  const improvements: ReplayChange[] = [];
  const unavailable: ReplayChange[] = [];
  const added: string[] = [];
  const removed: string[] = [];
  const removedOutcomes: RemovedOutcome[] = [];
  const optionChanges: OptionChange[] = [];
  const compareSides = (id: string, was: RuleOutcome, now: RuleOutcome): void => {
    for (const side of ['before', 'after'] as const) {
      const from = was[side];
      const to = now[side];
      if (from === to) continue;
      const change = { id, side, from, to };
      if (to === null) unavailable.push(change);
      else if (from !== null && WORSE[from] === to) regressions.push(change);
      else improvements.push(change);
    }
  };
  const drop = (id: string, was: RuleOutcome | undefined): void => {
    removed.push(id);
    if (linted(was)) removedOutcomes.push({ id, before: was?.before ?? null, after: was?.after ?? null });
  };
  for (const [id, now] of current) {
    const was = before[id];
    if (was === undefined) added.push(id);
    else compareSides(id, was, now);
  }
  for (const id of Object.keys(before)) if (!current.has(id)) drop(id, before[id]);

  const configured = new Map<string, ConfiguredOutcome>(
    results.flatMap((r) => Object.entries(r.configured ?? {}).map(([rule, o]) => [`${r.id}#${rule}`, o] as const)),
  );
  const recordedConfigured = committed?.configured ?? {};
  for (const [id, now] of configured) {
    const was = recordedConfigured[id];
    if (was === undefined) added.push(id + CONFIGURED);
    else if (canonical(was.options) === canonical(now.options)) compareSides(id + CONFIGURED, was, now);
    else optionChanges.push({ id: id + CONFIGURED, from: was.options, to: now.options, before: was.before, after: was.after });
  }
  for (const id of Object.keys(recordedConfigured)) if (!configured.has(id)) drop(id + CONFIGURED, recordedConfigured[id]);

  const recordedScopes = committed?.scopes ?? {};
  // Advisories the baseline has linted before: one of these without a recorded scope is not a new advisory.
  const known = new Set(Object.keys(before).filter((id) => linted(before[id])).map((id) => id.slice(0, id.indexOf('#'))));
  const scopeChanges = results.flatMap((r) => {
    const from = recordedScopes[r.id] ?? null;
    return from === r.scope || (from === null && !known.has(r.id)) ? [] : [{ id: r.id, from, to: r.scope }];
  });
  const scopesRecorded = results.every((r) => recordedScopes[r.id] !== undefined);
  const changes =
    regressions.length + improvements.length + added.length + removed.length + scopeChanges.length + optionChanges.length;
  return {
    regressions,
    improvements,
    unavailable,
    added,
    removed,
    removedOutcomes,
    scopeChanges,
    optionChanges,
    // A baseline that lacks the scope of any advisory cannot show a flip of it, so it is out of date until it records them all.
    upToDate: committed !== null && scopesRecorded && changes === 0,
  };
}

// The gate ----------------------------------------------------------------------

/**
 * How many advisories a run may fail to fetch and still vouch for the rest:
 * a flaky download or two, not an outage.
 */
export const UNAVAILABLE_TOLERANCE = 2;

export interface ReplayGate {
  /** Why this run cannot vouch for the baseline. Any one of them fails `--check`. */
  readonly failures: readonly string[];
  /** Advisories not linted this run that the tolerance covers: their recorded outcomes stand. */
  readonly tolerated: readonly string[];
}

/**
 * What a run could not tell. An advisory with a side that was not linted has
 * no outcome, so it can hide a regression; the ratchet only lets that pass
 * when it is a download or two with a recorded outcome to fall back on.
 *
 * - A file that does not parse fails the run, always: the parser and its
 *   config are this repository's, so a parse error is ours, and one parser
 *   change can take the outcome of every advisory away at once.
 * - More than {@link UNAVAILABLE_TOLERANCE} advisories with a file that could
 *   not be fetched fail the run: that is an outage, and the run linted too
 *   little to say anything. Advisories in and out of scope count alike, since
 *   the ratchet holds both.
 * - An advisory that could not be fetched and has no recorded outcome for a
 *   side fails the run: nothing has ever vouched for it. A configured outcome
 *   recorded under other options than this run's does not count as one.
 */
export function gateReplay(results: readonly ReplayResult[], committed: ReplayBaseline | null): ReplayGate {
  const failures: string[] = [];
  for (const r of results) {
    for (const p of r.problems) {
      if (p.kind === 'unparsed') failures.push(`${r.id} ${p.side} ${p.path} does not parse (${p.detail})`);
    }
  }
  const unfetched = results.filter((r) => r.problems.some((p) => p.kind === 'unavailable'));
  const ids = unfetched.map((r) => r.id);
  if (ids.length > UNAVAILABLE_TOLERANCE) {
    failures.push(
      `${ids.length} advisories could not be fetched, more than the ${UNAVAILABLE_TOLERANCE} a flaky download may cost: ${ids.join(', ')}`,
    );
  }
  for (const r of unfetched) {
    const lost = (now: RuleOutcome, was: RuleOutcome | undefined): boolean =>
      (now.before === null && (was?.before ?? null) === null) || (now.after === null && (was?.after ?? null) === null);
    const unrecorded =
      Object.entries(r.rules).some(([rule, now]) => lost(now, committed?.outcomes[`${r.id}#${rule}`])) ||
      Object.entries(r.configured ?? {}).some(([rule, now]) => lost(now, recordedUnder(committed, `${r.id}#${rule}`, now)));
    if (unrecorded) failures.push(`${r.id} could not be fetched and the baseline records no outcome to keep for it`);
  }
  return { failures, tolerated: ids.length > UNAVAILABLE_TOLERANCE ? [] : ids };
}

/**
 * Manifest edits that take a recorded result out of the ratchet without any
 * outcome getting worse: a dropped advisory, a narrowed `rules` list or
 * dropped or changed `options` whose outcome was ever linted, and a scope changed to `out` from `in` or from a
 * scope the baseline does not record (deleting the recorded scope must not be
 * a way around the flip).
 */
function manifestEdits(comparison: ReplayComparison): string[] {
  return [
    ...comparison.removedOutcomes.map((o) => `removed ${o.id}: was ${o.before ?? 'n/a'} before, ${o.after ?? 'n/a'} after`),
    ...comparison.scopeChanges.filter((c) => c.to === 'out').map((c) => `scope ${c.id}: ${c.from ?? 'not recorded'} -> out`),
    ...comparison.optionChanges
      .filter(linted)
      .map((c) => `options ${c.id}: was ${c.before ?? 'n/a'} before, ${c.after ?? 'n/a'} after with ${canonical(c.from)}`),
  ];
}

export interface ReplayMode {
  readonly check: boolean;
  readonly update: boolean;
  readonly allowRegressions: boolean;
}

export interface ReplayVerdict {
  /** False when the command must exit 1. */
  readonly ok: boolean;
  /** Whether `--update` may rewrite the baseline. */
  readonly write: boolean;
  /** Whether the lines name something wrong, also when a plain run exits 0 on it. */
  readonly problem: boolean;
  readonly lines: readonly string[];
}

/**
 * The outcome of a run: what to print, whether to exit 1, whether to write the
 * baseline. Anything the run could not tell counts against it, never for it,
 * and so does a manifest edit that drops a recorded outcome, changes the options
 * it was recorded under or moves a case out of scope: `--update` records those only with `--allow-regressions`.
 * A plain run (no `--check`, no `--update`) reports the same lines and exits 0.
 */
export function judgeReplay(comparison: ReplayComparison, gate: ReplayGate, mode: ReplayMode): ReplayVerdict {
  const regressions = comparison.regressions.map((c) => `regression ${c.id} ${c.side}: ${c.from ?? 'n/a'} -> ${c.to ?? 'n/a'}`);
  const edits = manifestEdits(comparison);
  const blockers = [...regressions, ...gate.failures.map((f) => `not linted: ${f}`), ...edits];
  const indent = (lines: readonly string[]): string[] => lines.map((line) => `  ${line}`);
  if (mode.update) {
    if (blockers.length > 0 && !mode.allowRegressions) {
      return {
        ok: false,
        write: false,
        problem: true,
        lines: [
          `Refusing to update: ${blockers.length} problem(s) would be recorded as the new baseline.`,
          ...indent(blockers),
          'Fix them, or pass --allow-regressions to record them on purpose.',
        ],
      };
    }
    const recorded = blockers.length === 0 ? [] : [`Recording ${blockers.length} problem(s) on purpose (--allow-regressions):`, ...indent(blockers)];
    return { ok: true, write: true, problem: blockers.length > 0, lines: recorded };
  }
  if (regressions.length > 0) {
    return {
      ok: !mode.check,
      write: false,
      problem: true,
      lines: [`Replay ratchet failed: ${regressions.length} outcome(s) got worse than bench/advisories/baseline.json.`, ...indent(regressions)],
    };
  }
  if (gate.failures.length > 0) {
    return {
      ok: !mode.check,
      write: false,
      problem: true,
      lines: [
        `Replay ratchet failed: this run could not tell whether ${gate.failures.length === 1 ? 'an outcome' : 'outcomes'} got worse.`,
        ...indent(gate.failures),
      ],
    };
  }
  if (edits.length > 0) {
    return {
      ok: !mode.check,
      write: false,
      problem: true,
      lines: [
        `Replay ratchet failed: the manifest takes ${edits.length} recorded outcome(s) out of the ratchet.`,
        ...indent(edits),
        'Restore them in bench/advisories/manifest.json, or record the change on purpose with `bun run bench:replay --update --allow-regressions`.',
      ],
    };
  }
  if (!comparison.upToDate) {
    return {
      ok: !mode.check,
      write: false,
      problem: true,
      lines: ['bench/advisories/baseline.json is out of date (no regressions). Run `bun run bench:replay --update`.'],
    };
  }
  const tolerated =
    gate.tolerated.length === 0 ? '' : ` ${gate.tolerated.length} advisory(ies) could not be fetched and keep their recorded outcomes: ${gate.tolerated.join(', ')}.`;
  return { ok: true, write: false, problem: false, lines: [`Replay ratchet: no regressions, baseline up to date.${tolerated}`] };
}

// Markdown ----------------------------------------------------------------------

const HEAD = '| Advisories | Out of scope | Unavailable | Detected | Missed | False alarms | Clean after | Detection | False-alarm rate | J | Out of scope: detected / false alarms |';
const RULE = '| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |';

function cells(r: ReplayRow): string {
  return `${r.advisories} | ${r.outOfScope} | ${r.unavailable} | ${r.tp} | ${r.fn} | ${r.fp} | ${r.tn} | ${percent(r.detection)} | ${percent(r.falseAlarm)} | ${signedPercent(r.j)} | ${r.outOfScopeDetected} / ${r.outOfScopeFalseAlarms} |`;
}

function where(result: ReplayResult, path: string, line?: number): string {
  return `${result.repo}/${path}${line === undefined ? '' : `:${line}`}`;
}

export function renderReplayMarkdown(
  results: readonly ReplayResult[],
  summary: ReplaySummary,
  comparison: ReplayComparison | null,
  pluginVersion: string,
  gate: ReplayGate | null = null,
): string {
  const lines: string[] = ['# Advisory replay', ''];
  lines.push(
    `${summary.advisories} published npm advisories, linted at the commit before the fix and at the fix with \`@noctcore/eslint-plugin-security\` ${pluginVersion}, using the corpus category's rules for each CWE. **Detected**: a rule reports the vulnerable file. **False alarms**: a rule still reports the fixed file. Rates count the ${summary.inScope} in-scope advisories; out-of-scope ones (the rules cannot see them in principle) are linted too and shown in the last column.`,
    '',
    '## Per CWE',
    '',
    `| CWE ${HEAD}`,
    `| --- ${RULE}`,
  );
  for (const [cwe, r] of Object.entries(summary.cwes)) lines.push(`| ${cwe} | ${cells(r)}`);
  lines.push(`| **all** | ${cells(summary.total)}`);
  lines.push('', '## Per rule', '', `| Rule ${HEAD}`, `| --- ${RULE}`);
  for (const [rule, r] of Object.entries(summary.rules)) lines.push(`| \`${rule}\` | ${cells(r)}`);

  lines.push('', '## Out of scope', '', '| Reason | Advisories | Meaning |', '| --- | ---: | --- |');
  for (const [reason, meaning] of Object.entries(SCOPE_REASONS)) {
    lines.push(`| ${reason} | ${summary.outOfScope[reason] ?? 0} | ${meaning} |`);
  }

  const inScope = results.filter((r) => r.scope === 'in');
  const misses = inScope.flatMap((r) =>
    Object.entries(r.rules)
      .filter(([, o]) => o.before === 'FN')
      .map(([rule]) => `- \`${rule}\` missed ${r.id} (${r.package}, ${r.cwe}): ${r.files.map((f) => where(r, f)).join(', ')}. ${r.note}`),
  );
  lines.push('', `## Missed advisories, in scope (${misses.length})`, '', ...misses);

  const alarms = inScope.flatMap((r) =>
    r.reports
      .filter((rep) => rep.side === 'after' && rep.related)
      .map((rep) => `- \`${rep.rule}\` on ${r.id} (${r.package}) after the fix: ${where(r, rep.path, rep.line)}: ${rep.message}`),
  );
  lines.push('', `## False alarms on fixed code, in scope (${alarms.length} reports)`, '', ...alarms);

  const caught = inScope.flatMap((r) =>
    r.reports
      .filter((rep) => rep.side === 'before' && rep.related)
      .map((rep) => `- \`${rep.rule}\` on ${r.id} (${r.package}): ${where(r, rep.path, rep.line)}`),
  );
  lines.push('', `## Detections on vulnerable code, in scope (${caught.length} reports)`, '', ...caught);

  const named = results.flatMap((r) =>
    Object.entries(r.configured ?? {}).flatMap(([rule, o]) => [
      `- \`${rule}\` on ${r.id} (${r.package}) with \`${canonical(o.options)}\`, by default: ${r.rules[rule]?.before ?? 'n/a'} before, ${r.rules[rule]?.after ?? 'n/a'} after; configured: ${o.before ?? 'n/a'} before, ${o.after ?? 'n/a'} after. ${r.note}`,
      ...(r.configuredReports ?? [])
        .filter((rep) => rep.rule === rule && rep.related)
        .map((rep) => `  - ${rep.side} ${where(r, rep.path, rep.line)}: ${rep.message}`),
    ]),
  );
  lines.push('', '## Detected when the source is named (not in the rates)', '', ...named);

  const out = results.filter((r) => r.scope === 'out');
  lines.push('', `## Out-of-scope advisories (${out.length})`, '');
  for (const r of out) {
    const verdict = anyRule(r);
    lines.push(`- ${r.id} (${r.package}, ${r.cwe}) ${r.scopeReason as ScopeReason}: ${r.note} Before: ${verdict.before ?? 'n/a'}, after: ${verdict.after ?? 'n/a'}.`);
  }

  const problems = results.flatMap((r) => r.problems.map((p) => `- ${r.id} ${p.side} ${p.path}: ${p.kind} (${p.detail})`));
  if (problems.length > 0) lines.push('', `## Not linted (${problems.length})`, '', ...problems);

  if (comparison !== null) {
    const list = (label: string, changes: readonly ReplayChange[]): void => {
      lines.push(`- ${label}: ${changes.length}`);
      for (const c of changes) lines.push(`  - \`${c.id}\` ${c.side}: ${c.from ?? 'n/a'} -> ${c.to ?? 'n/a'}`);
    };
    lines.push('', '## Against the committed replay baseline', '');
    list('Regressions', comparison.regressions);
    list('Improvements', comparison.improvements);
    list('Could not be linted this run', comparison.unavailable);
    lines.push(`- New: ${comparison.added.length}`, `- Removed: ${comparison.removed.length}`);
    lines.push(`- Removed with a recorded outcome (needs \`--allow-regressions\` to record): ${comparison.removedOutcomes.length}`);
    for (const o of comparison.removedOutcomes) lines.push(`  - \`${o.id}\`: was ${o.before ?? 'n/a'} before, ${o.after ?? 'n/a'} after`);
    lines.push(`- Scope changes (a change to out needs \`--allow-regressions\` to record): ${comparison.scopeChanges.length}`);
    for (const c of comparison.scopeChanges) lines.push(`  - \`${c.id}\`: ${c.from ?? 'not recorded'} -> ${c.to}`);
    lines.push(`- Option changes (needs \`--allow-regressions\` to record over a linted outcome): ${comparison.optionChanges.length}`);
    for (const c of comparison.optionChanges) lines.push(`  - \`${c.id}\`: ${canonical(c.from)} -> ${canonical(c.to)}`);
    lines.push(`- Baseline up to date: ${comparison.upToDate ? 'yes' : 'no'}`);
  }
  if (gate !== null) {
    lines.push('', `## What this run could not tell (${gate.failures.length})`, '');
    if (gate.failures.length === 0) lines.push('Nothing: every outcome above was linted, or is a recorded one kept for a download that failed.');
    else lines.push('Each of these fails `--check`: an advisory that was not linted can hide a regression.', '', ...gate.failures.map((f) => `- ${f}`));
    if (gate.tolerated.length > 0) {
      lines.push('', `Not fetched this run, recorded outcomes kept (at most ${UNAVAILABLE_TOLERANCE} are tolerated): ${gate.tolerated.join(', ')}.`);
    }
  }
  return `${lines.join('\n')}\n`;
}
