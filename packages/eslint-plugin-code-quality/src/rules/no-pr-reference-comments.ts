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
 * Opt-in `issueWords`: the noun `issue` and a number (`issue 282`, `issue` plus a hash and number),
 * or `issues` and a list of two or more numbers (`issues 272 and 214`,
 * `issues 272, 214`). `or` is not a list separator, and a pronoun or
 * determiner before `issues` ("this issues 10") makes it a verb, so a count
 * such as "this issues 10 or 20 requests" stays quiet. A number right after an
 * `owner/repo` slug is another project's tracker, which a comment cannot
 * restate, so it passes; a slash pair of common words (`client/server`,
 * `and/or`) or a path (`src/utils.ts`, `lib/index`, `a/b/c`) is not a slug.
 */
const ISSUE_WORD =
  /\b(?:[Ii]ssue #?\d+|[Ii]ssues #?\d+(?:\s*(?:,|and|&)\s*#?\d+)+)\b/gu;
const SLUG_BEFORE = /(?:^|[^\w./-])([A-Za-z0-9][\w.-]*)\/([\w.-]+)\s+$/u;
const SLUG_STOP_WORDS: ReadonlySet<string> = new Set([
  'and', 'or', 'client', 'server', 'input', 'output', 'read', 'write', 'true', 'false', 'yes',
  'no', 'on', 'off', 'either', 'he', 'she', 'his', 'her', 'pass', 'fail', 'get', 'set', 'in',
  'out', 'front', 'back', 'frontend', 'backend', 'start', 'stop', 'open', 'close', 'load',
  'save', 'add', 'remove', 'up', 'down', 'min', 'max', 'before', 'after', 'old', 'new', 'this',
  'that', 'it', 'is', 'to', 'for', 'with', 'without', 'w',
  // Folder names: `lib/index issue 5` is a path.
  'src', 'lib', 'dist', 'app', 'apps', 'packages', 'pkg', 'test', 'tests', 'docs', 'utils',
  'components', 'public', 'scripts', 'bin', 'internal', 'core', 'index',
]);
const VERB_SUBJECTS: ReadonlySet<string> = new Set([
  'it', 'this', 'that', 'which', 'who', 'he', 'she', 'they', 'we', 'one', 'also', 'then', 'and',
]);

/** A repo name that ends in a file extension is a path, not a slug (`src/utils.ts`). */
const FILE_EXTENSION =
  /\.(?:[cm]?[jt]sx?|json|md|mdx|css|scss|html|ya?ml|toml|py|go|rs|rb|java|kt|swift|sh|txt|lock)$/iu;

function isRepoSlug(owner: string, repo: string): boolean {
  return (
    !SLUG_STOP_WORDS.has(owner.toLowerCase()) &&
    !SLUG_STOP_WORDS.has(repo.toLowerCase()) &&
    !FILE_EXTENSION.test(repo)
  );
}

function findIssueWord(text: string): string | null {
  for (const found of text.matchAll(ISSUE_WORD)) {
    const before = text.slice(Math.max(0, found.index - 60), found.index);
    const slug = SLUG_BEFORE.exec(before);
    if (slug?.[1] !== undefined && slug[2] !== undefined && isRepoSlug(slug[1], slug[2])) {
      continue;
    }
    if (/^[Ii]ssues/u.test(found[0])) {
      const previous = /([A-Za-z]+)\s+$/u.exec(before)?.[1]?.toLowerCase();
      if (previous !== undefined && VERB_SUBJECTS.has(previous)) {
        continue;
      }
    }
    return found[0];
  }
  return null;
}

/*
 * Opt-in `commitHashes`: a 7 to 12 character hex token, with a digit and a
 * letter, within 30 characters after `commit` or `fixed`, optionally in
 * backticks. After a bare `fix` the token must be in backticks (`fix abc1234`
 * is prose about a cache key as often as a hash), and `fix:` (a conventional
 * commit prefix) is never a keyword. Every candidate in the window is checked,
 * not only the first. A token after `#` (a CSS colour) or joined to another
 * hex group by `-` (a UUID fragment) is not a hash, but a git-describe `-dirty`
 * suffix still is one. The window is cut before it is split, so the scan is
 * linear in the comment however many keywords it holds.
 */
const COMMIT_KEYWORD = /\b(commit|fixed|fix)\b(?!\s*:)/giu;
const HEX_TOKEN = /(`?)(?<![\w#-])([0-9a-f]{7,12})(?!\w|-(?!dirty\b))(`?)/giu;
const COMMIT_WINDOW = 30;
/** Room past the window for the longest token (12), a backtick and a lookahead character. */
const WINDOW_SLACK = 16;

function findCommitHash(text: string): string | null {
  for (const keyword of text.matchAll(COMMIT_KEYWORD)) {
    const bare = keyword[1]?.toLowerCase() === 'fix';
    const start = keyword.index + keyword[0].length;
    const rest = text.slice(start, start + COMMIT_WINDOW + WINDOW_SLACK).split(/[.\n]/u)[0] ?? '';
    for (const candidate of rest.matchAll(HEX_TOKEN)) {
      const hash = candidate[2] ?? '';
      if (candidate.index > COMMIT_WINDOW) {
        break;
      }
      if (!/\d/u.test(hash) || !/[a-f]/iu.test(hash)) {
        continue;
      }
      if (bare && !(candidate[1] === '`' && candidate[3] === '`')) {
        continue;
      }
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
