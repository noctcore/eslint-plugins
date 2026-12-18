# `claude-md-imports-agents-md`

> When CLAUDE.md and AGENTS.md both exist, CLAUDE.md must import AGENTS.md with an `@AGENTS.md` line.

<!-- begin generated rule header -->
Runs under `@noctcore/harness`, not ESLint · Factory `createClaudeMdImportsAgentsMdRule` from `@noctcore/lint-meta-rules` · Category `config` · Fails CI by default: yes
<!-- end generated rule header -->

## Why

Claude Code loads `CLAUDE.md` files only. With a `CLAUDE.md` present, an `AGENTS.md` reaches the
session through an `@AGENTS.md` import line and in no other way. A markdown link to it reads the same
to a human and loads nothing, so sessions run without the gate, the commit rules or whatever else the
contract holds, and nothing says so.

## What it flags

`CLAUDE.md` exists, `AGENTS.md` exists, and no line of `CLAUDE.md` is exactly `@AGENTS.md` (outside a
code fence, surrounding whitespace ignored).

## What it does not flag

- A repo with no `AGENTS.md`: there is nothing to import.
- A repo with no `CLAUDE.md`: the agents that use `AGENTS.md` read it directly.
- An import line inside a fenced block or an indented code block (an example is not an import) is not counted, and nor is
  `@AGENTS.md` written inside a sentence.

Only a whole-line `@AGENTS.md` counts. Claude Code also expands an `@path` written inside a sentence,
but this rule asks for the line form on purpose: it is the one form a reader and a grep cannot mistake for
prose, and an inline mention is often an example rather than an import.

## Options

```ts
createClaudeMdImportsAgentsMdRule(options?: ClaudeMdImportsAgentsMdOptions): IMetaRule
```

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `docFile` | `string` | `'AGENTS.md'` | The agent-contract file that must be imported. |
| `claudeFile` | `string` | `'CLAUDE.md'` | The Claude Code memory file that must carry the import. |
| `ciCritical` | `boolean` | `true` | Whether a violation fails CI. |

## When not to use it

If your repo never carries a `CLAUDE.md`, the rule has nothing to read.
