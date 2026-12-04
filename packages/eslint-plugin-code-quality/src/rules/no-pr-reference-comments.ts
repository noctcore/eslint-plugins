import { createRule } from '../createRule';

const RULE_NAME = 'no-pr-reference-comments';

type MessageIds = 'prReferenceComment';

interface PrPattern {
  readonly pattern: RegExp;
  readonly label: string;
}

/** The text of the first reference a matcher finds in a comment, else null. */
interface Matcher {
  readonly label: string;
  find(text: string): string | null;
}

const PR_PATTERNS: readonly PrPattern[] = [
  {
    pattern: /https?:\/\/github\.com\/[^\s)]+\/(?:pull|issues)\/\d+/iu,
    label: 'GitHub PR/issue URL',
  },
  {
    pattern: /\b(?:see|closes?|fixes|fixed|addresses|resolves?|refs?)\s+#\d+/iu,
    label: 'issue/PR reference',
  },
  {
    pattern: /\bPRs?\s+#?\d+/iu,
    label: 'PR number',
  },
  {
    // A bare `#<n>`: two or more digits without a leading zero, not a percentage
    // or a hex colour. `step #2` and `#000 at 50%` are prose, not references.
    pattern: /(?:^|[\s(])#[1-9]\d+(?![\w%])/u,
    label: 'issue/PR number',
  },
];

/*
 * Opt-in: the word `issue` and a number, or `issues` and a list of numbers
 * ("272 and 214"). A bare "issues 10" is a verb and a count, so it stays quiet.
 * A number after an `owner/repo` token is another project's tracker, which a
 * comment cannot restate, so it passes.
 */
const ISSUE_WORD = /\b(?:[Ii]ssue \d+|[Ii]ssues \d+(?:\s*(?:,|and|or|\/)\s*\d+)+)\b/gu;
const EXTERNAL_TRACKER_BEFORE = /[\w.-]+\/[\w.-]+\s+$/u;
/*
 * Opt-in: a 7 to 12 character hex token within 30 characters after `commit`,
 * `fix` or `fixed`, optionally in backticks. It needs a digit and a letter, so
 * a date such as 13052026 or a word that happens to be hex does not match.
 */
const COMMIT_HASH = /\b(?:commit|fix(?:ed)?)\b[^.\n]{0,30}?`?\b([0-9a-f]{7,12})\b`?/giu;

function findIssueWord(text: string): string | null {
  for (const found of text.matchAll(ISSUE_WORD)) {
    const before = text.slice(Math.max(0, found.index - 60), found.index);
    if (!EXTERNAL_TRACKER_BEFORE.test(before)) {
      return found[0];
    }
  }
  return null;
}

function findCommitHash(text: string): string | null {
  for (const found of text.matchAll(COMMIT_HASH)) {
    const hash = found[1] ?? '';
    if (/\d/u.test(hash) && /[a-f]/iu.test(hash)) {
      return hash;
    }
  }
  return null;
}

export interface NoPrReferenceCommentsOptions {
  /** Also report `issue 282` and `issues 272 and 214`. Default false. */
  readonly issueWords?: boolean;
  /** Also report a commit hash after `commit` / `fix` / `fixed`. Default false. */
  readonly commitHashes?: boolean;
  /** Extra regex sources for tracker keys, such as `[A-Z][A-Z0-9]+-\\d+` for Jira or Linear. */
  readonly trackerPatterns?: readonly string[];
}

type RuleOptions = [NoPrReferenceCommentsOptions];

export const noPrReferenceCommentsRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Disallow PR/issue references in comments. They belong in commit messages and PR descriptions, where they do not rot when the repo moves, the issue tracker migrates, or the numbering changes.',
    },
    schema: [
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          issueWords: {
            type: 'boolean',
            description:
              'Also report the word issue followed by a number (issue 282, issues 272 and 214). A number after an owner/repo token passes.',
          },
          commitHashes: {
            type: 'boolean',
            description:
              'Also report a 7 to 12 character hex token, with a digit and a letter, within 30 characters after commit, fix or fixed.',
          },
          trackerPatterns: {
            type: 'array',
            items: { type: 'string' },
            uniqueItems: true,
            description:
              'Extra tracker-key patterns to report (regex sources), matched at word boundaries with the u flag.',
          },
        },
      },
    ],
    messages: {
      prReferenceComment:
        'Comment contains {{label}} ({{snippet}}). Move it to the commit message or PR description. The git log is the canonical place for repo-history references.',
    },
  },
  defaultOptions: [{ trackerPatterns: [], issueWords: false, commitHashes: false }],
  create(context, [options]) {
    const matchers: readonly Matcher[] = [
      ...[
        ...PR_PATTERNS,
        ...(options.trackerPatterns ?? []).map((source) => ({
          pattern: new RegExp(`\\b(?:${source})\\b`, 'u'),
          label: 'tracker reference',
        })),
      ].map(({ pattern, label }) => ({
        label,
        find: (text: string): string | null => pattern.exec(text)?.[0] ?? null,
      })),
      ...(options.issueWords === true ? [{ label: 'issue number', find: findIssueWord }] : []),
      ...(options.commitHashes === true ? [{ label: 'commit hash', find: findCommitHash }] : []),
    ];
    return {
      Program(): void {
        for (const comment of context.sourceCode.getAllComments()) {
          const text = comment.value;
          if (text.trim() === '') {
            continue;
          }
          for (const { label, find } of matchers) {
            const match = find(text);
            if (match === null) {
              continue;
            }
            const matched = match.trim();
            const snippet = matched.length > 40 ? `${matched.slice(0, 40)}...` : matched;
            context.report({
              loc: comment.loc,
              messageId: 'prReferenceComment',
              data: { label, snippet },
            });
            break;
          }
        }
      },
    };
  },
});
