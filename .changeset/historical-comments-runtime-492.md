---
'@noctcore/eslint-plugin-code-quality': patch
---

`no-historical-comments` stays quiet when a comment describes the running program or the status of something deprecated.

"No longer applies" and similar verbs are reported only beside a code change such as a refactor. "We no longer" and "no longer needed" are quiet after a condition such as "if the input changed", and "where it used to be" is read as a position. "Kept for backwards compatibility" is quiet in a sentence that says "deprecated". A comment about an old value the code still handles is still reported.

Behaviour change: a history note written in one of these shapes is no longer reported, and no option brings it back.
