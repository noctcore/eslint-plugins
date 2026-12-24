---
'@noctcore/eslint-plugin-code-quality': patch
---

`no-narration-comments` stays quiet on a step comment that gives its reason, sets up a premise or ends a longer sentence.

A first sentence with `because`, `since`, `to avoid` or `what makes` is not reported, nor is "let's imagine", "let's say", "let's assume", "let's suppose" or "let's pretend", nor a line comment that carries on a sentence from the line above.

Behaviour change: these comments are no longer reported, and no option brings the reports back.
