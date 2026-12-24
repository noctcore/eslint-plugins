---
'@noctcore/eslint-plugin-code-quality': minor
---

`no-narration-comments` moved from `recommended` to `strict`, and skips a step comment with a reason, a premise or a sentence carried on.

A first sentence with `because`, `since`, `to avoid` or `what makes` is not reported, nor is "let's imagine", "let's say", "let's assume", "let's suppose" or "let's pretend", nor a line comment that carries on a sentence from the line above.

Behaviour change: `recommended` no longer reports it. Spread `strict`, or set `'noctcore-code-quality/no-narration-comments': 'error'`, to keep it.

Where the rule is on, the comments above are no longer reported, and no option brings those reports back.
