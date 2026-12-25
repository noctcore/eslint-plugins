# bench

A labeled corpus and a scorer that measure what each rule catches and what it wrongly reports.
Private workspace, never published. The scores are on the docs site at
[/bench/](https://noctcore.github.io/eslint-plugins/bench/).

```sh
bun run build                 # the bench imports each plugin from its built dist/
bun run bench                 # score, print the tables, write out/report.md and out/bench.sarif
bun run bench --check         # what CI runs: exit 1 on a regression or a stale baseline
bun run bench --update        # rewrite baseline.json after adding cases or improving a rule
bun run bench --plugin security
bun run bench --variant security/ssrf/express-link-preview.vuln.js.case~via-helper   # print one variant
bun run bench --promote security/ssrf/express-link-preview.vuln.js.case~via-helper   # commit its pair as cases
```

## How a case is written

One case per file under `corpus/<plugin>/<category>/`, named `<pair>.vuln.<ext>.case` or
`<pair>.safe.<ext>.case`. The trailing `.case` is deliberate: the corpus is vulnerable on purpose, and
code scanners (CodeQL runs on this public repo) and the repo's own `eslint .` only read known source
extensions, so they leave it alone. The scorer lints each case under its virtual name without `.case`
(`x.vuln.ts.case` as `x.vuln.ts`), so parsers and `files` globs behave as for real source. Point your
editor at `*.ts.case` as TypeScript if you want highlighting. The answer lives in the file:

```js
// @bench category=ssrf cwe=CWE-918 framework=express pair=express-link-preview title="link preview fetches the posted URL"
router.post('/preview', async (req, res) => {
  const response = await fetch(req.body.url); // expect: security/no-user-controlled-fetch-url
});
```

- **Line 1** is the header: `category` (the folder name), `cwe` (optional, `CWE-<n>`), `framework`
  (`express`, `koa`, `nest`, `node`, or whatever the plugin's shapes are), `pair` and a quoted `title`
  that says what the code does. The title is what the docs site lists.
- **A vulnerable case** is named `<pair>.vuln.<ext>.case` and carries `// expect: <plugin>/<rule>` on
  each line that must be reported. A report matches only when it starts on the labelled line (not when
  its range merely covers it), so put the label on the line where the reported node begins. Inside
  JSX, `{/* expect: <plugin>/<rule> */}` works too. The label states the truth about the code, not
  what any rule can see today.
- **A safe twin** is named `<pair>.safe.<ext>.case` (more twins: `<pair>.safe-2.<ext>.case`) and has a
  line that is only `// ok`. It has the same shape as its vulnerable twin and differs by the guard (for
  cookies: by the flags on the same cookie). A safe twin must be safe against real inputs, not just
  look guarded: `new URL(x, origin)` plus an origin check still lets `/.//evil.com` through as a
  pathname, `writeHead` does not encode a raw tab, an `execFile` argument can still be an option. Nest
  cases declare their `ValidationPipe` in the file, so a DTO decorator is never assumed to run.
- Every pair needs at least one of each. `.js`, `.jsx`, `.ts`, `.tsx`, `.mjs` and `.cjs` (each followed
  by `.case`) all work; everything is parsed with `@typescript-eslint/parser`.
- The bench blanks its own comments (header, labels, `// ok`) before linting, column for column, so
  a rule never sees the answer.

Each category folder has a `category.json`:

```json
{
  "title": "Path traversal",
  "cwe": "CWE-22",
  "rules": ["security/require-path-containment"],
  "overrides": { "security/require-path-containment": "error" }
}
```

`rules` are the rules the category measures. `overrides` are ESLint rule entries layered over the
plugin's `recommended` preset for this folder only: that is how an opt-in rule is switched on, and
where options a real project would set are recorded (`["error", { "requestObjects": ["ctx"] }]`).
Keep them to what a consumer would actually configure; an override that only exists to make a number
look better defeats the point.

## How it scores

- Every `expect` label is one positive: **TP** when its rule reports a problem starting on that line,
  **FN** otherwise.
- Every safe case is one negative for each measured rule that runs on it: **FP** when that rule reports
  anything in the file, **TN** otherwise. A measured rule is any rule some category of the plugin lists
  in `rules`; it runs on a category when the preset or that category's `overrides` turn it on. So a
  preset rule is also charged for firing on another category's safe code.
- **Detection** = TP / (TP + FN), **false alarms** = FP / (FP + TN), **J** (Youden's J) = detection
  minus false alarms, per rule and per category, computed over a rule's own categories, where every
  case has a twin. Negatives from other categories are cases like any other (the ratchet guards them)
  and show as the "elsewhere" count (`crossFp` of `crossSafe`), but stay out of the rates, where
  hundreds of unrelated TNs would only dilute the false-alarm rate.
- A measured rule's report on an unlabelled line of a vulnerable case is an **extra**, shown in its own
  column: often a real false alarm on the code around the sink. Any other rule's report is "stray".
  Both show up in the SARIF log (`properties.benchRole`); neither moves the four counts.

## The baseline and the ratchet

`baseline.json` records the outcome of every case. `--check` compares case by case and fails when a
case got worse (TP to FN: a rule stopped catching something; TN to FP: a rule started firing on a safe
twin), and also when the file is merely out of date, so the site never shows stale numbers.

- **Adding cases a rule misses is fine.** Run `--update`; they are recorded as known gaps and the
  report lists them. The corpus may grow ahead of the rules.
- **Improving a rule** (FN to TP, FP to TN) updates the baseline in the same PR.
- **Accepting a regression** needs `--update --allow-regressions`, and shows up in the diff of
  `baseline.json` for review.
- **Removing cases**: `--update` lists every removed case, and refuses to drop one that was TP or TN
  (deleting a handled case is the other way to hide a regression) unless `--allow-removals` is passed.
  Renaming a case file counts as a removal plus an addition.

What this guarantees: no recorded case gets worse, and no handled case disappears, without a flag that
shows in review. It does not promise the rates only rise: adding a case a rule misses lowers its
detection, by design.

## Variants

Hand-written cases rarely cover rewrites that keep the meaning: a renamed import, a helper in between, a
template string written as concatenation. Every run also generates **variants** of every case (vulnerable and
safe): semantics-preserving rewrites, made at bench time and never committed. A rule should give a variant the
same verdict as its case (metamorphic testing). A vulnerable variant it misses, or a safe variant it reports,
names the shape the rule depends on.

Each transform plans text edits on the case's AST (from `@typescript-eslint/parser`, the parser the scorer
lints with) and is skipped where it does not apply; it never fakes a rewrite. Every variant must parse and keep
exactly its case's labels, or the run fails. A variant's id is `<case file>~<transform>`.

| Transform | What it rewrites |
| --- | --- |
| `rename-locals` | every local variable, function and class gets an opaque name (`local1`, ...) |
| `rename-params` | every function parameter gets an opaque name (`param1`, ...), `req` and `ctx` included |
| `import-alias` | imported bindings are aliased: `import { exec as imported1 }`, `const { exec: imported1 } = require(...)` |
| `import-namespace` | named imports go through a namespace: `import * as childProcess`, `const childProcess = require(...)`, then `childProcess.exec(...)` |
| `esm-to-cjs` | a JavaScript ES module that exports nothing, rewritten as CommonJS |
| `cjs-to-esm` | a CommonJS file rewritten as an ES module (`__dirname` becomes `import.meta.dirname`); skipped when a `require` has no single ESM spelling, such as `require(m).default` |
| `node-prefix` | Node builtins toggle the `node:` prefix |
| `via-variable` | the sink value is first stored in a local: `const relay = req.body.url;` then `fetch(relay)` |
| `via-helper` | the sink value passes through a local identity function: `fetch(forward(url))` |
| `via-object` | the sink value travels in an object property: `holder.value` |
| `via-destructuring` | the sink value is destructured first: `const { url } = req.body;` |
| `via-spread` | the sink value goes through a spread: `{ ...req.body }`, `fetch(...[url])`, `{ ...options }` |
| `via-array` | the sink value travels as an array element: `items[0]` |
| `string-concat` | template literals become `+` chains, line by line |
| `string-template` | `+` chains that start as string concatenation become template literals |
| `string-concat-method` | templates and `+` chains become `'...'.concat(...)` |
| `string-join` | templates and `+` chains whose every piece is provably a string become `['...', x].join('')` |
| `promise-await` | the sink value is awaited through `Promise.resolve` first (async functions only) |
| `promise-then` | the sink statement runs in a `.then` callback that receives the value (async functions only) |
| `callback` | the sink statement runs in a callback that receives the value: `[url].forEach((relay) => { ... })`, led by `;` after a line without one |
| `arrow-to-function` | arrow functions that do not read `this` or `arguments` become function expressions |
| `function-to-arrow` | anonymous function expressions that do not read `this` or `arguments` become arrows |
| `ts-annotations` | TypeScript only: unannotated variables and parameters get annotations |
| `ts-as-cast` | TypeScript only: the sink value gets an `as` cast in parentheses, led by `;` when it opens a statement after a line without one |
| `ts-non-null` | TypeScript only: the sink value gets a `!` assertion |

The `via-*`, `promise-*`, `callback` and `ts-as-cast` / `ts-non-null` transforms rewrite around the sink. In a
vulnerable case the sink lines are its labelled lines; a safe twin has no labels, so each labelled line of its
vulnerable twin is matched to the twin's line that does the same thing (same callee, assignment target or
property) and shares the most identifiers. On a sink line the value is the first property chain on a
function-local variable or parameter (`req.query.next`, `dto.url`), else the first such local read; a method's
receiver (`res` in `res.redirect`), module-level constants, imports and globals are never moved. A line that
reads no local value, such as a cookie flag inside an options object, moves the options object instead. A
rewrite that needs a new statement puts it on its own line before the statement holding the sink, so the sink
and its label move down together and the label still states where the problem is. Such a rewrite, and a
callback that receives the value, reads it before the statement runs, so it applies only to a value the
statement always reads: never one on the right of `&&`, `||` or `??`, in a branch of a ternary, behind an
optional link, in a destructuring default, in the branch of an `if` without braces, in the body of a `with` or in
a loop. The object of a `with` is read once and may move; from the test of a `while` or `do`-`while`, which is read
on every pass, only a local name that nothing assigns again may move, never a property, and not where a write
can hide from the scope analysis (a file with a direct `eval` or a `with`, `arguments`, or a parameter of a
function that mentions `arguments`).

Assumptions worth knowing when reading a flip: module interop is taken as the usual one (`import x from 'm'`
reads what `require('m')` returns); `promise-then` and `promise-await` add a microtask before the sink.
`[a, b].join('')` renders `null` and `undefined` as empty strings where a template prints them, so
`string-join` applies only when every piece is provably a string (a literal, a template, `typeof`, `String(x)`,
`encodeURIComponent(x)`, a `+` with a string operand, or a `const` holding one); a `string` type annotation is
not proof, since absent request data is `undefined` whatever its type says. Templates, `+` and `.concat()`
differ only for an object with its own `valueOf` or `Symbol.toPrimitive`, which request data never is.

**Scoring.** A variant is linted and classified exactly like its case, but a safe variant is a negative only for
the rules of its own category (other categories' rules already get every safe case). The report adds a
"Variants" section: per rule, the transforms it is invariant to and the ones it fails on, a table per rule and
transform (holds, missed, false alarms, gained), and every variant that flips a caught or clean case.
**Missed** is a case the rule catches whose variant it misses (TP to FN); **false alarm** is a clean case whose
variant it reports (TN to FP); **gained** is a known gap whose variant is not one, which still means the
verdict hangs on the shape. The bench aims for at least 10 variants per case; the report lists any case whose
shape allows fewer.

**The ratchet.** `baseline.json` records every variant outcome under `variants` (`<file>~<transform>#<rule>`)
and the per-transform counts under `variantRules`. `--check` and `--update` treat them exactly like case
outcomes: a variant going from TP to FN or from TN to FP is a regression, and a TP or TN variant that
disappears (a transform changed or stopped applying) is removed protection. Failing variants are expected:
they are recorded as known gaps, the same way a missed case is. Changing a transform's output changes variant
ids and outcomes, so it updates `baseline.json` in the same PR.

**Promoting a variant.** A flip worth keeping regardless of how the generator evolves becomes a committed
case: `bun run bench --promote <file>~<transform>` writes the whole pair rewritten by that transform as a new
pair `<pair>-<transform>` next to the original (a twin the transform does not apply to is copied unchanged, so
the pair still has both kinds). Review the title and labels, then run `bun run bench --update`.
`bun run bench --variant <file>~<transform>` prints a variant without writing anything.

## Advisory replay

A corpus we write shares our blind spots, so the bench also replays published npm vulnerabilities: the code
at the commit before the fix must be reported, the code at the fix must not.

```sh
bun run build
bun run bench:replay                  # fetch, lint in a container, write out/replay/report.md and report.json
bun run bench:replay --check          # what the nightly job runs: exit 1 on a regression, an unlinted advisory or a stale baseline
bun run bench:replay --update         # rewrite advisories/baseline.json (refuses a regression, an unlinted run, a dropped result, changed options or a scope changed to out without --allow-regressions)
bun run bench:replay fetch            # only fetch the pinned files into out/replay-cache/
bun run bench:replay collect --cwe CWE-78 --limit 10   # print candidate manifest entries
```

Docker must be running: the lint step always runs in a container.

**The manifest** (`advisories/manifest.json`) stores no code. Each entry names the advisory (`GHSA-...`), the npm
package, the GitHub `owner/repo`, the CWE, the vulnerable commit (the fix commit's parent), the fix commit, the
touched files (optionally with `lines`, 1-based ranges in the vulnerable file that a report must start in), a
`scope` and a one-sentence `note` on the call and the flow. An entry may name `rules`, the category rules that
model its sink, when not all of them do (a DOM `innerHTML` write is not a server response), and `options` for an
advisory whose source a rule only knows once a consumer names it (see **Configured detections**). `excluded` lists
candidates that were read and left out, with the reason: the fix in the listed files is not a fix of the CWE's
flaw (a version bump, an access control change filed under SSRF), or it duplicates another entry's commit.

**Configured detections.** `options` maps a `security/<rule>` id to that rule's options object, for example
`{ "security/require-path-containment": { "requestObjects": ["doc"] } }`. The advisory is linted a second time with
them and the outcome is recorded and ratcheted apart (`configured` in the baseline), listed in the report under
"Detected when the source is named" with every related report and its message, and never counted in the rates. The
options replace the category's own options for that rule, they do not merge with them, and an entry with `scope:
"out"` cannot carry any. Name the value that carries the attack, not an object around it, check that the report
message names it (a report on a trusted value of the same object is a detection for the wrong reason), and list
only the guards and sanitizers a consumer would really configure. Say in the `note` what the name stands for. A test
lints every committed `options` through the rule's schema, so a misspelled option fails the pull request and not the
nightly run.

**Selection** is mechanical, so the sample is not picked by what the rules catch: `collect` takes reviewed npm
advisories for the CWE from the GitHub Advisory Database, newest first, that link exactly one fix commit whose
commit has one parent and modifies 1 to 5 JavaScript or TypeScript source files (tests, docs, examples, samples,
fixtures, built, vendored, minified and bundled files do not count). It never writes the manifest: a candidate
has `scope: "TODO"`, which fails validation until a person has read the fix.

**Scope** is set by hand from the diff, before looking at what the rules report, never by the runner and never
from the lint result. A case is `in` scope when one of its files, at the vulnerable commit, holds the dangerous
call itself receiving the vulnerable value, including when that value is only a library function's parameter and
when the rule obviously misses the shape today. It is `out`, with a `scopeReason`, only when a single-file,
syntactic rule cannot see it in principle:

| `scopeReason` | Meaning |
| --- | --- |
| `cross-file` | the untrusted value reaches the sink through code in another file of the package |
| `dependency-sink` | the dangerous call happens inside a dependency; the touched file only passes the value on |
| `template-engine` | the flaw is in template compilation or output escaping, not in a call the rules model |
| `sanitizer-logic` | the flaw is a bypass of a validator or sanitizer written in the file; there is no unguarded sink to report |

Out-of-scope cases are still linted and listed, with their own columns in every table, so a rule that catches
one anyway shows, and the tag cannot hide a result.

**Safety.** Every manifest field is validated before any request or path join: `owner/repo` shape, 40-hex
SHAs, relative `/`-separated paths with no `.` or `..` segment. `fetch` downloads one raw file per request from
`raw.githubusercontent.com` at the pinned commit (no clone, no submodules, no hooks, no install) and stores it as
`<path>.fetched` under `out/replay-cache/`, so no tool that picks files by extension treats it as source. A
redirect is refused, not followed (`redirect: 'error'`), and the body is read as a stream that stops at 2 MB, so a
response without a `content-length` is never held in memory whole; both count as a failed download. A network
error, a 429 and a 5xx are tried again, up to three tries per file with a doubling wait, so a short burst from the
host does not fail a healthy run; a redirect, any other status and an oversized body are final at once, and a file
that outlasts its tries is a failed download like any other. The
lint step then runs `bun bench/src/replay/cli.ts lint` in `oven/bun` (pinned by digest) with
`--network none --read-only --cap-drop ALL --security-opt no-new-privileges`, the repository and the fetched
files mounted read-only and one writable output directory; `lint` refuses to run outside that container. The
repository is mounted at `/repo` and the container is only ever handed POSIX paths, so the replay runs the same
from a Windows checkout (`C:\...`) as from macOS or Linux. ESLint
parses the fetched files from strings (`Linter#verify`), with their inline config comments ignored so a
`/* eslint-disable */` in them cannot hide a report. Nothing fetched is installed, imported or run.

**Scoring.** Each advisory is linted with the corpus category whose `category.json` names its CWE, with the same
config the corpus uses (`recommended` plus the category's `overrides`). A file has more than one sink and most
survive the fix untouched, so a report counts only when it is **near the fix**: in the innermost function around it
(by line and column, so a sink on the line where its own callback starts belongs to the outer function), when that
function holds a line the fix changed on that side (a line diff of the two versions; an insertion also touches the old
lines around it), or within three lines of one at module level, or inside `lines` when the entry gives them.
Per advisory and rule: the vulnerable side is **detected** (TP) when a rule reports near the fix, else missed
(FN); the fixed side is a **false alarm** (FP) when a rule still reports near the fix, else clean (TN). A guard
added at the top of a function therefore ties the sink below it to the fix: a rule that cannot see the guard
scores TP and FP. Per CWE, any of the category's rules counts. An advisory with a file that could not be fetched
or parsed has no outcome and is listed as not linted. Detection, false-alarm rate and J are computed over
in-scope advisories.

**The ratchet.** `advisories/baseline.json` records every outcome (`<GHSA>#<rule>`) and the scope each advisory
had when it was recorded (`scopes`). The nightly
`bench replay` workflow (and a manual run) fails when an outcome got worse (TP to FN, TN to FP) or the
baseline is out of date, and uploads `report.md` and `report.json` as the `bench-replay` artifact. A side that
could not be fetched this run keeps its recorded value and is listed, so a flaky download is never a
regression and never erases a result.

An advisory that was not linted can hide a regression, so `--check` also fails on what the run could not tell,
and `--update` refuses to record it without `--allow-regressions`:

- **any file that does not parse.** The parser and its config are this repository's, so a parse error is ours,
  and one parser change can take the outcome of every advisory away at once;
- **more than two advisories with a file that could not be fetched.** One or two are a flaky download and keep
  their recorded outcomes; more is an outage, and the run linted too little to say anything;
- **an advisory that could not be fetched and has no recorded outcome** for a side: nothing has vouched for it.

The run prints how many downloads failed, and the report lists every such case under "What this run could not
tell". One missing or unparsed file leaves its whole advisory without an outcome, on both sides and for every
rule, because "near the fix" needs both versions of every file.

Editing the manifest is the other way to lose a result without any outcome getting worse, so `--update` refuses
these too without `--allow-regressions`, and `--check` fails on them:

- **a recorded outcome that the manifest no longer produces**: the advisory was dropped (or moved to
  `excluded`), or its `rules` were narrowed away from the rule. Dropping a TP or a TN ends a protection; dropping
  an FN or an FP lifts the rates. Only an outcome that was never linted (both sides empty) may go freely;
- **a scope changed to `out`**, which takes the case out of the rates whatever its outcome. That holds from `in`
  and also when the baseline has outcomes for the advisory but no recorded scope, so deleting a `scopes` entry
  (or the whole map) is not a way around it;
- **`options` that were dropped or changed** after their outcome was linted. A dropped one is a removed outcome. A
  changed one is not compared with the recorded outcome, which was about other options (key order in an object is
  not a change, array order is).

A configured outcome is ratcheted like any other (TP to FN and TN to FP fail, its id ending in ` (configured)`), and
for an advisory that could not be fetched it is kept only when it was recorded under the same options.

Moving a case from `out` to `in` only makes the baseline out of date, and so does a baseline that lacks the scope
of any advisory. The report lists every removed outcome, scope change and option change.

When `--update` runs while a download or two failed, the carried-over outcomes are written and the recorded
`summary` is computed from what was written, not from the run that linted less.

The replay is not part of `bun run bench --check`: it needs the network and third-party hosts, and a pull request check must not fail because a repository moved. So a rule change that
loses a replayed advisory surfaces in the next nightly run rather than on the PR; run `bun run bench:replay`
locally when changing a rule's sink or source model.

**Limits.** Scope tags and the `excluded` list are judgments, recorded in the manifest for review. "Near the
fix" is a heuristic: in a file wrapped in one large function (a UMD wrapper) it widens to the whole wrapper, and
a report on another sink in the changed function that is still unsafe after the fix is charged as a false alarm
although it may be right.

## Precision run

The corpus and the replay are built around security flaws: the corpus pairs each vulnerable case with a safe twin,
and the replay lints each advisory before and after its fix. Real projects are mostly safe code. The precision run
lints open-source projects with **every** plugin's `recommended` preset and records what each rule reports there, so
its false alarms can be counted.

```sh
bun run build
bun run bench:precision               # fetch, lint in a container, write out/precision/report.md and report.json
bun run bench:precision rule react/no-prop-drilling [--all]   # the fast check of one or a few rules, without Docker
bun run bench:precision --check       # what the workflow runs: exit 1 on a regression or a stale record
bun run bench:precision --update      # rewrite precision/baseline.json and precision/findings.json
bun run bench:precision fetch         # only fetch the pinned projects into out/precision-cache/
bun run bench:precision sample        # findings of each rule that still need a verdict
bun run bench:precision sample --rule contracts/no-error-stringify --limit 5 [--context 20] [--json]
```

Docker must be running, except for `rule`, `fetch` and `sample`. After a change to a rule in `recommended`, run
`bun run bench:precision --update` and commit both files, or `--check` fails on the stale record. The same goes
for a commit moved in the manifest: until then `sample` refuses the project, because recorded lines are of the old commit.

The `bench precision` workflow runs `--check` nightly and on pull requests that touch rule code, the shared utils, a
preset, the bench's code, the record or `bun.lock` (a new parser or ESLint can change findings too). On a pull request it
passes the folder with `findings.json` and `triage.json` of the branch it merges into as `--base <folder>`. The run's
summary page then opens with what came and went since, per rule and by verdict, and lists every verdict that was removed or
changed, because that moves the precision too.

**The order for a rule**: write it, try it with the fast check, judge or have judged what it reports, then decide on the
preset. A rule under the floor (see Precision below) does not belong in `recommended`, and `--check` fails while one is there.
A rule already in `recommended` that reports more is recorded before its new findings are judged, because `sample` reads the
record: read them in the fast check, run `--update`, judge, and run `--update` again for the new precision. The first one
refuses more than five new findings; pass `--allow-regressions` once you have read them, and say so in the pull request.

**The fast check** (`rule <plugin>/<rule>[,...]`) lints with the named rules only, in a preset or not, from the built
`dist/`. It reads the same files with the same parser and the same keys as the full run, and prints per rule which findings
stayed, went quiet or are new, by verdict, and the precision.

- By default it lints only the files where the record or a verdict names a finding of the rule: seconds, but a new
  finding in another file does not show. A rule neither says anything about is linted on every file.
- `--all` lints every file, about a minute, with up to four processes. Do this before you trust a result.
- `--options '[{"maxForwarded":5}]'` passes options, for one rule at a time: the JSON array that follows the severity in a config.
- It compares with the committed record. A rule the record does not hold is compared with its judged findings, without
  those in a file that `paths` or `exclude` in the manifest leave out by now: such a verdict can stay in `triage.json`.
- It writes no record. All it found is in `out/precision/rule.json`, and after `--all` without options
  `sample --rule` takes what is still to be judged from there, for a rule that is in no preset yet.
- It exits 1 when a rule threw, a file does not parse that the record does not list as such at this commit, a file with a
  finding it compares with is not among the project's files, `--all` finds fewer files in a project than the record counts
  at this commit, no file was linted at all, or a project could not be fetched. So after you exclude a file, run
  `--update --allow-regressions` before you check again, and name the exclusion in the pull request: fewer files at the
  same commit, and any true finding in the file, count as regressions. It never exits 1 for what a rule reports. Files
  that do not parse are not in the number it says it linted.

**The projects** (`precision/manifest.json`) are pinned by commit: `repo`, `commit`, `license`, `ecosystems`, the
`paths` to lint, optionally `exclude`, and a `note`. No code is stored here. A licence must be on the allowlist in
`src/precision/manifest.ts`, which is OSI approved ones only. Linted are JavaScript and TypeScript files under
`paths`, except declarations, minified and generated files, anything in `node_modules`, `dist`, `build`, `vendor` or
`generated`, files over 1 MB and links; of two names that macOS or Windows keeps as one file, the first is linted on every
host. The report counts what was skipped, per reason.

**What is not measured.** Rules outside `recommended`, and the plugins whose `recommended` preset turns nothing on
(architecture, dates and monorepo). Flow is not TypeScript, so a JavaScript file with Flow annotations often does not
parse; it is listed, and its lines are not counted. Dependencies are not installed, and a helper outside a project's
`paths` is not there, so a rule that looks one up sees it as missing.

**Safety.** The archive of a commit is streamed from `codeload.github.com` with the replay's rules (no redirect, a
timeout, up to three tries), capped at 200 MB packed and 1 GB unpacked. A small reader (`src/tar.ts`) unpacks it
without the system `tar`: it writes only regular files that were asked for, never a link, refuses an archive with an
absolute or climbing name, and refuses one whose header does not name the pinned commit. Files are stored as
`<path>.fetched` under `out/precision-cache/<owner>__<name>/<sha>/`, and the list of them in `<sha>.json` beside that
folder. The lint step runs in the replay's container (no network, read-only mounts, no capabilities, 2 GB); there the
files get their real names back in an in-memory folder, one project at a time, because some rules read a helper or a
`package.json` beside the linted file. ESLint reads the code as text, with its inline config ignored. Nothing fetched is
installed, imported or run.

The fast check lints on your machine, without that container. It parses the same text with the same rules, and no rule
imports or runs a file of the linted project; some read a `package.json` or a helper beside the linted file. It unpacks the
projects it needs into a new folder in the system's temporary folder, outside the repository, with their `.ts`, `.js` and
`package.json` files only, and removes that folder at the end, also when it is stopped (when everything runs in one process,
as with a few files, Ctrl-C or a `kill` waits for the linting). What you give up is the second wall: a file made to exploit
the parser, or a rule that read or wrote where it should not, would act with your rights and your network. The projects are
well known and pinned by commit, and that is the reason to accept it. So it is a tool for your own rules on these projects:
do not add a project you do not trust and check it this way, and check someone else's rule only after reading its code.
The record is always written by the container.

**Findings** are identified by a hash of the project, the rule, the path, the trimmed text of the reported line, the
column within it, and which of the file's equal lines it is and of how many. All of it is read from the file and none
from what else the rule reports, so a verdict stays on its own line when the rule stops reporting an equal one. It
survives code moving down a file. It ends when the line changes, or when the file gains or loses an equal line.
`precision/findings.json` lists every finding as `<key>: <path>:<line>`, without source text: a rule change shows in
review as the places it starts and stops reporting. `precision/baseline.json` holds the counts per project and per rule:
findings, findings per 1,000 lines (all code, and production code only), crashes and verdicts. A path is production
code unless it looks like a test, a story, a script or a tool's configuration (`pathClass` in `src/precision/files.ts`).

**Verdicts** go to `precision/triage.json`. Each is one of:

| Verdict | Meaning |
| --- | --- |
| `true` | the defect the rule's docs describe is present on that line |
| `false-alarm` | it is not, including every limit the docs admit to |
| `debatable` | the pattern is there, but whether it matters depends on the project's own policy, or the judges disagreed |

Agents judge, from the code around the finding and the rule's docs page, not from the rule's source; no person reviews
the verdicts. Two judge each finding without seeing each other's answer, and a third may settle a disagreement, which
otherwise stays debatable. `judged` stores every answer, so the agreement can be stated, and an entry whose `verdict`
is not what its answers add up to is refused:

```json
{
  "key": "0123456789abcdef",
  "project": "owner/repo",
  "commit": "<the 40-character commit it was judged at>",
  "rule": "contracts/no-error-stringify",
  "path": "src/server.ts",
  "line": 12,
  "verdict": "false-alarm",
  "reason": "One sentence on what the code does.",
  "reviewer": "agent",
  "judged": ["false-alarm", "false-alarm"]
}
```

`sample` picks what is judged, so nobody chooses: a rule with up to 30 findings in full, otherwise at most 30 and at
most five per project, production code first, in the order of the key hashes. So a rule with more than 30 findings that
sit in few projects gets fewer than 30: one project's habits should not decide for the rule.

**Precision** is true findings over true findings and false alarms, with the debatable ones beside it, and only means
something next to the number decided. A rule is under the floor when it is below 80% with at
least 10 decided, or, with fewer, below 80% with at least three false alarms.

**It flatters the projects a rule was tuned on.** When 23 rules were changed while reading their findings on 21 of these
projects, their precision there went from 40% (215 of 536 decided findings) to 72% (215 of 299). On eight projects
nobody had read while changing the rules it went from 40% (154 of 381) to 44% (147 of 335). Those eight are in the
manifest now, so they are not unseen any more. Before you say that a larger change made the rules more precise, lint a few
projects that are not in the manifest, have a sample of what is reported judged the same way, and give that number.

The site's [Benchmark](https://noctcore.github.io/eslint-plugins/bench/) page shows all of it under "False alarms on
real projects", built from `precision/baseline.json` and `precision/triage.json` (`site/scripts/bench.ts`): every rule's
counts and precision, who judged and how often two agreed, and the projects. Fewer than 10 decided findings is marked
as thin there.

**The ratchet.** `--check` fails, and `--update` refuses without `--allow-regressions`, on:

- a rule that throws (it goes quiet for that file, the other rules carry on, and the crash is reported by name);
- a file that stopped parsing;
- a finding judged `true` that is gone, or one judged `false-alarm` that a rule in the record reports again;
- a rule that gains more than five findings nobody has judged, on code it read before;
- a rule in a `recommended` preset that is under the floor, whether or not anything changed;
- a rule that joins a `recommended` preset with findings before ten of them are judged, or its whole sample when that is
  smaller;
- a project that is no longer in the manifest, or lints fewer files at the same commit;
- a verdict whose project, rule or path is not that of its finding, or whose line is not, at the commit it was judged at;
- a project that was fetched but has no lint result;
- more than one project that could not be fetched, or one with no recorded values to keep. A single failed project
  keeps its recorded values and is listed.

A verdict whose key no reported finding has is listed, in the output and in the report, and counts for nothing. That is
where a false alarm ends up once its rule is fixed, so it does not fail, but a mistyped key ends up there too.

Any other difference makes the record out of date, which fails `--check` too. Time per rule is in the report and never
compared: it depends on the machine.

## Comparison with other tools

A nightly run puts our security rules next to the community `eslint-plugin-security`, Semgrep and CodeQL on the same
cases, and lists the cases they answer differently. It is a signal, never a gate, and no side is the truth: a
disagreement is something to look at, and may end as a corpus case, a rule issue, or a wrong label.

```sh
bun run build
bun run bench:compare                        # ours, community and semgrep: write out/compare/report.md and report.json
bun run bench:compare --tools ours,codeql    # CodeQL only when named: a 136 MB download, 6 GB of memory, an x64 container
bun run bench:compare fetch                  # one step, as the jobs of the workflow run them
bun run bench:compare scan|report [--tools ...]
```

Docker must be running. The `bench compare` workflow runs all four tools and uploads both reports as the
`bench-compare` artifact. It fails when a tool did not run or an input set is empty, never because of a score.

**The tools.** Ours run twice: the `recommended` preset, and every rule. The rules for the compared flaws are all opt-in,
so the preset's column shows `-`. Each tool runs with its defaults, so the numbers
of our corpus differ from the Benchmark page, where a category can set options. All ignore suppression comments in the
code. Semgrep's current rules are licensed for internal business use only, so its engine runs with `opengrep/opengrep-rules`, an
archived copy of an earlier public set; it is **not shown at its best**, and the report says so. CodeQL runs its
`security-extended` suite. Versions, commits and hashes are pinned in `compare/inputs.json` and `src/compare/tools.ts`.

**The inputs**, each with its own tables:

| Input | What counts |
| --- | --- |
| our corpus | each vulnerable file is a flaw, each safe twin a safe case. We wrote it, so it favours us |
| the replayed advisories | the side before the fix is a flaw, the side after it a safe case; for every tool only a finding near the fix counts |
| [BenchProctor](https://github.com/TheAuditorTool/BenchProctor) (Apache-2.0) | one file per case, for the six classes our rules cover |
| [CodeQL's query tests](https://github.com/github/codeql/tree/main/javascript/ql/test/query-tests/Security) (MIT) | the lines marked `$ Alert`. No safe twins, so only what each tool finds is counted, without J |

CodeQL's terms allow it on code under an OSI-approved licence only, so advisories of repositories where GitHub reports
none (`advisoryLicenses`) are laid out apart, never mounted for CodeQL, and shown in a table of their own. After adding an advisory of a
new repository, add its licence there; a test fails until it is.

**Matching.** A finding belongs to a class by the CWE its rule declares, and members of one CWE family count as one class
(`src/compare/classes.ts`, with a short table for rules that declare none or another). A class a tool has no rule for
shows `-`, not a zero. Where a finding must start is the same for every tool, and the report says it for each input:

- Our corpus: anywhere in the file, vulnerable or safe, and each file is one case. Our labels sit where our rules anchor, so
  asking about the labelled line would count other tools' reports of the same flaw as misses.
- CodeQL's tests: it answers the nearest mark, if that is within two lines, because tools anchor one flaw on different
  nodes. Those files hold unmarked flaws too, so a finding further away is counted as "other".
- BenchProctor: anywhere in the file, as in its own scorer. The advisories: near the fix.

**The same code for every tool.** Each result carries a hash of the files the tool was given, and `report` does not
score one whose files differ from its own: a file a tool never saw would read as its silence. A pinned file that could
not be fetched, helper files included, is listed under "Not compared". So is a file that a tool was given but, by its
own account, did not read: the cases in it are not scored for that tool. A file that a tool could not parse, or not
wholly, is listed there too, but its cases are still scored, so a silence there may come from the parse error. A tool
that names no file as read counts as not run. The workflow fetches in one job and hands the files on through the cache,
stored under a hash of the files themselves: a later run fetches what a stored set lacks and stores the fuller one.
Downloads are stored under their commit.

**Semgrep's numbers can move a little on a slow machine.** It gives each rule 30 seconds per file, and on a loaded one a
few findings went missing. The report lists the files where a rule was cut short, but some went missing without any error, so
compare Semgrep's numbers between runs on GitHub, not with a local one.

**Isolation.** The runner only downloads, by the replay's rules; CodeQL's bundle must match its pinned SHA-256. Each tool,
and the step that scores, runs in a container without network, with read-only sources and one writable folder. Raw tool
output stays in `out/compare/raw/`: it quotes other people's rule texts. Only rule ids and places leave it
(`out/compare/tools/`), and nothing is sent to code scanning.

**Disagreements** are listed by kind: `missed-by-us`, `false-alarm-by-us`, `only-we-catch`, `only-we-are-silent`, and
`label-doubt` when every tool contradicts the label. One that was looked at goes to `compare/triage.json`, and later runs
leave it out:

```json
{ "id": "benchproctor/javascript/express/BenchmarkTest00002#false-alarm-by-us", "decision": "rule-issue", "link": "https://..." }
```

`id` is the case as listed, `#`, and the kind; `decision` is `rule-issue`, `corpus-case`, `out-of-scope` or `label-error`;
`link` may be null.

## Adding another plugin

The scorer is not security-specific. A plugin joins the corpus by having a folder and a dependency (the precision
run takes every plugin in `packages/` and needs only the dependency):

1. Check that `"@noctcore/eslint-plugin-<short>": "workspace:*"` is in this package's `devDependencies`; add it for a
   new plugin and run `bun install`.
2. Create `corpus/<short>/<category>/category.json` and the cases. Labels name rules as
   `<short>/<rule>`.
3. Run `bun run bench --update` and commit the corpus and `baseline.json`.

What the first categories would look like:

- **electron**: `corpus/electron/` with categories such as `web-preferences` (`nodeIntegration: true`,
  `contextIsolation: false`, `sandbox: false` against the hardened twin), `ipc-sender` (a handler that
  trusts any sender against one that checks `event.senderFrame`) and `open-external` (`shell.openExternal`
  with a renderer URL against a scheme allowlist). `framework` would name the process: `main`,
  `preload`, `renderer`.
- **llm**: one category per defect the rule targets, for example a model id passed from a request
  against one picked from a registry; `framework` names the SDK (`openai`, `anthropic`, `ai-sdk`). The
  rule needs options to know the registry, so its `category.json` records them in `overrides`.
- **prisma**: categories such as `tenant-scope` (a `findMany` with no tenant filter against the scoped
  twin) and `raw-sql` (`$queryRawUnsafe` with interpolation against `$queryRaw` with a tagged template).
  Rules that read the Prisma schema need a fixture schema next to the cases; point the rule's options
  at it from `overrides`.

Style and convention plugins (architecture, code-quality) gain less from a paired corpus: their
question is precision on real code, which the precision run measures.

## Rules

- Write the cases yourself. Do not copy files from other benchmarks; reading them for shapes is fine.
- No real secrets, hosts or project names in the corpus: `example.com`, invented service names.
- The corpus is sample code and is never run or installed.
