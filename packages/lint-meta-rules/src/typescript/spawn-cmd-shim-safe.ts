import type { IMetaCtx, IMetaRule, IViolation } from '@noctcore/harness';

import { matchesAnyGlob } from '../rules/glob-match';
import { DEFAULT_SKIP_DIRS, globFiles, readSourceText } from '../rules/shared';
import { DEFAULT_GENERATED_FILES, DEFAULT_SOURCE_GLOBS, type DirectiveScanOptions } from './directives';
import { findShimSpawns } from './shim-spawns';

/** Options for {@link createSpawnCmdShimSafeRule}. */
export interface SpawnCmdShimSafeOptions extends DirectiveScanOptions {
  /**
   * Command names that are `.cmd` shims on Windows. Default `pnpm`, `pnpx`, `npx`, `npm`, `yarn`,
   * `corepack`, `tsx` and `turbo`. A path through `node_modules/.bin` is always one.
   */
  readonly commands?: readonly string[];
  /**
   * Also treat every name found in the root's, `apps/*` and `packages/*` `node_modules/.bin` as a
   * shim, so a CLI is covered the day it is installed. Default `true`; nothing is added when
   * nothing is installed.
   */
  readonly installedBins?: boolean;
  /**
   * Names of the helpers that turn a command into something that runs on every platform (for
   * example `spawnPlan`). A spawn whose program comes from one is never reported; the first one is
   * named in the message. Default `[]`.
   */
  readonly helpers?: readonly string[];
}

const RULE_ID = 'spawn-cmd-shim-safe';

/** Build output and minified bundles hold no hand-written spawn. */
const SKIP_DIRS: readonly string[] = [...DEFAULT_SKIP_DIRS, 'build', 'out'];

const DEFAULT_COMMANDS: readonly string[] = ['pnpm', 'pnpx', 'npx', 'npm', 'yarn', 'corepack', 'tsx', 'turbo'];

const BIN_GLOBS: readonly string[] = ['node_modules/.bin/*', 'apps/*/node_modules/.bin/*', 'packages/*/node_modules/.bin/*'];

/** Every name in a `node_modules/.bin` of the root or a workspace, `.cmd` and `.ps1` folded. */
function installedBinNames(ctx: IMetaCtx): string[] {
  return BIN_GLOBS.flatMap((pattern) => ctx.glob(pattern)).map((file) =>
    (file.split('/').pop() ?? '').replace(/\.(?:cmd|ps1)$/iu, ''),
  );
}

/**
 * No source file starts a package manager or a `node_modules/.bin` CLI by name.
 * On Windows each is a `.cmd` shim, which Node will not spawn without a shell,
 * so `spawn('pnpm', ...)` fails there. Route it through a helper that builds a
 * platform-aware plan (the `helpers` option), run a package CLI as
 * `process.execPath` with its JS entry, or pass an explicit `shell` option when
 * every argument is a constant.
 *
 * Reads the files through the TypeScript parser, so a spawn named in a string or a
 * comment is never reported. See `shim-spawns.ts` for what the finder follows.
 */
export function createSpawnCmdShimSafeRule(options: SpawnCmdShimSafeOptions = {}): IMetaRule {
  const helpers = options.helpers ?? [];
  const allowed = options.allowedFiles ?? [];
  const generated = options.generatedFiles ?? DEFAULT_GENERATED_FILES;
  const route =
    helpers[0] === undefined
      ? 'Route it through a helper that returns a platform-aware spawn plan'
      : `Route it through ${helpers[0]}()`;

  return {
    id: RULE_ID,
    category: 'source-text',
    ciCritical: options.ciCritical ?? true,
    description:
      'No JS or TS file spawns a package manager or node_modules/.bin CLI by name (a .cmd shim on Windows): use a spawn-plan helper, process.execPath with the JS entry, or an explicit shell option.',
    run(ctx) {
      const shims = new Set([
        ...(options.commands ?? DEFAULT_COMMANDS),
        ...(options.installedBins === false ? [] : installedBinNames(ctx)),
      ]);
      const violations: IViolation[] = [];
      for (const file of globFiles((p) => ctx.glob(p), options.sourceGlobs ?? DEFAULT_SOURCE_GLOBS, SKIP_DIRS)) {
        if (file.endsWith('.min.js') || matchesAnyGlob(file, generated) || matchesAnyGlob(file, allowed)) continue;
        const source = readSourceText((rel) => ctx.read(rel), file);
        // Only `child_process` spawns count, so a file that never names it is not parsed.
        if (source === null || !/child_process/u.test(source)) continue;
        for (const hit of findShimSpawns(file, source, shims, new Set(helpers))) {
          violations.push({
            file,
            rule: RULE_ID,
            line: hit.line,
            message:
              hit.reason === 'shell-args'
                ? `line ${String(hit.line)} spawns \`${hit.program}\` (${hit.via}) under a \`shell\` option, but its arguments are not all string literals and cmd.exe re-parses each of them. ${route}, or write every argument as a literal.`
                : `line ${String(hit.line)} spawns \`${hit.program}\` (${hit.via}), a .cmd shim Node cannot start on Windows without a shell. ${route}, run a package CLI as process.execPath plus its JS entry, or pass an explicit \`shell\` option when every argument is a constant.`,
          });
        }
      }
      return violations;
    },
  };
}
