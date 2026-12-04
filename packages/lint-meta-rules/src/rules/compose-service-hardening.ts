import type { IMetaRule, IViolation } from '@noctcore/harness';
import { isMap, isScalar, LineCounter, parseDocument } from 'yaml';

import { DEFAULT_COMPOSE_GLOBS } from './service-image-digest-pin';
import { DEFAULT_SKIP_DIRS, globFiles } from './shared';

/** The checks a service can be exempted from, by name. */
export type ComposeHardeningCheck = 'noNewPrivileges' | 'capDropAll' | 'readOnly' | 'privileged' | 'hostNamespaces';

/** Compose file -> service -> check -> reason. */
export type ComposeHardeningExemptions = Readonly<
  Record<string, Readonly<Record<string, Readonly<Partial<Record<ComposeHardeningCheck, string>>>>>>
>;

/**
 * Options for {@link createComposeServiceHardeningRule}.
 *
 * The two core checks (`no-new-privileges`, `cap_drop: [ALL]`) always run; the
 * three stricter ones are separate switches, off by default.
 */
export interface ComposeServiceHardeningOptions {
  /** Globs of the compose files to check. Default every `compose` / `docker-compose` `.yml` / `.yaml` at any depth, as `service-image-digest-pin` finds them. */
  readonly composeGlobs?: readonly string[];
  /** A compose path with any of these segments is skipped. Default `node_modules`, `.git`, `dist`, `.turbo`, `coverage`. */
  readonly skipDirs?: readonly string[];
  /**
   * The capabilities a `cap_add` list may name back (`CHOWN`, `NET_BIND_SERVICE`;
   * a `CAP_` prefix and case are ignored). Default: any explicit `cap_add` list
   * is allowed.
   */
  readonly allowedCapabilities?: readonly string[];
  /** Also require `read_only: true` (a read-only root filesystem). Default `false`. */
  readonly requireReadOnly?: boolean;
  /** Also refuse `privileged: true`. Default `false`. */
  readonly forbidPrivileged?: boolean;
  /** Also refuse `network_mode`, `pid`, `ipc`, `uts`, `userns_mode` or `cgroup` set to `host`. Default `false`. */
  readonly forbidHostNamespaces?: boolean;
  /** File -> service -> check -> the reason that service may skip it. An exemption that is not needed is reported. Default none. */
  readonly exemptions?: ComposeHardeningExemptions;
  /** Whether a violation fails CI. Default `true`. */
  readonly ciCritical?: boolean;
}

const RULE_ID = 'compose-service-hardening';
const NO_NEW_PRIVILEGES = /^no-new-privileges(?:[:=]true)?$/iu;
const HOST_NAMESPACES = ['network_mode', 'pid', 'ipc', 'uts', 'userns_mode', 'cgroup'] as const;

/** The items of a compose list key, as strings. */
function listOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item).trim());
  if (typeof value === 'string') return [value.trim()];
  return [];
}

/** A capability name as Docker compares it: upper case, no `CAP_` prefix. */
function capability(name: string): string {
  return name.toUpperCase().replace(/^CAP_/u, '');
}

function isTrue(value: unknown): boolean {
  return value === true || value === 'true';
}

/** What each check finds wrong with a service, keyed by check; an absent key passes. */
function problems(service: Record<string, unknown>, options: ComposeServiceHardeningOptions): Map<ComposeHardeningCheck, string> {
  const found = new Map<ComposeHardeningCheck, string>();
  if (!listOf(service['security_opt']).some((option) => NO_NEW_PRIVILEGES.test(option))) {
    found.set(
      'noNewPrivileges',
      'has no `security_opt: [no-new-privileges:true]`: a setuid binary in the image could still raise its privileges.',
    );
  }
  if (!listOf(service['cap_drop']).some((cap) => capability(cap) === 'ALL')) {
    found.set(
      'capDropAll',
      'has no `cap_drop: [ALL]`. Drop every capability and add back, with `cap_add`, only the ones the image needs.',
    );
  }
  if (options.requireReadOnly === true && !isTrue(service['read_only'])) {
    found.set('readOnly', 'has no `read_only: true`. Give what it writes a volume or a `tmpfs:`.');
  }
  if (options.forbidPrivileged === true && isTrue(service['privileged'])) {
    found.set('privileged', 'runs `privileged: true`, which hands the container the host.');
  }
  if (options.forbidHostNamespaces === true) {
    const shared = HOST_NAMESPACES.filter((key) => service[key] === 'host');
    if (shared.length > 0) {
      found.set(
        'hostNamespaces',
        `sets ${shared.map((key) => `\`${key}: host\``).join(', ')}, which shares the host's namespace with the container. Drop it.`,
      );
    }
  }
  return found;
}

