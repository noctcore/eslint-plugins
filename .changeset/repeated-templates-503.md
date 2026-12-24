---
'@noctcore/eslint-plugin-security': patch
---

Templates that repeat each other many times no longer crash or stall the URL, shell and HTML rules.

A template that reads another one many times, which itself reads a third one many times, stands for a huge amount of text in a short file. `no-user-controlled-fetch-url` and `no-user-controlled-redirect` stopped the whole lint run with `Maximum call stack size exceeded`, `no-shell-interpolation` ran for minutes and `no-unescaped-html-response` took seconds. Each now reads a fixed number of pieces of one value and treats the rest as unknown, so a value that is only partly read is still reported unless something else proves it, such as a URL whose text before that point already fixes the origin (`https://api.example.com/`).

`no-shell-interpolation` also no longer crashes on a command that holds a string literal of several hundred thousand characters, or stalls on a `find` or package runner argument made of many values next to each other.

Behaviour change: a value built from more than 5,000 pieces, or a command that reads more than about 32,000 characters from several constants, can be reported even when all of it is fixed text. A piece is a value or a constant, counted each time it is read; the text around it does not count, and a command counts only its runtime values. Ordinary code stays far below that: the largest value in 21 open source projects has 22 pieces.

Docs: /rules/security/no-user-controlled-fetch-url/
