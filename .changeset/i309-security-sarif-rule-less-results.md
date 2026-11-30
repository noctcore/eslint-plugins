---
'@noctcore/eslint-plugin-security': patch
---

SARIF formatter fixes:

- Every result now names a rule. A problem ESLint reports with no rule id used to be written without `ruleId` and `ruleIndex`, which SARIF 2.1.0 does not allow a tool to do and code scanning cannot file. An unused `eslint-disable` or `eslint-enable` comment is now filed under `eslint/unused-disable-directive`, any other rule-less problem under `eslint/core`, and both are described in `tool.driver.rules`.
- A folder named like a drive letter (`/repo/c:/x.js`) is written as `c%3A/x.js`. It used to be written as `c:/x.js`, which a URI parser reads as scheme `c`. Only the drive letter that starts an absolute Windows path keeps its colon.
- Windows paths are compared with the working directory one segment at a time, without case. The old comparison lower-cased both paths and cut the file path at a length taken from the other string, so a name whose lower case has a different length (`İ`) could lose or gain a character in the URI. Two folders whose names only lower-case to the same text are no longer treated as one.
- The README workflow uses `github/codeql-action/upload-sarif@v4`.
