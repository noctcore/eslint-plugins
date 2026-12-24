import { commentText, looksLikeJsDoc } from '../utils/comments';
import { createRule } from '../createRule';

const RULE_NAME = 'no-historical-comments';

type MessageIds = 'historicalComment';

interface HistoricalPattern {
  readonly pattern: RegExp;
  /** True when this match talks about the running program, not about the code's past. */
  readonly isRuntime?: (match: RegExpExecArray, sentence: string, namesCodeChange: boolean) => boolean;
}

// The same comment says the code changed, so "no longer" is about the code.
const CODE_CHANGE = /\b(?:rewrite|rewritten|refactor(?:ed|ing)?|redesign(?:ed)?|migrat(?:ed|ion)|upgraded?)\b/iu;

/** "If the input changed, we no longer need it": a condition of the program comes first. */
function followsCondition(
  match: RegExpExecArray,
  sentence: string,
  namesCodeChange: boolean,
): boolean {
  const condition = /\b(?:when|if|once|in\s+which\s+case)\b/iu.exec(sentence);
  return condition !== null && condition.index < match.index && !namesCodeChange;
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
  {
    pattern: /\bused\s+to\s+be\b/giu,
    // "where the row used to be" is a position: "where", then the phrase ends the clause.
    isRuntime: (match, sentence) =>
      /\bwhere\b/iu.test(sentence.slice(0, match.index)) &&
      /^\s*(?:[.,;:!?)]|$)/u.test(sentence.slice(match.index + match[0].length)),
  },
  // "no longer" also describes runtime state ("the socket is no longer writable"),
  // so it needs a narration cue: a first-person subject, or a verb about the code.
  { pattern: /\bwe\s+no\s+longer\b/giu, isRuntime: followsCondition },
  { pattern: /\bno\s+longer\s+needed\b/giu, isRuntime: followsCondition },
  { pattern: /\bno\s+longer\s+(?:used|required|necessary|supported|relevant)\b/giu },
  {
    pattern: /\bno\s+longer\s+(?:applies|apply|happens|works)\b/giu,
    // A filter, a timer or a measurement stops applying while the program runs.
    isRuntime: (_match, _sentence, namesCodeChange) => !namesCodeChange,
  },
  { pattern: /\bkept\s+for\s+(?:backwards|backward|legacy|compat)\b/giu },
  { pattern: /\b(?:was|were)\s+a\s+(?:footgun|bug)\b/giu },
  // "historical" alone is a domain word ("historical exchange rates"); only the adverb narrates.
  { pattern: /\bhistorically\b/giu },
];

/** The first phrase of the comment that narrates history, by pattern order. */
function historicalPhrase(text: string): string | null {
  const sentences = text.split(/(?<=[.!?])\s+/u);
  const namesCodeChange = CODE_CHANGE.test(text);
  for (const { pattern, isRuntime } of HISTORICAL_PATTERNS) {
    for (const sentence of sentences) {
      for (const match of sentence.matchAll(pattern)) {
        if (isRuntime?.(match, sentence, namesCodeChange) !== true) {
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
          const text = commentText(comment);
          if (text === '') {
            continue;
          }
          const matched = historicalPhrase(text);
          if (matched !== null) {
            const snippet = matched.length > 40 ? `${matched.slice(0, 40)}...` : matched;
            context.report({ loc: comment.loc, messageId: 'historicalComment', data: { snippet } });
          }
        }
      },
    };
  },
});