/** Each service of a compose document with the 1-based line of its key, or the reason it cannot be read. */
function readServices(
  text: string,
): { readonly services: { name: string; line: number; value: unknown }[] } | { readonly error: string } {
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter, merge: true, uniqueKeys: false });
  if (doc.errors.length > 0) {
    const first = doc.errors[0];
    return { error: `${first?.message.split('\n')[0] ?? 'unknown error'}` };
  }
  const node = doc.get('services', true);
  if (node === undefined || node === null) return { services: [] };
  if (!isMap(node)) return { error: 'its `services:` is not a mapping' };
  const js = doc.toJS({ maxAliasCount: 1000 }) as { services?: Record<string, unknown> } | null;
  const values = js?.services ?? {};
  const services = node.items.map((item) => {
    const key = isScalar(item.key) ? String(item.key.value) : String(item.key);
    const offset = isScalar(item.key) ? (item.key.range?.[0] ?? 0) : 0;
    return { name: key, line: lineCounter.linePos(offset).line, value: values[key] };
  });
  return { services };
}

/**
 * Every service of the configured compose files runs with the least it needs:
 * `security_opt` holds `no-new-privileges:true` and `cap_drop` holds `ALL`. A
 * capability the image needs goes back with an explicit `cap_add` list (held
 * to `allowedCapabilities` when that is set). A read-only root, no privileged
 * mode and no shared host namespace are separate switches.
 *
 * Fails closed: a compose file that does not parse, or a service that is not a
 * mapping, is reported; a service using `extends` that does not itself meet a
 * check is reported, since the keys it inherits are not followed.
 */
export function createComposeServiceHardeningRule(options: ComposeServiceHardeningOptions = {}): IMetaRule {
  const composeGlobs = options.composeGlobs ?? DEFAULT_COMPOSE_GLOBS;
  const skipDirs = options.skipDirs ?? DEFAULT_SKIP_DIRS;
  const allowed =
    options.allowedCapabilities === undefined ? null : new Set(options.allowedCapabilities.map(capability));
  const exemptions = options.exemptions ?? {};

  return {
    id: RULE_ID,
    category: 'config',
    ciCritical: options.ciCritical ?? true,
    description:
      'Every service in the configured compose files sets security_opt no-new-privileges and cap_drop [ALL] (an explicit cap_add list is allowed); a read-only root, no privileged mode and no shared host namespace are optional checks.',
    run(ctx) {
      const violations: IViolation[] = [];
      const files = globFiles((pattern) => ctx.glob(pattern), composeGlobs, skipDirs);
      const seen = new Set(files);

      for (const file of files) {
        const parsed = readServices(ctx.read(file) ?? '');
        const report = (message: string, line?: number): void => {
          violations.push({ file, rule: RULE_ID, message, ...(line === undefined ? {} : { line }) });
        };
        if ('error' in parsed) {
          report(`${file} cannot be parsed as YAML (${parsed.error}), so no service in it is checked. Fix the file.`);
          continue;
        }
        const fileExemptions = exemptions[file] ?? {};
        const byName = new Map(parsed.services.map((service) => [service.name, service]));

        for (const { name, line, value } of parsed.services) {
          const at = `${file}: service \`${name}\` (line ${String(line)})`;
          if (typeof value !== 'object' || value === null || Array.isArray(value)) {
            report(`${at} is not a mapping, so its keys cannot be checked. Write it as a mapping of its keys.`, line);
            continue;
          }
          const service = value as Record<string, unknown>;
          const exempt = fileExemptions[name] ?? {};
          const found = [...problems(service, options)].filter(([check]) => exempt[check] === undefined);
          if (service['extends'] !== undefined && found.length > 0) {
            report(
              `${at} uses \`extends\`, which this rule does not follow, and does not itself meet: ${found.map(([check]) => `\`${check}\``).join(', ')}. Set those keys on the service itself.`,
              line,
            );
            continue;
          }
          for (const [, message] of found) report(`${at} ${message}`, line);
          if (allowed !== null) {
            const extra = listOf(service['cap_add']).filter((cap) => !allowed.has(capability(cap)));
            if (extra.length > 0) {
              report(
                `${at} adds ${extra.map((cap) => `\`${cap}\``).join(', ')} back with \`cap_add\`, which \`allowedCapabilities\` does not list. Run the image without it, or add it to the list with the reason it is needed.`,
                line,
              );
            }
          }
        }

        for (const [name, checks] of Object.entries(fileExemptions)) {
          const service = byName.get(name)?.value;
          const live =
            typeof service === 'object' && service !== null && !Array.isArray(service)
              ? problems(service as Record<string, unknown>, options)
              : null;
          for (const [check, reason] of Object.entries(checks) as [ComposeHardeningCheck, string][]) {
            if (reason.trim() === '') {
              report(`${file}: the exemption of service \`${name}\` from \`${check}\` gives no reason. Say why it is needed.`);
            }
            if (live === null || !live.has(check)) {
              report(
                `${file}: the exemption of service \`${name}\` from \`${check}\` (${reason}) is no longer needed: ${live === null ? 'the service is gone' : 'it meets the check'}. Remove it.`,
              );
            }
          }
        }
      }

      for (const file of Object.keys(exemptions)) {
        if (!seen.has(file)) {
          violations.push({
            file,
            rule: RULE_ID,
            message: `${file} has exemptions but is not a compose file this rule checks (gone, or outside \`composeGlobs\`). Remove the entry.`,
          });
        }
      }
      return violations;
    },
  };
}
