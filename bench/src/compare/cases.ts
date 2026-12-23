/**
 * The questions the comparison asks every tool: one per labelled line, safe
 * file, benchmark case or side of an advisory. Each says whether there is a
 * flaw of its class, and which finding would report it.
 */
import { existsSync, readFileSync } from 'node:fs';

import { loadCorpus } from '../corpus';
import { pathInside } from '../precision/fetch';
import { cachePath, SIDES } from '../replay/fetch';
import { functionSpans, nearTouched, touchedLines, type Span } from '../replay/locate';
import type { Manifest } from '../replay/manifest';
import { classesOf, type ClassId } from './classes';
import { advisorySource, answerKeyPath, corpusSource, inputFiles, parseAnswerKey, type CompareInputs, type SourcePlaces } from './inputs';

export const SETS = [
  { id: 'corpus', title: 'Our own corpus' },
  { id: 'advisories', title: 'Replayed advisories, in scope' },
  { id: 'advisories-out', title: 'Replayed advisories, out of scope for a single-file rule' },
  { id: 'advisories-restricted', title: 'Replayed advisories CodeQL may not be run on' },
  { id: 'benchproctor', title: 'BenchProctor' },
  { id: 'codeql', title: "CodeQL's own query tests" },
] as const;
export type SetId = (typeof SETS)[number]['id'];

/** Part of one file, and which of its places count. */
interface Region {
  readonly file: string;
  readonly holds: (line: number, column: number) => boolean;
}

export interface CompareCase {
  readonly id: string;
  readonly set: SetId;
  readonly classId: ClassId;
  readonly flaw: boolean;
  /**
   * A labelled line: a finding answers the nearest label of its class in the
   * file, if that is at most `within` lines away. Otherwise any finding of the
   * class in a region does.
   */
  readonly target: { readonly file: string; readonly line: number; readonly within: number } | { readonly regions: readonly Region[] };
}

/**
 * How far from a mark of CodeQL's tests a finding may start: tools anchor one
 * flaw on different nodes (the call, its argument, the start of the statement).
 * Those files hold flaws nobody marked too, so a finding far from every mark is
 * not taken for an answer to one.
 */
export const NEAR_LINES = 2;

/** An input that was not fetched, or whose cases could not be made. */
export interface MissingInput {
  readonly input: string;
  readonly reason: string;
}

const wholeFile = (file: string): Region => ({ file, holds: () => true });

/**
 * Our labels sit where our rules anchor, so a distance limit would count
 * another tool's report of the same flaw as a miss. A finding of the class
 * counts wherever it starts in the vulnerable file, as it does in the safe twin.
 */
export function corpusCases(corpusRoot: string): CompareCase[] {
  return loadCorpus(corpusRoot, ['security']).categories.flatMap((category) =>
    category.cases.flatMap((testCase): CompareCase[] => {
      const classId = category.config.cwe === null ? 'cookie-flags' : classesOf([Number(category.config.cwe.slice('CWE-'.length))])[0];
      if (classId === undefined) throw new Error(`${category.id}: ${category.config.cwe ?? 'no CWE'} belongs to no compared class`);
      const file = corpusSource(testCase.file);
      const id = `corpus/${testCase.file.slice('security/'.length, -'.case'.length)}`;
      if (testCase.kind === 'safe') return [{ id, set: 'corpus', classId, flaw: false, target: { regions: [wholeFile(file)] } }];
      // Two rules may be expected on one line; for another tool that is one flaw.
      return [...new Set(testCase.expects.map((label) => label.line))].map((line) => ({ id: `${id}:${line}`, set: 'corpus', classId, flaw: true, target: { file, line, within: Number.POSITIVE_INFINITY } }));
    }),
  );
}

export function benchProctorCases(inputs: CompareInputs, cache: string, sources: string, missing: MissingInput[]): CompareCase[] {
  return inputs.benchproctor.suites.flatMap((suite) => {
    const key = answerKeyPath(cache, inputs, suite);
    if (!existsSync(key)) {
      missing.push({ input: `benchproctor/${suite.path}`, reason: 'its answer key was not fetched, so all its cases are left out' });
      return [];
    }
    return parseAnswerKey(readFileSync(key, 'utf8'), suite.extension).flatMap((c): CompareCase[] => {
      const file = `open/benchproctor/${suite.path}/${c.file}`;
      const id = `benchproctor/${suite.path}/${c.name}`;
      if (!existsSync(pathInside(sources, file))) return [];
      return [{ id, set: 'benchproctor', classId: c.classId, flaw: c.flaw, target: { regions: [wholeFile(file)] } }];
    });
  });
}

/** A query that exists only in the test folder, so no released suite can answer its label. */
const TEST_ONLY_QUERIES: ReadonlySet<string> = new Set(['js/xss-additional-sources-dom-test']);

