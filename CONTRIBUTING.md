# Contributing

Thanks for looking. This file is mostly about the one path that is not obvious here: adding or
changing a rule. Every step below was taken from the tree as it is today, not from how ESLint
repos usually work, and the tree is the authority if the two ever disagree.

If you only want to report something, skip to [Reporting](#reporting): the issue forms ask for
exactly what is needed to act.

## Setup and the commands that matter

Requirements: [Bun](https://bun.sh) 1.4.2 (`packageManager` in the root `package.json`) and
Node 22 or newer (`engines`; the docs site needs 22.12 or newer).

```sh
bun install
bun run build        # first, always: see below
bun run lint         # eslint-plugin-eslint-plugin plus this repo's own rules, after build
bun run typecheck
bun run test         # every package, on ESLint 10 and then on ESLint 9
bun run docs:build   # the docs site, plus its post-build checks
bun run check:package  # after build: publint and arethetypeswrong on each packed package
```

**Build before you typecheck.** Every plugin imports `@noctcore/eslint-utils`, and TypeScript
resolves that package through its emitted `dist/index.d.ts`. In a fresh clone, or after
`rm -rf packages/*/dist`, `tsc` fails with `Cannot find module '@noctcore/eslint-utils'` and then
reports an implicit `any` in every rule. That is not a bug in your code. Run `bun run build`
and the errors go away. CI does the same thing, in that order (`.github/workflows/ci.yml`).

**`bun run test` runs twice.** It is `test:eslint10 && test:eslint9`. The second leg sets
`NODE_OPTIONS=--import=@noctcore/eslint-test-utils/eslint9`, a Node resolve hook that redirects
every `eslint` import to `eslint@9.0.0`, the floor of the `eslint >=9.0.0 <11` peer range each plugin
declares. A rule that only works on ESLint 10 fails there, which is the point.

For a tighter loop while you work on one rule:

```sh
cd packages/eslint-plugin-security
bunx vitest run tests/rules/no-shell-interpolation.test.ts       # one rule, ESLint 10
NODE_OPTIONS=--import=@noctcore/eslint-test-utils/eslint9 \
  bunx vitest run tests/rules/no-shell-interpolation.test.ts     # same, ESLint 9

cd packages/eslint-test-utils
bunx vitest run tests/docs/plugins.test.ts -t no-shell-interpolation   # that rule's doc examples

cd site
bun test scripts                                                # the rule/doc parity guard
```

`bun run lint` (after `bun run build`) lints the repo with `eslint-plugin-eslint-plugin` and with
this repo's own plugins, loaded from their built `dist/` (`eslint.config.js` says which rules are
off here and why). CI runs it. There is no formatter: match the file you are in, two-space indent,
single quotes, trailing commas, prose wrapped near 100 columns.

## How a rule is put together

Take `packages/eslint-plugin-security` as the model; all sixteen ESLint plugins have the same shape.

| Piece | Where | Notes |
| --- | --- | --- |
| The rule | `src/rules/<rule>.ts` | Exports `<camelCaseRule>Rule`, built with `createRule` from `../createRule` |
| The creator | `src/createRule.ts` | `makeCreateRule('<short>')` from `@noctcore/eslint-utils`; it bakes the rule's `meta.docs.url` as `https://noctcore.github.io/eslint-plugins/rules/<short>/<rule>/` |
| Registration | `src/rules/index.ts` | The `rules` map, keyed by the unprefixed rule id |
| The preset | `src/configs/recommended.ts` | `'noctcore-<short>/<rule>': 'error'`, or leave it out on purpose (see the severity policy) |
| Tests | `tests/rules/<rule>.test.ts` | `ruleTester.run(...)` with `ruleTester` from `@noctcore/eslint-test-utils`, run by Vitest |
| The doc | `docs/rules/<rule>.md` | Executed by the test suite. Read the next section before writing it |
| The README table | `README.md` in the package | Generated from the rule's `meta`: run `bun run docs:readmes` (see below) |

`<short>` is the part of the package name after `eslint-plugin-`: `security`, `react`, and so on.
The plugin registers itself under the namespace `noctcore-<short>`, so a consumer writes
`noctcore-security/no-shell-interpolation`.

A rule's `meta` is what the docs site, the README table and the rule-doc header read:
`docs.description` becomes the table row, `fixable` and `hasSuggestions` become the icons. Set
`docs.requiresOptions: true` on a rule that does nothing useful until the consumer passes options
(it reports nothing, or everything, without a per-project fact such as a scope, a model registry or
an action-client list); the table and header mark it ⚙️. A rule the preset leaves off is marked
🔘 opt-in there, so a description does not need to say "opt-in" itself. `meta.deprecated` renders
as ❌ (see [Deprecating a rule](#deprecating-a-rule)). Whether a rule needs type information is not
declared anywhere; the site detects it from the source (`getParserServices(context)` means
required). Only one rule in the family needs types today, so think hard before adding a second.

File exemptions are always called `allowIn`: an array of globs naming files the rule skips. Match
them with `fileMatchesAnyGlob(context.filename, globs, context.cwd)` from `@noctcore/eslint-utils`,
which tries the absolute path and the paths relative to the working directory and the workspace
root, so `apps/server/**` and `**/server/**` both work. Read the option with
`resolveAllowIn(options, aliases, defaults)` and keep `allowIn` out of `defaultOptions`. Rules that
shipped another name (`allowedFiles`, `ignorePaths`, `ignore`, `allow`) keep it as a deprecated
alias through 1.x, described with `allowInAliasDescription`. An option that turns a rule on for some
files (`include`, `files`) is a scope, not an exemption, and keeps its own name.

### Generated README tables and doc headers

`bun run docs:readmes` (`site/scripts/readmes.ts`) writes two things from the rules' source `meta`
and each package's `recommended` preset:

- the rules table in every package `README.md`, between `<!-- begin generated rules -->` and
  `<!-- end generated rules -->`, with one legend and one column set for every plugin
  (✅ on in `recommended` at `error` · 🔘 opt-in, not on in `recommended` · ⚙️ needs options ·
  🔧 `--fix` · 💡 suggestions · 💭 needs type info · ❌ deprecated). Every rule is exactly one of
  ✅ or 🔘 in the Preset column, so a rule left out of the preset never looks like a blank row.
  `lint-meta-rules` gets a table of rule id, factory, entry point and category instead;
- a one-line status header in every `docs/rules/<rule>.md`, right after the title and blockquote
  summary, between `<!-- begin generated rule header -->` and `<!-- end generated rule header -->`.
  The site page drops it and shows the same facts in its own facts panel, built by `factsPanel` in
  `site/src/lib/facts.ts` and rendered by `site/src/components/RuleFacts.astro` (an ESLint rule:
  package, preset, severity, autofix, suggestions, options, type information; a lint-meta rule: its
  package, what runs it, factory, entry point, category and whether it fails CI by default).

Never edit between the markers by hand. Run the command after adding a rule, changing a
description, or moving a rule in or out of the preset, and commit what it writes. Running it twice
changes nothing. `site/scripts/readmes.test.ts`, part of `bun run test`, regenerates both in memory
and fails with "Run `bun run docs:readmes`" when a file on disk differs. A new package README needs
the marker pair once, where its table goes.

Do not edit the `VERSION` constant in `src/index.ts`. It is rewritten from `package.json` by
`bun run sync:versions` during a release, and `packages/eslint-test-utils/tests/plugin-meta.test.ts`
fails if the two disagree.

### README and rule-doc templates

Every package README and every rule doc has the same sections in the same order, so a reader finds
the same thing in the same place on every page. `site/scripts/structure.ts` holds both templates.
`structure.test.ts` checks every README and doc under `bun run test`, and `sync.ts` checks each doc
again while it renders the site. A section that is missing, out of order or not in the template
fails both, with a message naming the section. Anything specific to one package or rule goes in a
`###` under the template section it belongs to.

An ESLint plugin's README, after the `# @noctcore/eslint-plugin-<x>` title, one or two sentences on
the defect class it catches, the **Docs:** link and a "Not a good fit for..." line:

| Section | What goes in it |
| --- | --- |
| `## Requirements` | ESLint 9+, flat config only, and that `recommended` sets no `files` or parser |
| `## Install` | The one-line install |
| `## Quick start` | One flat config: `files`, `@typescript-eslint/parser` and the spread `recommended` |
| `## Opt-in rules` | One config block that turns on every rule that is off, left out of `recommended` or ⚙️, with realistic options. Required exactly when the package has such a rule |
| `## Rules` | The generated table (see above), then any short note about it |
| `## Severity policy` | One line and the link to the site |
| `## Credits` | Optional: the licence credit for ported rules, verbatim |

`lint-meta-rules` is not an ESLint plugin, so its README has `## What it checks`, `## Install`,
`## Run with the harness` and `## Rules`.

A rule doc, after the title, the blockquote summary and the generated header:

| Section | What goes in it |
| --- | --- |
| `## Why` | The defect and what it costs, usually with a first `bad` and `good` pair |
| `## What it flags` | Every shape it reports, with examples; autofix and suggestion notes go here as `###` |
| `## What it does not flag` | The legitimate code that looks similar and stays silent, and the known blind spots. Not `Limits`, `Limitations` or `Blind spots` |
| `## Options` | The options table, then a snippet that enables the rule with them. Present exactly when the rule takes options (a non-empty `meta.schema`; always for a lint-meta factory) |
| `## When not to use it` | Who should leave it off |
| `## Related` | Optional: sibling rules and how they differ |
| `## Credits` | Optional: the licence credit for a ported rule, verbatim, last |

Packages listed in `RULE_PAGE_PACKAGES` (`site/scripts/structure.ts`) use the rule page template
below instead. It is being piloted on `architecture`; a package moves over by being added to that
list once its docs are rewritten.

### Rule page template

Every rule page answers the same questions in the same order: what is this, what will I see, what
code causes it, what do I change, how do I configure it, and when should I leave it off. A reader
who arrived from an editor report finds the message, the cause and the fix without reading the
rest. After the title, the blockquote summary and the generated header:

| Section | What goes in it |
| --- | --- |
| `## In short` | 2 or 3 plain sentences: what the rule wants and what it reports. No list, code block, table or quote. The site sets it as a band under the title |
| `## What you will see` | The generated message list (`bun run docs:readmes` writes it from `meta.messages`, between `<!-- begin generated messages -->` markers), then one sentence naming each `{{placeholder}}` |
| `## Code that triggers it` | Why the rule exists, then one `###` per distinct shape it reports. Diagrams go here |
| `## What it does not flag` | The legitimate look-alikes and the known blind spots, with `good` examples where they help. Notes such as "Edits to other files" go here as `###` |
| `## Options` | Present exactly when the rule takes options: the `Option / Type / Default / Meaning` table, the enabling snippet, then `###` notes per option, and a plain "**In `recommended`:**" line when the rule is left out of the presets |
| `## When not to use it` | Who should leave it off |
| `## Related` | Optional: sibling rules and how they differ |
| `## Credits` | Optional: the licence credit, verbatim, last |

Each `###` under `## Code that triggers it` is one shape, in this order:

1. A `bad` fence with `message=<id>[,<id>]`: the ids it must draw. Every report's id must be named,
   and every named id must be drawn, as a report or as an editor suggestion.
2. Optionally, a `text report` fence right after it: the messages ESLint prints for that block,
   filled in, separated by a blank line. The harness compares it to the real output word for word,
   so the page shows the user exactly what their editor shows. Use one wherever placeholders make
   the generic message hard to picture. When it only repeats messages that have no placeholders,
   the site leaves it out (the check still runs), so it never shows the card twice.
3. A paragraph that starts with `**The fix:**`: what changed and why, in a sentence or two.
4. The `good` fence: the same code after that change.

On the site, each shape is its own block with a hairline above it. The options an example lints
with sit on a framed line above its frame, shown once per shape until they change. A frame title
keeps the verdict and the file name whole on a phone and shortens the start of the path, and code
that runs past the frame shows a soft edge on the side that has more.

What the checks enforce, and where:

- `structure.ts` (`checkRulePageBody`): the section order, In short as 2 or 3 sentences, the
  generated list present, each shape as bad, fix, good.
- `docExamples.ts`: every listed message id is drawn by some example as the kind it is listed as,
  every `bad` block names its ids, and every `text report` fence matches the output.
- `structure.ts` (`checkOptionsTable`), run while syncing: the table lists exactly the schema's
  top-level keys, each simple type as the schema spells it, each default from `defaultOptions`,
  and each deprecated alias (a schema description starting "Deprecated alias") says so first. A
  long enum or an object type is written by hand under a name the docs define (`SemanticCategory`).
- `readmes.test.ts`: the generated list is current, so a changed message fails until
  `bun run docs:readmes` runs.

A rule that reads the disk (a sibling file, a folder listing) runs its examples against a real
folder: `fixture=<dir>` lints the example as `packages/<pkg>/tests/fixtures/<dir>/<filename>`, with
that folder as the working directory. Put the fixture folders under `tests/fixtures/docs/`, one
per state the page describes (a bad folder and a fixed folder), and keep them minimal. A fixture is
a folder strictly below `tests/fixtures`, and the example's file sits strictly inside the fixture.
Both are checked as written and by real path, so each of these fails the doc test: `..`, an
absolute path, an empty or `.` segment, an empty `fixture=`, the fixtures root itself, and a link
anywhere in `fixture=` or `filename=` that resolves outside (for a file that is not on disk, the
real path of its deepest existing folder decides). An empty `message=` fails it too.

Keep every true fact a page had when you move it to the template: restructure, do not drop. A
`prose` fence with a reason stays the exception for what genuinely cannot run.

#### Diagrams

A diagram earns its place when the rule is about a shape the reader has to picture: a folder
layout, a boundary, a hop count, a merge. The package page gets an overview of where each rule
looks. Diagrams are hand-written SVG; no Mermaid, no generated images.

- Files live in `packages/<pkg>/docs/diagrams/`: `<name>.svg` (680 wide) and `<name>.narrow.svg`
  (360 wide, stacked for phones). The site shows the narrow one when the plate is under 34rem.
- Every file starts with the same shared `<style>` block (copy it from an existing diagram), so
  GitHub renders it in the site's colours and follows the reader's dark mode. Use only its classes:
  `d-box`, `d-chip`, `d-chip-key` (the file in question), `d-chip-ok`, `d-chip-bad` (dashed, red),
  `d-wire`, `d-leader`, `d-ok`, `d-bad`, `d-stop`, `d-flow`, and the text classes `d-label`, `d-note`,
  `d-code`, `d-code-key`, `d-code-ok`, `d-code-bad`, `d-kicker`. No `id`, no inline `fill`,
  `stroke` or `style`, no em or en dashes. Red means "reported" and nothing else; teal means
  "allowed" or "fixed".
- The site inlines the drawing without its style block, so `components.css` (`.rule-diagram .d-*`)
  colours it from the theme tokens and the theme toggle recolours it.
- A rule doc embeds one with an image line: `![<text version>](../diagrams/<name>.svg "<caption>")`.
  The alt text is the full text version: every fact the drawing shows, in sentences, shown under
  a "Text version" disclosure and read by screen readers. The title is the caption, one or two
  sentences with the takeaway, and may use `**bold**` and code spans. A package page uses
  `<RuleDiagram pkg name description caption />` the same way.
- `site/scripts/diagrams.test.ts` checks that every drawing is referenced and has its twin, that
  the style blocks match, that every class is styled, and the facts each drawing states (rule
  names, defaults, option keys) against the rules' meta. A new drawing that states a fact adds a
  test for it there.

### The doc is executable

`docs/rules/<rule>.md` opens with a level-one heading of the full rule id in backticks and a
one-line blockquote summary; the site turns those into the page title and description. The
generated status header follows them (see above). What makes
these docs unusual is that the code examples run. `packages/eslint-test-utils/tests/docs/plugins.test.ts`
imports every plugin from source, reads every doc, lints every labelled example with only that rule
enabled, and fails when an example disagrees with its label. It runs as part of `bun run test`,
in both ESLint legs, so a doc that drifts from its rule fails CI.

The rules of the fences, from `packages/eslint-test-utils/src/docExamples.ts`:

- Every `ts` or `tsx` fence needs a label after the language: `bad`, `good` or `prose`. An
  unlabelled `ts` fence is itself a failure, so nothing sits in a doc unexamined. An unlabelled
  `js` or `jsx` fence (a config snippet) is left alone, but label one and it runs like the rest.
  Other languages (`jsonc`, `text`, `sh`) are never run.
- A `bad` example must draw at least one report from the rule. Add `reports=N` to pin the count
  when the block shows several violations. A parse error is a failure, not a report.
- A `good` example must draw no message at all. A parse error counts as a message.
- A `prose` example is not run and must say why: `reason="the rule reads sibling files from disk"`.
- Examples lint as `src/example.<lang>` unless the fence says `filename=src/api/client.test.ts`.
  Options go on the fence as JSON: `options={"actionClients":["authActionClient"]}`.
- A `good` example must be the fix for a `bad` one, not a way around the rule. It runs under the
  filename and options of some `bad` block in the same doc. If moving the file is the documented
  fix, mark the good block `relocation`; if different options are, mark it `reconfigured`.
- A doc needs at least one `bad` and one `good` example, or a `prose` one with a reason.
- On a rule page template package (see above), `message=`, `text report` fences and `fixture=`
  add the message, output and on-disk checks described under "Rule page template".

So a fence line looks like ` ```ts bad options={"checkLoops":true} ` or ` ```tsx good relocation `.
The pending-fix shape and the doc-to-page pipeline are described at the top of
`site/scripts/sync.ts`, which is also where `options={...}` is rewritten into something the site's
code renderer accepts.

### Rule and doc parity is pinned by hand

`site/scripts/parity.test.ts` (run by `bun run test` through the site workspace, and by
`bun test scripts` inside `site/`) checks three things across the whole repo: every exported rule
has a doc, every doc belongs to an exported rule, and the inventory sees **exactly
`EXPECTED_RULE_COUNT`** rules and docs. That constant is deliberate: the set comparison alone
passes if the inventory goes blind, so the number must be changed by hand, in the same commit that
adds or removes a rule and its doc. If your branch is green everywhere except a test named "the
inventory sees exactly N rules and N docs", this is why. Bump it. When two branches each add a
rule, the second to rebase conflicts on that line: keep main's number plus your own additions.

The same file also lists by name the `lint-meta-rules` rules that live behind sub-entry points
(`/i18n`, `/prisma`, `/resolved-config`, `/session`, `/trpc`, `/typescript`). Adding one of those
means adding it to that list too, and a new sub-entry point also goes in `LINT_META_SUBPATHS` in
`site/scripts/inventory.ts`.

### Severity policy: `error` or `off`, never `warn`

Every rule in every preset is `error` or `off`. A warning is a rule nobody obeys. This is enforced,
not just stated: each plugin's `tests/configs/recommended.test.ts` fails on any preset entry that is
not `error` or `off`, and a second test in the same file makes leaving a rule out a decision you
write down: every rule is either in the preset or listed by name in `OMITTED_FROM_PRESETS`. A third
test requires every rule with `meta.docs.requiresOptions` to be in that list, because a preset entry
that checks nothing reads as coverage the project does not have. Add a comment in
`src/configs/recommended.ts` saying why a rule is left out. Each preset also carries a `name`
(`noctcore-<short>/recommended`), which the ESLint config inspector shows.

That gives a new rule two ways to ship, and you should know which before writing it:

- **In `recommended` at `error`.** For a rule that is precise on any codebase without knowing
  anything about the project.
- **Left out of the preset, opt-in.** For a rule that needs a per-project fact (an action-client
  name, a workspace scope, a list of tenant models) or that trades precision for coverage. It
  stays exported and documented; the consumer enables it with their options. With an empty
  option list the rule should either match nothing or report everything, never guess.

There is no third option. If your rule only feels safe at `warn`, it is not precise enough yet.
The [severity policy](https://noctcore.github.io/eslint-plugins/getting-started/#severity-policy)
and the [adoption guide](https://noctcore.github.io/eslint-plugins/adopting/) on the site say the
same thing to consumers.

### Deprecating a rule

A rule is deprecated, not deleted, when it is renamed, merged into another rule or no longer worth
keeping. Consumers who enabled it by name keep a working config until the next major, and ESLint
lists it under "deprecated rules" in their output. To deprecate one:

1. **Set `meta.deprecated` to ESLint's `DeprecatedInfo` object**, and mirror the replacements in
   the older `meta.replacedBy` list:

   ```ts
   meta: {
     deprecated: {
       message: 'Merged into `no-shell-interpolation`, which also covers `execFile`.',
       deprecatedSince: '0.9.0', // the version this change is released in
       availableUntil: '1.0.0', // the next major; null to keep it frozen indefinitely
       replacedBy: [{ rule: { name: 'no-shell-interpolation' } }],
     },
     // ESLint 9.0 to 9.20 only report replacements from this list.
     replacedBy: ['no-shell-interpolation'],
     // ...type, docs, messages and schema unchanged
   },
   ```

   The object form is what ESLint 9.21+ and 10 read, and `@typescript-eslint/utils` types it, so
   `createRule` accepts it on both ESLint versions the tests run against. A replacement with no
   `plugin` is a rule in the same plugin; for a rule in another noctcore plugin add
   `plugin: { name: '@noctcore/eslint-plugin-<short>' }`. `replacedBy: []` says there is no
   replacement. The site reads both forms, but always write the object: the plain
   `deprecated: true` form carries no version or message, so the docs can only say "Deprecated".
2. **Keep the rule exported, tested and documented.** Do not change what it reports.
3. **Take it out of `recommended`**, and add it to `OMITTED_FROM_PRESETS` in that package's
   `tests/configs/recommended.test.ts` (create the list if the package has none). A deprecated
   rule is in no preset, not even at `off`.
4. **Run `bun run docs:readmes`.** The README row gets ❌ and "Replaced by ...", and the rule doc's
   generated header gets `❌ Deprecated since <version>: <message>. Use <replacement> instead.`
   The site page shows the same sentence in a caution banner, the sidebar and the rule tables mark
   it, and `rules.json` and `llms.txt` carry `deprecated` and `replacedBy`.
5. **Add a `minor` changeset** that names the replacement and says what a consumer has to change:
   nothing breaks, but a config that enables the old rule should move to the new one before
   `availableUntil`.

`site/scripts/deprecation.test.ts` fails if a deprecated rule is in a `recommended` preset, if a
`replacedBy` id is not a rule in this repo (or is itself deprecated), or if the rule's doc lacks
the generated deprecation header.

**Removing it** is a breaking change: a config that names a missing rule stops ESLint with an
error. Remove a deprecated rule only in the release its `availableUntil` names, and never before
it has shipped deprecated in at least one minor. Removing it also means deleting its doc,
lowering `EXPECTED_RULE_COUNT` and a changeset that says so loudly.

### No new single-rule packages

`llm` and `rsc` hold one rule each and stay as they are: maintained, released with the rest, and
not merged into a new package. Do not add another package for a single rule. A new rule goes into
the existing package whose domain fits best, and a new package starts only with several rules and
a consumer ready to use them (owner decision, 2026-11-10).

### What makes a rule acceptable here

The plugins earn their place by catching what generic linters and TypeScript cannot see, at a
precision that lets them run at `error`. A rule that fires on legitimate code at `error` teaches
people to disable the plugin, which costs more than the rule ever caught. So a proposal is judged on:

- **A defect class, not a preference.** Name what breaks in production, or what a reviewer
  reliably misses, when the pattern is present. "It is cleaner" is not a defect.
- **Why nothing else catches it.** If `typescript-eslint`, `eslint-plugin-react`, `unicorn`,
  `import` or the compiler already has it, we do not need a copy.
- **What it must not flag.** This is the question that separates a rule from a wish. Write the
  legitimate code that looks like the bad code, and show the rule stays silent on it. If the only
  way to stay silent is an allowlist, the rule is opt-in.
- **Mostly syntactic.** Prefer shapes the AST proves over heuristics on names. One rule in the
  family uses type information; it is the exception and it fails loudly without a program.
- **Framework-agnostic and de-projected where it can be.** No hardcoded repo layouts, scopes or
  file names; those are options with sensible defaults, as in `monorepo/no-deep-package-imports`
  and `security/server-action-through-client`.
- **Measured where possible.** Before `no-unguarded-web-storage` shipped it was counted on real
  code: 39 unguarded calls in 19 files, every inspected hit a true positive. Numbers like that are
  the strongest argument a proposal can carry.

Open a rule proposal issue before writing a rule you are not sure about. The form asks these
questions, and answering them first saves the round trip.

### `lint-meta-rules` is different

`packages/lint-meta-rules` holds whole-repo checks for `@noctcore/harness`, not ESLint rules. A
rule there is a factory, `create<Name>Rule(options): IMetaRule`, in `src/rules/<id>.ts`, exported
from `src/rules/index.ts` and added to `RULE_FACTORIES`. A main-entry rule that must not start
running for existing `createAllRules()` callers (so it ships as a 1.x minor) is also listed in
`OPT_IN_RULE_IDS`, which a bare `createAllRules()` skips unless the id is named in
`createAllRules({ optIn })`. Tests use `bun test` (not Vitest) with the
fake context helpers in `tests/test-utils/`, and `tests/index.test.ts` lists every rule id and
factory name by hand, so it changes with each addition. Rules that need ESLint at runtime go on a
sub-entry point (`src/resolved-config.ts`, `src/prisma.ts`, `src/i18n.ts`) so the main entry never
loads it. Rules that are inert without a project's own facts (the method that mints a session, the
middleware a router guards with) go on a sub-entry point grouped by the seam they fence
(`src/session.ts`, `src/trpc.ts`) and stay out of `RULE_FACTORIES`, so `createAllRules()` never
registers a rule that checks nothing. These docs are counted by the parity guard but their examples are not executed.

## Measuring a rule: the bench

`bench/` scores rules against a labeled corpus of paired vulnerable and safe cases and publishes the
result on the site's [Benchmark](https://noctcore.github.io/eslint-plugins/bench/) page. The CI job
`bench · ratchet` runs `bun run bench --check` (after `bun run build`) and fails when a case got
worse than `bench/baseline.json`, or when that file is out of date. So a change to a measured rule
(today: six security rules) may need `bun run bench --update` and the new `bench/baseline.json` in
the same PR: always for an improvement, `--allow-regressions` plus a reason in the PR for a
deliberate trade, and `--allow-removals` to delete a case a rule handles. A false-negative or false-positive fix is best proven by adding the case to the
corpus first. The case format is in [`bench/README.md`](bench/README.md).

### Try a rule on real code before you choose its preset

Tests hold the shapes you thought of. Most false alarms come from shapes nobody thought of, and most of those can be
settled from the linted file alone, so look at real code early. The order for a new rule, or one that reports more:

1. **Write the rule**, with its tests and its doc.
2. **Try it with the fast check**, which needs no Docker:

   ```sh
   bun run build
   bun run bench:precision rule react/no-prop-drilling         # seconds: only files where the rule has a known finding
   bun run bench:precision rule react/no-prop-drilling --all   # about a minute: every file, so new findings show too
   ```

   It lints the open-source projects the bench pins and prints which judged findings stayed or went quiet, the new ones with
   their line, and the precision. Read the new ones, fix the rule, and repeat. Run `--all` before you trust a result.
3. **Have what it reports judged.** `bun run bench:precision sample --rule <plugin>/<rule>` prints the findings that need
   a verdict, for a rule in no preset after a check with `--all`. For a rule already in `recommended` it reads the record,
   so run `bench:precision --update` first. Verdicts go to `bench/precision/triage.json`; who
   judges and how is in [`bench/README.md`](bench/README.md#precision-run).
4. **Then decide on the preset.** A rule under 80% precision does not go into `recommended` (counted from 10 decided
   findings, or from three false alarms). It ships in `strict` where the plugin has one, or opt-in. A rule that joins
   needs ten judged findings, or all that `sample` offers when those are fewer.

After any change to what a `recommended` rule reports, run `bun run bench:precision --update` (this one needs Docker)
and commit `bench/precision/baseline.json` and `findings.json`: their diff lists every place that newly reports or went
quiet. The `bench precision` workflow checks them on every pull request that touches rule code, the shared utils, a
preset, the bench's code, the record or `bun.lock`, and lists on its summary page what came and went, with every verdict
that was removed or changed. It fails on a stale record, a lost true finding
and a `recommended` rule under 80%. It also runs nightly.

The Benchmark page shows that record with the verdicts in `bench/precision/triage.json`: findings and precision per rule
on real projects. Agents write the verdicts, and `bun run bench:precision sample` lists what is still to be judged.

A nightly run also puts the security rules next to other tools on the same cases (`bun run bench:compare`). It gates
nothing; its list of disagreements is a source of new corpus cases and rule issues.

## Changesets

Every change to a published package needs a changeset in `.changeset/`. `bun run changeset` walks
you through it, or write the file by hand:

```md
---
'@noctcore/eslint-plugin-security': minor
---

New rule `server-action-through-client`, shipped off and left out of `recommended`.

(what it flags, what it leaves alone, and whether a consumer's build changes)
```

The body is one entry of the release notes: the GitHub release, the root `CHANGELOG.md`, the
package's `CHANGELOG.md` and the docs changelog page are all rendered from it, through the
changesets hook of `@noctcore/harness`. Write it for a consumer reading the changelog, and always say
whether a project that spreads `recommended` as-is will see new errors.

The entry has a format that `bun run check:changesets` enforces (and the `changeset` workflow runs on
every pull request): the first paragraph is a one-line summary of at most 200 characters, then the
optional paragraphs `Behaviour change:` (what can turn a green repo red), `Action needed:` (what a
user has to do) and `Docs:` (one path on the docs site), each label first on its line in exactly that
spelling, then any further paragraphs as the entry's full text. The full example is in
[`.changeset/README.md`](.changeset/README.md).

CI enforces this: the `changeset status` job (`.github/workflows/changeset.yml`) fails a pull request
that changes a package without a changeset. A change that should release nothing, such as tests or
docs inside a package, says so with `bun run changeset --empty`.

What the history says each bump means here (`git log -- .changeset`):

- **minor**: a new rule that ships opt-in (`server-action-through-client`, security), or a new option
  with an inert default. In a package still at `0.x`, a new rule that lands in `recommended` at
  `error` is also a minor (`no-unguarded-web-storage`, react 0.4.0, which can fail a consumer's
  build), and so is a preset severity change: react 0.3.0 moved two rules from `warn` to `error` and
  said so in its body. In a package at `1.x` those two are majors, see the next bullet.
- **patch**: a false positive or false negative fixed, a crash fixed, a doc corrected, a changed
  `meta.version`. Nothing a consumer has to react to.
- **major**: a breaking change to a package at `1.x`, such as a rule entering `recommended` or a
  rule's default becoming stricter. A package still at `0.x` keeps the old habit of a minor with a
  loud changelog entry. The `version` field of each `packages/*/package.json` tells which case
  applies. Ask before you ship a major.

Releases are two-phase and automatic (`.github/workflows/release.yml`): merged changesets open a
"Version Packages" PR, and merging that publishes to npm with provenance and creates one GitHub
release for the run. You never bump a version yourself; the steps are in [RELEASING.md](RELEASING.md).

## Pull requests

Branch from `main`. Commits follow conventional commits with the package's short name as the scope:
`feat(security): add server-action-through-client`, `fix(react): ...`, `docs(site): ...`,
`ci: ...`. The PR template asks for three things: the changeset, the tests, and whether you ran the
doc examples. CI runs `build`, `typecheck` and `test`, and the docs workflow builds the site on
every PR that touches `packages/` or `site/`, so a rule without a doc fails before merge.

## Reporting

Use the issue forms; they ask for the fields a report needs to be actionable:

- **False positive**: the rule reported code that is correct. Rule id, the code, the message, why
  the code is correct, versions.
- **False negative**: the rule stayed silent on code it documents as bad.
- **Rule proposal**: the defect class, why a generic linter cannot see it, and what it must not flag.
- **Crash or install problem**: a rule that throws, a plugin that fails to load, packaging.

For anything about the docs site, the `site` label. For `lint-meta-rules` or the harness side,
`pkg: lint-meta-rules`.
