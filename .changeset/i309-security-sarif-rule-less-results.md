---
'@noctcore/eslint-plugin-security': patch
---

SARIF formatter fixes:

- Every result now names a rule. A problem ESLint reports with no rule id used to be written without `ruleId` and `ruleIndex`, which SARIF 2.1.0 does not allow a tool to do and code scanning cannot file. An unused `eslint-disable` or `eslint-enable` comment is now filed under `eslint/unused-disable-directive`, any other rule-less problem under `eslint/core`, and both are described in `tool.driver.rules`.
- A folder named like a drive letter (`/repo/c:/x.js`) is written as `c%3A/x.js`. It used to be written as `c:/x.js`, which a URI parser reads as scheme `c`. Only the drive letter that starts an absolute Windows path keeps its colon.
- Windows paths are compared with the working directory one segment at a time, without case for ASCII letters only. The old comparison lower-cased both paths and cut the file path at a length taken from the other string, so a name whose lower case has a different length (`İ`) could lose or gain a character in the URI. A folder name that differs from the working directory's by anything other than ASCII case (for example `ı` against `I`, which Windows keeps apart) is not treated as the same folder: the file gets an absolute URI, which still points at it.
- A Windows extended-length path (`\\?\C:\repo\a.js`, `\\?\UNC\server\share\a.js`) is read as the path it names. It used to be written as `file://%3F/C%3A/repo/a.js`.
- The README workflow uses `github/codeql-action/upload-sarif@v4`.
