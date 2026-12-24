import type { TSESTree } from '@typescript-eslint/utils';

import { commentParagraphs, commentText, looksLikeJsDoc } from '../utils/comments';
import { createRule } from '../createRule';

const RULE_NAME = 'no-historical-comments';

type MessageIds = 'historicalComment';

/** True when a match in one sentence talks about the program as it is. */
type RuntimeTest = (match: RegExpExecArray) => boolean;

interface HistoricalPattern {
  readonly pattern: RegExp;
  /** Reads one sentence once, so that many matches in it stay linear. */
  readonly runtimeIn?: (sentence: string, namesCodeChange: boolean) => RuntimeTest;
}

// The same comment says the code changed, so "no longer" is about the code.
const CODE_CHANGE =
  /\b(?:rewr(?:ites?|iting|itten|ote)|refactor\w*|redesign\w*|migrat\w*|upgrad\w*)\b/iu;

// The word that starts the subject of a clause. It keeps out the adverb ("was once
// required") and a keyword used as a name ("the if check", "the where clause").
const SUBJECT =
  '(?=\\s+(?:the|a|an|this|that|these|those|it|its|they|their|we|our|you|your|there|all|every|each|no|nothing|any|some)\\b)';
// "once a day" and "once every 5 minutes" say how often, so `once` counts there only
// when it opens the sentence. "From when" and "back when" name a past time.
const CONDITION = new RegExp(
  `\\b(?:(?<!\\b(?:from|back|to|since)\\s+)when|if|(?<=^\\s*)once|(?<!\\b(?:was|were|is|are|be|been|had)\\s+)once(?!\\s+(?:a|an|every|each)\\b)|in\\s+which\\s+case)${SUBJECT}`,
  'iu',
);
const PLACE = new RegExp(`\\bwhere${SUBJECT}`, 'iu');

/** "If the input changed, we no longer need it": a condition of the program comes first. */
function followsCondition(sentence: string, namesCodeChange: boolean): RuntimeTest {
  const at = namesCodeChange ? -1 : sentence.search(CONDITION);
  return (match) => at !== -1 && at < match.index;
}

/** "Where the row used to be": a position, when the phrase ends the clause and compares nothing. */
function namesPosition(sentence: string): RuntimeTest {
  const from = sentence.search(PLACE);
  const comparison = /\b(?:as|than|like|unlike|how|way)\b/giu;
  comparison.lastIndex = from;
  const comparedAt = comparison.exec(sentence)?.index ?? sentence.length;
  return (match) =>
    from !== -1 &&
    from < match.index &&
    match.index < comparedAt &&
    /^\s*(?:[.,;:!?)]|$)/u.test(sentence.slice(match.index + match[0].length));
}

/** "Deprecated, kept for backwards compatibility": the status of something that is still there. */
function namesDeprecation(sentence: string): RuntimeTest {
  const deprecated = /\bdeprecated\b/iu.test(sentence);
  return () => deprecated;
}

/*
 * Patterns that frame code by a prior state or a past incident, instead of the
 * current invariant. Each entry is deliberately narrow: bare "now" / "legacy" /
 * "previously" appear in legitimate prose, so the rule only matches the
 * specific past-tense narration constructions that must come out.
 */
const HISTORICAL_PATTERNS: readonly HistoricalPattern[] = [
  { pattern: /\bbefore\s+the\s+fix\b/giu },
  { pattern: /\bafter\s+the\s+fix\b/giu },
  { pattern: /\bbefore\s+the\s+refactor\b/giu },
  { pattern: /\bafter\s+the\s+refactor\b/giu },
  { pattern: /\bwe\s+used\s+to\b/giu },
  { pattern: /\bthis\s+used\s+to\b/giu },
  { pattern: /\bused\s+to\s+be\b/giu, runtimeIn: namesPosition },
  // "no longer" also describes runtime state ("the socket is no longer writable"),
  // so it needs a narration cue: a first-person subject, or a verb about the code.
  { pattern: /\bwe\s+no\s+longer\b/giu, runtimeIn: followsCondition },
  { pattern: /\bno\s+longer\s+needed\b/giu, runtimeIn: followsCondition },
  { pattern: /\bno\s+longer\s+(?:used|required|necessary|supported|relevant)\b/giu },
  {
    pattern: /\bno\s+longer\s+(?:applies|apply|happens|works)\b/giu,
    // A filter, a timer or a measurement stops applying while the program runs.
    runtimeIn: (_sentence, namesCodeChange) => () => !namesCodeChange,
  },
  { pattern: /\bkept\s+for\s+(?:backwards|backward|legacy|compat)\b/giu, runtimeIn: namesDeprecation },
  { pattern: /\b(?:was|were)\s+a\s+(?:footgun|bug)\b/giu },
  // "historical" alone is a domain word ("historical exchange rates"); only the adverb narrates.
  { pattern: /\bhistorically\b/giu },
];

/** The first phrase of the comment that narrates history, by pattern order. */
function historicalPhrase(comment: TSESTree.Comment): string | null {
  const sentences = commentParagraphs(comment).flatMap((paragraph) =>
    paragraph.split(/(?<=[.!?])\s+/u),
  );
  const namesCodeChange = CODE_CHANGE.test(commentText(comment));
  for (const { pattern, runtimeIn } of HISTORICAL_PATTERNS) {
    for (const sentence of sentences) {
      const isRuntime = runtimeIn?.(sentence, namesCodeChange);
      for (const match of sentence.matchAll(pattern)) {
        if (isRuntime?.(match) !== true) {
          return match[0];
        }
      }
    }
  }
  return null;
}

export const noHistoricalCommentsRule = createRule<[], MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'suggestion',
    docs: {
      description:
        "Disallow comments that frame code relative to what it used to do or to a past incident ('before the fix', 'after the refactor', 'we used to', 'no longer'). Source comments describe the current invariant; history belongs in the commit message or PR description, where it does not rot when the code changes again.",
    },
    schema: [],
    messages: {
      historicalComment:
        'Historical narration ({{snippet}}). Source comments describe the current invariant, not what the code used to do. Move the history to the commit message or delete the comment.',
    },
  },
  defaultOptions: [],
  create(context) {
    return {
      Program(): void {
        for (const comment of context.sourceCode.getAllComments()) {
          if (looksLikeJsDoc(comment)) {
            continue;
          }
          const matched = historicalPhrase(comment);
          if (matched !== null) {
            const snippet = matched.length > 40 ? `${matched.slice(0, 40)}...` : matched;
            context.report({ loc: comment.loc, messageId: 'historicalComment', data: { snippet } });
          }
        }
      },
    };
  },
});
