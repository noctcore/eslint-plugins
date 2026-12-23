/**
 * Reads a tool's SARIF log into the little the comparison needs: which rules
 * ran, and where each finding starts. Messages, descriptions and help texts
 * stay behind: what this returns goes into a public artifact, and the texts of
 * other tools' rules are not ours to publish.
 */
import { CLASSES, classesOf, cwesInTags, RULE_CWES, type ClassId } from './classes';

export interface Finding {
  readonly rule: string;
  /** Relative to the sources folder, with `/`. */
  readonly file: string;
  readonly line: number;
  /** 1-based. */
  readonly column: number;
  readonly classes: readonly ClassId[];
}

export interface ToolLog {
  /** How many rules ran. */
  readonly rules: number;
  /** The classes at least one of them looks for. */
  readonly covers: readonly ClassId[];
  readonly findings: readonly Finding[];
  /** Findings per rule that belongs to no compared class. */
  readonly unmapped: Readonly<Record<string, number>>;
}

interface Descriptor {
  readonly id?: string;
  readonly properties?: { readonly tags?: readonly unknown[] };
}

interface Component {
  readonly name?: string;
  readonly rules?: readonly Descriptor[];
}

interface SarifLocation {
  readonly physicalLocation?: {
    readonly artifactLocation?: { readonly uri?: string };
    readonly region?: { readonly startLine?: number; readonly startColumn?: number };
  };
}

interface SarifResult {
  readonly ruleId?: string;
  readonly ruleIndex?: number;
  readonly rule?: { readonly id?: string; readonly index?: number; readonly toolComponent?: { readonly index?: number } };
  readonly locations?: readonly SarifLocation[];
}

interface Notification {
  readonly descriptor?: { readonly id?: string };
  readonly locations?: readonly SarifLocation[];
}

export interface SarifInput {
  readonly runs?: readonly {
    readonly tool?: { readonly driver?: Component; readonly extensions?: readonly Component[] };
    readonly results?: readonly SarifResult[];
    readonly invocations?: readonly { readonly toolExecutionNotifications?: readonly Notification[] }[];
  }[];
}

export interface SarifOptions {
  /** The folder the tool saw the sources in. */
  readonly root: string;
  /** Shortens a rule id a tool builds from the path of its rule file. */
  readonly ruleName?: (id: string) => string;
  /** Rules that ran, for a log that lists only the ones that reported. */
  readonly rulesRun?: readonly Descriptor[];
}

/** The path of a SARIF URI below `root`: absolute, `file://` or already relative. */
export function sourcePath(uri: string, root: string): string {
  const path = decodeURIComponent(uri.replace(/^file:\/\//u, ''));
  return path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path.replace(/^\.\//u, '');
}

/** The files a tool's notifications of one kind point at. CodeQL tells this way what it read and what it could not. */
export function notifiedFiles(log: SarifInput, descriptor: string, root: string): string[] {
  const uris = (log.runs ?? [])
    .flatMap((run) => (run.invocations ?? []).flatMap((invocation) => invocation.toolExecutionNotifications ?? []))
    .filter((notification) => notification.descriptor?.id === descriptor)
    .flatMap((notification) => (notification.locations ?? []).flatMap((location) => location.physicalLocation?.artifactLocation?.uri ?? []));
  return [...new Set(uris.map((uri) => sourcePath(uri, root)))].sort();
}

export function readSarif(log: SarifInput, options: SarifOptions): ToolLog {
  const name = options.ruleName ?? ((id: string): string => id);
  const cwes = new Map<string, number[]>();
  const add = (descriptor: Descriptor): void => {
    if (descriptor.id === undefined) return;
    const id = name(descriptor.id);
    cwes.set(id, [...(cwes.get(id) ?? RULE_CWES[id] ?? []), ...cwesInTags(descriptor.properties?.tags ?? [])]);
  };
  for (const rule of options.rulesRun ?? []) add(rule);
  const findings: Finding[] = [];
  const unmapped: Record<string, number> = {};
  for (const run of log.runs ?? []) {
    const driver = run.tool?.driver;
    const extensions = run.tool?.extensions ?? [];
    for (const component of [driver, ...extensions]) for (const rule of component?.rules ?? []) add(rule);
    for (const result of run.results ?? []) {
      // `ruleIndex` counts in the driver; a rule of an extension is pointed at through `rule`.
      const component = result.rule?.toolComponent?.index === undefined ? driver : extensions[result.rule.toolComponent.index];
      const index = result.rule?.index ?? result.ruleIndex;
      const id = result.ruleId ?? result.rule?.id ?? (index === undefined ? undefined : component?.rules?.[index]?.id);
      if (id === undefined) throw new Error('a SARIF result names no rule');
      const rule = name(id);
      const classes = classesOf(cwes.get(rule) ?? RULE_CWES[rule] ?? []);
      if (classes.length === 0) unmapped[rule] = (unmapped[rule] ?? 0) + 1;
      const place = result.locations?.[0]?.physicalLocation;
      const uri = place?.artifactLocation?.uri;
      const line = place?.region?.startLine;
      if (classes.length === 0 || uri === undefined || line === undefined) continue;
      findings.push({ rule, file: sourcePath(uri, options.root), line, column: place?.region?.startColumn ?? 1, classes });
    }
  }
  const covered = new Set([...cwes.values()].flatMap(classesOf));
  return {
    rules: cwes.size,
    covers: CLASSES.map((c) => c.id).filter((id) => covered.has(id)),
    findings,
    unmapped: Object.fromEntries(Object.entries(unmapped).sort(([a], [b]) => (a < b ? -1 : 1))),
  };
}