/**
 * The lines a CodeQL test marks as a flaw: `$ Alert`, also under `MISSING:`,
 * which says the flaw is there and the query does not see it. `SPURIOUS:` says
 * the query is wrong to report, so that is no flaw.
 */
export function alertLines(source: string): number[] {
  return source.split(/\r?\n/u).flatMap((text, index) => {
    const tags = /(?:\/\/|\/\*)\s*\$\s*(.*)$/u.exec(text)?.[1]?.split(/\s-\s|\s\/\//u)[0] ?? '';
    let spurious = false;
    for (const tag of tags.split(/\s+/u)) {
      if (tag === 'SPURIOUS:' || tag === 'MISSING:') spurious = tag === 'SPURIOUS:';
      const alert = /^Alert(?:\[([^\]]+)\])?(?:=.*)?(?:\*\/\}?)?$/u.exec(tag);
      if (alert !== null && !spurious && !TEST_ONLY_QUERIES.has(alert[1] ?? '')) return [index + 1];
    }
    return [];
  });
}

export function codeqlCases(inputs: CompareInputs, sources: string, missing: MissingInput[]): CompareCase[] {
  return inputs.codeqlTests.files.flatMap((path) => {
    if (path.endsWith('.json')) return [];
    const file = `open/codeql/${path}`;
    const [classId] = classesOf([Number(/^CWE-(\d+)\//u.exec(path)?.[1])]);
    if (classId === undefined) missing.push({ input: file, reason: 'in no compared class' });
    if (classId === undefined || !existsSync(pathInside(sources, file))) return [];
    return alertLines(readFileSync(pathInside(sources, file), 'utf8')).map(
      (line): CompareCase => ({ id: `codeql/${path}:${line}`, set: 'codeql', classId, flaw: true, target: { file, line, within: NEAR_LINES } }),
    );
  });
}

/**
 * Two cases per advisory: the vulnerable side holds the flaw, the fixed side
 * does not. Every tool is held to the replay's rule: only a finding near the
 * fix counts, or in the manifest's line ranges where it gives any.
 */
export function advisoryCases(inputs: CompareInputs, manifest: Manifest, replayCache: string, missing: MissingInput[]): CompareCase[] {
  return manifest.entries.flatMap((entry): CompareCase[] => {
    const [classId] = classesOf([Number(entry.cwe.slice('CWE-'.length))]);
    if (classId === undefined) return [];
    const regions: { before: Region[]; after: Region[] } = { before: [], after: [] };
    for (const file of entry.files) {
      const [before, after] = SIDES.map((side) => cachePath(replayCache, entry.id, side, file.path)).map((path) => (existsSync(path) ? readFileSync(path, 'utf8') : null));
      if (before === null || before === undefined || after === null || after === undefined) return [];
      const touched = touchedLines(before, after);
      for (const side of SIDES) {
        const place = advisorySource(inputs, entry.repo, entry.id, side, file.path);
        let spans: Span[];
        try {
          spans = functionSpans(side === 'before' ? before : after, place);
        } catch {
          missing.push({ input: `advisories/${entry.id}`, reason: `${file.path} does not parse` });
          return [];
        }
        const ranges = side === 'before' ? file.lines : undefined;
        regions[side].push({
          file: place,
          holds: (line, column) =>
            ranges === undefined ? nearTouched({ line, column: column - 1 }, spans, touched[side]) : ranges.some(([from, to]) => line >= from && line <= to),
        });
      }
    }
    const restricted = regions.before.some((region) => region.file.startsWith('restricted/'));
    const set = restricted ? 'advisories-restricted' : entry.scope === 'in' ? 'advisories' : 'advisories-out';
    return SIDES.map((side) => ({ id: `advisories/${entry.id}/${side}`, set, classId, flaw: side === 'before', target: { regions: regions[side] } }));
  });
}

/** The cases of every input set, and what is missing: each input file that was not laid out, helper files included, and what could not be read. */
export function allCases(inputs: CompareInputs, manifest: Manifest, places: SourcePlaces, sources: string): { readonly cases: CompareCase[]; readonly missing: MissingInput[] } {
  const missing = inputFiles(inputs, manifest, places)
    .filter((file) => !existsSync(pathInside(sources, file.source)))
    .map((file): MissingInput => ({ input: file.source, reason: `not fetched: ${file.loss}` }));
  const cases = [
    ...corpusCases(places.corpus),
    ...advisoryCases(inputs, manifest, places.replayCache, missing),
    ...benchProctorCases(inputs, places.compareCache, sources, missing),
    ...codeqlCases(inputs, sources, missing),
  ];
  return { cases, missing };
}
