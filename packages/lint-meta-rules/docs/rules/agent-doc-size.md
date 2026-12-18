# `agent-doc-size`

> Agent docs stay under a line limit: procedure belongs in a linked page, not in the file every agent
> session loads.

<!-- begin generated rule header -->
Runs under `@noctcore/harness`, not ESLint · Factory `createAgentDocSizeRule` from `@noctcore/lint-meta-rules` · Category `config` · Fails CI by default: yes
<!-- end generated rule header -->

## Why

`AGENTS.md` and `CLAUDE.md` are loaded into every agent session, so their length is a token cost paid
on every run. The long procedure (the gate, the sandbox, how to run the end-to-end suite) fits better in
a page the contract links to. This stops that procedure from growing back into the file every session
pays for.

## What it flags

A configured agent doc with more lines than `maxLines`. Lines are counted as `wc -l` counts a file that
ends in a newline; a last line with no newline counts too.

## What it does not flag

- A doc at or under the limit.
- A doc that does not exist (`agents-doc-presence` owns that).
- Any file not named in `files`.

## Options

```ts
createAgentDocSizeRule(options?: AgentDocSizeOptions): IMetaRule
```

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `files` | `string[]` | `['AGENTS.md', 'CLAUDE.md']` | The agent docs the limit applies to. |
| `maxLines` | `number` | `200` | The most lines a doc may have. |
| `moveTo` | `string` | none | A page to name in the message as the home of procedure. |
| `ciCritical` | `boolean` | `true` | Whether a violation fails CI. |

## When not to use it

If your agent docs are meant to be long, or are not loaded into every session, skip it. It is a
separate rule on purpose: `file-size-ratchet` caps source files against a baseline of grandfathered
offenders, and presence and size fail for different reasons.
