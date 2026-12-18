import { closeSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';

import type { IMetaRule, IViolation } from '@noctcore/harness';

import { matchesAnyGlob } from './glob-match';

/** Options for {@link createNoEmDashRule}. */
export interface NoEmDashOptions {
  /** Rule id, for running more than one instance. Default `'no-em-dash'`. */
  readonly id?: string;
  /**
   * Tracked paths this rule does not read, as a map of glob to the reason the path
   * is exempt (dated report folders, generated files, lockfiles, vendored schemas).
   * A glob with no wildcard names one file. Default `{}`: every tracked text file
   * is read.
   */
  readonly exclusions?: Readonly<Record<string, string>>;
  /** Whether a violation fails CI. Default `true`. */
  readonly ciCritical?: boolean;
}

const EM_DASH = '\u2014';
const EN_DASH = '\u2013';

const DASH_NAMES: ReadonlyMap<string, string> = new Map([
  [EM_DASH, 'em dash'],
  [EN_DASH, 'en dash'],
]);

/** The same test git uses for a binary: a NUL in the first 8000 bytes. */
function isBinary(text: string): boolean {
  return text.slice(0, 8000).includes('\0');
}

/** Git file modes that are not text to read: a submodule (gitlink) and a symlink (possibly to a directory). */
const SKIPPED_MODES: ReadonlySet<string> = new Set(['160000', '120000']);

/**
 * `git ls-files -s -z` entries (`<mode> <object> <stage>\t<path>`, NUL separated) as paths,
 * minus submodules and symlinks, which `ctx.read` cannot read as a file.
 */
function trackedFiles(stdout: string): string[] {
  const files = new Set<string>();
  for (const entry of stdout.split('\0')) {
    const tab = entry.indexOf('\t');
    if (tab === -1) continue;
    if (SKIPPED_MODES.has(entry.slice(0, entry.indexOf(' ')))) continue;
    files.add(entry.slice(tab + 1));
  }
  return [...files];
}

/**
 * Sniff the first bytes for a NUL before the whole file is decoded. `false` when the
 * file cannot be opened from `root` (a ctx that is not backed by the disk), so
 * the caller falls back to the decoded text.
 */
function sniffBinary(root: string, file: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(join(root, file), 'r');
    const buffer = Buffer.alloc(8000);
    const read = readSync(fd, buffer, 0, buffer.length, 0);
    return buffer.subarray(0, read).includes(0);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * No em dash (U+2014) or en dash (U+2013) in tracked text, except in the
 * configured exclusions. A numeric range uses an ASCII hyphen, a pause a comma,
 * colon, parentheses or a sentence break.
 *
 * `git ls-files` is the file list, so a generated or vendored path that is not
 * tracked is never read; binaries, submodules and symlinks are skipped, and a
 * file that cannot be read is reported rather than crashing the run. Reports only: the harness has no
 * fix mode, and a dash has no single mechanical replacement (a hyphen, a comma
 * and a colon all read differently), so the message names the position and the
 * author picks the replacement.
 */
export function createNoEmDashRule(options: NoEmDashOptions = {}): IMetaRule {
  const id = options.id ?? 'no-em-dash';
  const exclusions = Object.keys(options.exclusions ?? {});

  return {
    id,
    category: 'config',
    ciCritical: options.ciCritical ?? true,
    description:
      'Tracked text has no em dash (U+2014) or en dash (U+2013) outside the configured exclusions. Use a colon, a comma, parentheses, a sentence break, or an ASCII hyphen in a numeric range.',
    run(ctx) {
      const violation = (file: string, message: string, line?: number, column?: number): IViolation => ({
        file,
        rule: id,
        message,
        ...(line === undefined ? {} : { line }),
        ...(column === undefined ? {} : { column }),
      });

      const listed = ctx.exec('git ls-files -s -z');
      if (listed.code !== 0) {
        return [
          violation(
            '.',
            `Could not list tracked files (git ls-files exited ${String(listed.code)}), so dashes cannot be ruled out: ${listed.stderr.trim()}`,
          ),
        ];
      }
      const files = trackedFiles(listed.stdout);
      if (files.length === 0) return [violation('.', 'git listed no tracked file, so nothing was checked.')];

      const violations: IViolation[] = [];
      for (const file of files) {
        if (exclusions.length > 0 && matchesAnyGlob(file, exclusions)) continue;
        if (sniffBinary(ctx.root, file)) continue;
        let source: string | null;
        try {
          source = ctx.read(file);
        } catch (error) {
          // Unreadable (a permission error, a directory behind a tracked path): say so, never pass silently.
          violations.push(violation(file, `Could not read this tracked file, so dashes cannot be ruled out: ${String(error)}`));
          continue;
        }
        if (source === null || isBinary(source)) continue;
        const lines = source.split('\n');
        for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
          const text = lines[lineIndex] ?? '';
          for (let column = 0; column < text.length; column += 1) {
            const char = text[column] ?? '';
            const name = DASH_NAMES.get(char);
            if (name === undefined) continue;
            const code = (char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0');
            violations.push(
              violation(file, `${String(lineIndex + 1)}:${String(column + 1)}: ${name} (U+${code})`, lineIndex + 1, column + 1),
            );
          }
        }
      }
      return violations;
    },
  };
}
