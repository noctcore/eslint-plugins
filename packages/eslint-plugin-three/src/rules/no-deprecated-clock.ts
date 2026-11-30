import { createRule } from '../createRule';
import { allowInSchema, skipFile } from '../utils/ast';
import { extraModulesSchema, readThreeImports, threeCoreClass } from '../utils/imports';
import { threeRevision, threeVersionSchema } from '../utils/version';

const RULE_NAME = 'no-deprecated-clock';

export interface NoDeprecatedClockOptions {
  readonly allowIn?: readonly string[];
  /** Module specifiers besides three.js and R3F that mark a file as three.js code. */
  readonly extraModules?: readonly string[];
  /** The three.js revision the project uses, instead of the one read from disk. */
  readonly threeVersion?: number;
}

type RuleOptions = [NoDeprecatedClockOptions];
type MessageIds = 'deprecatedClock';

/*
 * three.js r183 deprecated `Clock` (migration guide, 182 to 183): its
 * constructor logs "Clock: This module has been deprecated. Please use
 * THREE.Timer instead." every time one is built. `Timer`, in the core since
 * r179, is the replacement, with a different contract: `timer.update()` is
 * called once per frame and `getDelta()` / `getElapsed()` then return the same
 * values however often they are read, where `Clock.getDelta()` restarts the
 * measurement on every call.
 *
 * Reported on three r183 or later: `new Clock()` and `new THREE.Clock()`,
 * where the class is imported from three.js. The version comes from the
 * `threeVersion` option or from disk (`utils/version.ts`); when it is unknown
 * nothing is reported.
 *
 * Not reported: a clock the code did not construct. React Three Fiber builds
 * its own (`state.clock`, `useThree((s) => s.clock)`), and that is the
 * library's to replace.
 */

/** The three.js revision that deprecated `Clock`. */
const DEPRECATED_SINCE = 183;

export const noDeprecatedClockRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow constructing the deprecated three.js `Clock` on three.js r183 or later, where `Timer` replaces it.',
    },
    schema: [
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          allowIn: allowInSchema,
          extraModules: extraModulesSchema,
          threeVersion: threeVersionSchema,
        },
      },
    ],
    messages: {
      deprecatedClock:
        '`Clock` is deprecated since three.js r183 (this project is on r{{revision}}) and logs a warning each time one is constructed. Use `Timer`: call `timer.update()` once per frame, then read `timer.getDelta()` and `timer.getElapsed()`.',
    },
  },
  defaultOptions: [{}],
  create(context, [options]) {
    if (skipFile(context, options)) return {};
    const revision = threeRevision(context, options.threeVersion);
    if (revision === null || revision < DEPRECATED_SINCE) return {};
    const imports = readThreeImports(context.sourceCode.ast, options.extraModules);

    return {
      NewExpression(node): void {
        if (threeCoreClass(node, imports, context.sourceCode) !== 'Clock') return;
        context.report({ node, messageId: 'deprecatedClock', data: { revision: String(revision) } });
      },
    };
  },
});
