---
'@noctcore/lint-meta-rules': minor
---

Six new opt-in rules: `docs-cited-paths-exist`, `claude-md-imports-agents-md`, `agent-doc-size`, `no-em-dash`, `translation-catalog-parity` and `comment-rule-id-exists`.

Behaviour change: none for a bare `createAllRules()`. Four rules are in the main entry but in `OPT_IN_RULE_IDS`, so it skips them (code that builds every rule from `RULE_FACTORIES` or `RULE_IDS` itself does build them now, and `no-em-dash` fires on all tracked text unless you exclude paths), and the other two are on the `/i18n` and `/resolved-config` entries, which are not in `createAllRules()` at all. A project that spreads the defaults sees no new violation.

`docs-cited-paths-exist` flags a backticked repo path in the configured docs that no longer exists. It starts from the `roots` you name, skips globs, fenced blocks, paths git ignores (build output) and lines carrying an inline history marker, and reports the line. `claude-md-imports-agents-md` flags a `CLAUDE.md` that has no `@AGENTS.md` import line outside a code fence when both files exist, since Claude Code loads `CLAUDE.md` files only. `agent-doc-size` flags an agent doc over a line limit (default 200, files configurable). `no-em-dash` flags an em dash (U+2014) or en dash (U+2013) in tracked text, except in a map of globs to reasons you configure; it only reports, because the harness has no fix mode.

`translation-catalog-parity` (`@noctcore/lint-meta-rules/i18n`) flags a language of a catalog set that lacks a key the reference language has or carries one it does not, with plural suffixes collapsed, and a plural base missing a form its language needs per `Intl.PluralRules`. `comment-rule-id-exists` (`@noctcore/lint-meta-rules/resolved-config`) flags a backticked `plugin/rule-name` in a source comment when `plugin` is a registered ESLint plugin that has no such rule.

Action needed: none to upgrade. To adopt a rule, create it with its options (`catalogs`, `configGlobs`, `docGlobs`, `exclusions` and so on) and add it to your registry; see each rule's page.

Docs: /rules/lint-meta-rules/no-em-dash/
