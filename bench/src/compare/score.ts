/**
 * Holds every tool's findings against the same cases, and lists the cases our
 * rules and the other tools answer differently.
 */
import { scoreOf, type Counts } from '../metrics';
import type { Outcome } from '../score';
import { NEAR_LINES, type CompareCase, type SetId } from './cases';
import { CLASSES, classesOf, type ClassId } from './classes';
import type { Finding } from './sarif';
import { COLUMNS, type ColumnId, type ToolResult } from './tools';

/** Per case id: whether the tool reported it, or null when it has no rule for the class or did not read the code. */
export type Answers = ReadonlyMap<string, boolean | null>;

interface Label {
  readonly id: string;
  readonly line: number;
}

/** The labels a finding answers: the nearest one, or two at the same distance. A block full of labels is not answered by one finding. */
function nearestLabels(finding: Finding, labels: readonly Label[]): string[] {
  const away = (label: Label): number => Math.abs(label.line - finding.line);
  const distance = Math.min(...labels.map(away));
  return distance > NEAR_LINES ? [] : labels.filter((label) => away(label) === distance).map((label) => label.id);
}

/** Groups by file and class, the unit in which findings and labels meet. */
function group<T>(items: Iterable<readonly [file: string, classId: ClassId, item: T]>): (file: string, classId: ClassId) => readonly T[] {
  const groups = new Map<string, T[]>();
  for (const [file, classId, item] of items) {
    const key = `${classId} ${file}`;
    const found = groups.get(key);
    if (found === undefined) groups.set(key, [item]);
    else found.push(item);
  }
  return (file, classId) => groups.get(`${classId} ${file}`) ?? [];
}

export interface Scored {
  readonly answers: Answers;
  /** Findings in the CodeQL tests that are near no label, per class. Those files mark flaws only, so they are not counted as wrong. */
  readonly unlabelled: ReadonlyMap<ClassId, number>;
}

