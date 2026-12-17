export { makeCreateRule, type NoctcoreRuleDocs } from './createRule';
export {
  calleeName,
  calleePath,
  enclosingFunction,
  forEachDescendant,
  isFunctionNode,
  isNode,
  isSelfOrAncestor,
  isStaticMemberAccess,
  runnerName,
  unwrapTypeWrappers,
  walkSome,
  type CalleePathOptions,
  type FunctionNode,
  type VisitorKeys,
} from './ast';
export {
  fetchCalleeEntrySchema,
  fetchCalleesSchema,
  fetchCalleeText,
  matchFetchCallee,
  normalizeFetchCallees,
  toFetchCalleeSpec,
  type FetchCalleeEntry,
  type FetchCalleeSpec,
} from './fetchCallee';
export { createFileCache, type FileCache } from './fileCache';
export {
  allowInAliasDescription,
  fileMatchesAnyGlob,
  fileScopeCandidates,
  findRepoRoot,
  relativeInside,
  resolveAllowIn,
  ROOT_MARKERS,
} from './fileScope';
export {
  FS_MODULE_SPECIFIERS,
  FS_PATH_SINKS,
  FS_PROMISES_MEMBER,
  fsArgumentLabel,
  fsPathSink,
  type FsArgumentKind,
  type FsForm,
  type FsPathSink,
} from './fsPathSinks';
export { globToRegExp, matchesAnyGlob, toPosixPath } from './glob';
export {
  containmentGuard,
  endsInSeparator,
  failsOutside,
  holdsInside,
  isAssertedBefore,
  isBroadBase,
  isContainedBefore,
  isContainmentTestedResult,
  isExitGuard,
  isFixedValue,
  isGuardedByBranchBefore,
  isGuardedByLogicalBefore,
  isProcessCwd,
  isStartsWithBase,
  singleInitializer,
  type PathContainmentContext,
} from './pathContainment';
export { findVariable, getInnermostScope, variableOf } from './scope';
export {
  DEFAULT_LOGGERS,
  DEFAULT_LOG_METHODS,
  loggerCallMatcher,
  loggerCallMethod,
  loggerCallOptionProperties,
  type LoggerCallMatcher,
  type LoggerCallOptions,
} from './logger';

// Re-exported so plugin packages can pull the creator and the AST toolkit from a
// single dependency.
export { AST_NODE_TYPES, ESLintUtils } from '@typescript-eslint/utils';
export type { TSESLint, TSESTree } from '@typescript-eslint/utils';
