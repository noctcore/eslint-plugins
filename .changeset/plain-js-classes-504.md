---
'@noctcore/eslint-plugin-security': patch
'@noctcore/eslint-plugin-nestjs': patch
'@noctcore/eslint-plugin-code-quality': patch
---

Rules no longer crash on classes in plain JavaScript files.

With ESLint's default parser, `security/no-unescaped-html-response` threw on any class method that returns a value, `security/no-user-controlled-redirect` on a class between two assignments of a redirect builder (`let builder = res.redirect()`), and `nestjs/worker-extends-job-host` on any class. That stopped the whole ESLint run. With a parser that sets `decorators` only where one is written, such as `@babel/eslint-parser`, `security/no-shell-interpolation` could throw as well. With Babel's TypeScript syntax, `code-quality/prefer-early-return` and `security/server-action-through-client` threw on an abstract method or an overload. Files that ESLint could lint before give the same reports.