export function scoreTool(result: ToolResult, cases: readonly CompareCase[]): Scored {
  const findingsIn = group(result.findings.flatMap((f) => f.classes.map((classId) => [f.file, classId, f] as const)));
  const labelsIn = group(cases.flatMap((c) => ('line' in c.target ? [[c.target.file, c.classId, { id: c.id, line: c.target.line }] as const] : [])));

  const answered = new Set<string>();
  const unlabelled = new Map<ClassId, number>();
  for (const finding of result.findings) {
    const [testedClass] = classesOf([Number(/^open\/codeql\/CWE-(\d+)\//u.exec(finding.file)?.[1])]);
    for (const classId of finding.classes) {
      const labels = nearestLabels(finding, labelsIn(finding.file, classId));
      for (const id of labels) answered.add(id);
      if (labels.length === 0 && classId === testedClass) unlabelled.set(classId, (unlabelled.get(classId) ?? 0) + 1);
    }
  }

  const unread = new Set(result.unread);
  const answers = new Map<string, boolean | null>();
  for (const c of cases) {
    const files = 'line' in c.target ? [c.target.file] : c.target.regions.map((region) => region.file);
    const unseen = (result.column === 'codeql' && c.set === 'advisories-restricted') || files.some((file) => unread.has(file));
    if (unseen || !result.covers.includes(c.classId)) answers.set(c.id, null);
    else if ('line' in c.target) answers.set(c.id, answered.has(c.id));
    else answers.set(c.id, c.target.regions.some((region) => findingsIn(region.file, c.classId).some((f) => region.holds(f.line, f.column))));
  }
  return { answers, unlabelled };
}

function outcomeOf(flaw: boolean, reported: boolean): Outcome {
  if (flaw) return reported ? 'TP' : 'FN';
  return reported ? 'FP' : 'TN';
}

export interface Cell extends Counts {
  /** Detection minus false alarms, null for a set without safe cases. */
  readonly j: number | null;
  readonly unlabelled: number;
}

export interface Row {
  readonly set: SetId;
  readonly classId: ClassId;
  /** Null where the tool has no rule for the class or did not read the code: that is not a score of zero. */
  readonly cells: Readonly<Partial<Record<ColumnId, Cell | null>>>;
}

/** One row per input set and class that has cases, classes in the order of {@link CLASSES}. */
export function tabulate(cases: readonly CompareCase[], scored: ReadonlyMap<ColumnId, Scored>): Row[] {
  const sets = [...new Set(cases.map((c) => c.set))];
  return sets.flatMap((set) =>
    CLASSES.flatMap(({ id: classId }): Row[] => {
      const row = cases.filter((c) => c.set === set && c.classId === classId);
      if (row.length === 0) return [];
      const cells: Partial<Record<ColumnId, Cell | null>> = {};
      for (const [column, { answers, unlabelled }] of scored) {
        const outcomes = row.flatMap((c) => {
          const reported = answers.get(c.id) ?? null;
          return reported === null ? [] : [{ outcome: outcomeOf(c.flaw, reported) }];
        });
        const { tp, fn, fp, tn, j } = scoreOf(outcomes);
        cells[column] = outcomes.length === 0 ? null : { tp, fn, fp, tn, j, unlabelled: set === 'codeql' ? (unlabelled.get(classId) ?? 0) : 0 };
      }
      return [{ set, classId, cells }];
    }),
  );
}

export const KINDS = {
  'missed-by-us': 'a labelled flaw another tool reports and we do not',
  'false-alarm-by-us': 'a case labelled safe that we report and at least one other tool does not',
  'only-we-catch': 'a labelled flaw that we report and no other tool with a rule for it does',
  'only-we-are-silent': 'a case labelled safe that every other tool with a rule for it reports and we do not',
  'label-doubt': 'every tool with a rule for it, ours included, contradicts the label',
} as const;
export type Kind = keyof typeof KINDS;

export interface Disagreement {
  /** `<case id>#<kind>`: a case that starts to disagree in another way is a new entry. */
  readonly id: string;
  readonly kind: Kind;
  readonly set: SetId;
  readonly classId: ClassId;
  readonly flaw: boolean;
  readonly ours: boolean;
  /** The other tools that have a rule for the class. */
  readonly others: Readonly<Partial<Record<ColumnId, boolean>>>;
}

function kindOf(flaw: boolean, ours: boolean, others: readonly boolean[]): Kind | null {
  const someoneAgreesWithTheLabel = others.includes(flaw);
  if (ours !== flaw) {
    if (!someoneAgreesWithTheLabel) return 'label-doubt';
    return flaw ? 'missed-by-us' : 'false-alarm-by-us';
  }
  if (someoneAgreesWithTheLabel) return null;
  return flaw ? 'only-we-catch' : 'only-we-are-silent';
}

export interface Disagreements {
  readonly listed: readonly Disagreement[];
  /** Cases our rules answer as labelled and the other tools answer differently from each other. */
  readonly amongOthers: number;
}

/** Compares our every-rule run with the other tools, case by case. A case no other tool has a rule for says nothing. */
export function findDisagreements(cases: readonly CompareCase[], scored: ReadonlyMap<ColumnId, Scored>): Disagreements {
  const ours = scored.get('ours');
  const listed: Disagreement[] = [];
  let amongOthers = 0;
  for (const c of cases) {
    const own = ours?.answers.get(c.id) ?? null;
    const others: Partial<Record<ColumnId, boolean>> = {};
    for (const { id, tool } of COLUMNS) {
      const reported = tool === 'ours' ? null : (scored.get(id)?.answers.get(c.id) ?? null);
      if (reported !== null) others[id] = reported;
    }
    const values = Object.values(others);
    if (own === null || values.length === 0) continue;
    const kind = kindOf(c.flaw, own, values);
    if (kind !== null) listed.push({ id: `${c.id}#${kind}`, kind, set: c.set, classId: c.classId, flaw: c.flaw, ours: own, others });
    else if (new Set(values).size > 1) amongOthers++;
  }
  return { listed, amongOthers };
}

export const DECISIONS = ['rule-issue', 'corpus-case', 'out-of-scope', 'label-error'] as const;

/** A disagreement someone looked at, so later runs do not list it again. */
export interface TriagedDisagreement {
  readonly id: string;
  readonly decision: (typeof DECISIONS)[number];
  /** The issue, pull request or upstream report it led to; null when the decision needs none. */
  readonly link: string | null;
}

export function parseTriage(raw: unknown): TriagedDisagreement[] {
  if (!Array.isArray(raw)) throw new Error('bench/compare/triage.json must be a list');
  const kinds = Object.keys(KINDS);
  const seen = new Set<string>();
  return raw.map((item: unknown, index) => {
    const { id, decision, link } = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
    const problem = (text: string): Error => new Error(`bench/compare/triage.json, entry ${index}: ${text}`);
    if (typeof id !== 'string' || !kinds.some((kind) => id.endsWith(`#${kind}`))) throw problem('"id" must be the id of a listed disagreement');
    if (seen.has(id)) throw problem(`${id} is listed twice`);
    seen.add(id);
    const known = DECISIONS.find((d) => d === decision);
    if (known === undefined) throw problem(`"decision" must be one of ${DECISIONS.join(', ')}`);
    if (link !== null && !(typeof link === 'string' && link.startsWith('https://'))) throw problem('"link" must be an https URL or null');
    return { id, decision: known, link };
  });
}
