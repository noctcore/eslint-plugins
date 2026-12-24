---
'@noctcore/eslint-plugin-code-quality': patch
---

`no-historical-comments` stays quiet when "no longer" or "used to be" describes the running program.

"No longer applies" and similar verbs are reported only beside a code change such as a refactor. "We no longer" and "no longer needed" are quiet after a condition such as "if the input changed", and "where it used to be" is read as a position. A comment about an old value the code still handles is still reported.

Behaviour change: a history note written in one of these shapes is no longer reported, and no option brings it back.
