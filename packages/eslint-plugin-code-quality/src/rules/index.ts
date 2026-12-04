import { fakeTimersMustBeRestoredRule } from './fake-timers-must-be-restored';
import { interfacePrefixIRule } from './interface-prefix-i';
import { noBareDateNowRule } from './no-bare-date-now';
import { noConditionalExpectRule } from './no-conditional-expect';
import { noDoubleAssertionRule } from './no-double-assertion';
import { noDynamicImportOfStaticSpecifierRule } from './no-dynamic-import-of-static-specifier';
import { noElidedCodeCommentsRule } from './no-elided-code-comments';
import { noFocusedTestsRule } from './no-focused-tests';
import { noHistoricalCommentsRule } from './no-historical-comments';
import { noMessageOnlyThrowAssertionRule } from './no-message-only-throw-assertion';
import { noNarrationCommentsRule } from './no-narration-comments';
import { noPrReferenceCommentsRule } from './no-pr-reference-comments';
import { noProcessExitRule } from './no-process-exit';
import { noRealClockInUnitTestsRule } from './no-real-clock-in-unit-tests';
import { noRealNetworkInUnitTestsRule } from './no-real-network-in-unit-tests';
import { noSleepInUnitTestsRule } from './no-sleep-in-unit-tests';
import { noSwallowedAssertionRule } from './no-swallowed-assertion';
import { noTemplateTrimEmptyTernaryRule } from './no-template-trim-empty-ternary';
import { noTodoCommentRule } from './no-todo-comment';
import { preferEarlyReturnRule } from './prefer-early-return';
import { preferWebFirstPageAssertionsRule } from './prefer-web-first-page-assertions';
import { noVacuousExpectRule } from './no-vacuous-expect';
import { skippedTestsNeedTrackingRule } from './skipped-tests-need-tracking';
import { typedMockOverDoubleCastRule } from './typed-mock-over-double-cast';

/** Every rule this plugin exposes, keyed by its (unprefixed) rule id. */
export const rules = {
  'prefer-early-return': preferEarlyReturnRule,
  'no-process-exit': noProcessExitRule,
  'no-bare-date-now': noBareDateNowRule,
  'no-historical-comments': noHistoricalCommentsRule,
  'no-narration-comments': noNarrationCommentsRule,
  'no-pr-reference-comments': noPrReferenceCommentsRule,
  'no-elided-code-comments': noElidedCodeCommentsRule,
  'no-focused-tests': noFocusedTestsRule,
  'skipped-tests-need-tracking': skippedTestsNeedTrackingRule,
  'no-vacuous-expect': noVacuousExpectRule,
  'no-conditional-expect': noConditionalExpectRule,
  'no-swallowed-assertion': noSwallowedAssertionRule,
  'fake-timers-must-be-restored': fakeTimersMustBeRestoredRule,
  'no-real-network-in-unit-tests': noRealNetworkInUnitTestsRule,
  // Available but omitted from `recommended` (opinionated / niche).
  'interface-prefix-i': interfacePrefixIRule,
  'no-template-trim-empty-ternary': noTemplateTrimEmptyTernaryRule,
  // Available but omitted from `recommended` (they need per-project facts).
  'no-message-only-throw-assertion': noMessageOnlyThrowAssertionRule,
  'no-sleep-in-unit-tests': noSleepInUnitTestsRule,
  'no-real-clock-in-unit-tests': noRealClockInUnitTestsRule,
  'typed-mock-over-double-cast': typedMockOverDoubleCastRule,
  // Available but omitted from `recommended` (each is a stricter house policy).
  'no-dynamic-import-of-static-specifier': noDynamicImportOfStaticSpecifierRule,
  'no-double-assertion': noDoubleAssertionRule,
  'no-todo-comment': noTodoCommentRule,
  // Available but omitted from `recommended` (Playwright specs only).
  'prefer-web-first-page-assertions': preferWebFirstPageAssertionsRule,
};
