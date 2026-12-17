---
'@noctcore/eslint-plugin-code-quality': patch
'@noctcore/eslint-plugin-async-safety': patch
'@noctcore/eslint-plugin-contracts': patch
'@noctcore/eslint-plugin-electron': patch
'@noctcore/eslint-plugin-llm': patch
'@noctcore/eslint-plugin-nestjs': patch
'@noctcore/eslint-plugin-prisma': patch
'@noctcore/eslint-plugin-query': patch
'@noctcore/eslint-plugin-react': patch
'@noctcore/eslint-plugin-rsc': patch
---

Resolve names through the indexed `findVariable` from `@noctcore/eslint-utils`, so files with many top-level declarations lint faster.

Every `ASTUtils.findVariable` call now uses the shared lookup, which returns the same variable for every input. No rule reports anything new or anything less.
