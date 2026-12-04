import { ruleTester } from '@noctcore/eslint-test-utils';
import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

import { noTodoCommentRule } from '../../src/rules/no-todo-comment';

const NOW = '2026-12-04';
const expiry = { mode: 'owner-and-expiry', now: NOW } as const;

ruleTester.run('no-todo-comment', noTodoCommentRule, {
  valid: [
    // ban mode (default)
    { code: '// Does not retry; a failed send is reported to the caller.' },
    { code: 'const todoList = []; const fixme_value = 1; const XXXL = 2;' },
    { code: '// a hack-free path, see autodoc and todos_total' },
    { code: "const s = 'TODO: not a comment';" },
    { code: '// the word hack in prose is fine' },
    // Lowercase and capitalised prose is not a marker without ignoreCase.
    { code: '// Todo item renders in the list' },
    { code: '// todo-list app, a hack-free path' },
    { code: '// todo later' },
    { code: '// fixme: later' },
    { code: '// size XXXL and xxl' },
    { code: '// my_TODO_value' },
    // owner-and-expiry
    { code: '// TODO(@alice, 2027-01-01): replace the shim', options: [expiry] },
    { code: '// FIXME(@alice, 2026-12-04): today is still fine', options: [expiry] },
    { code: '// TODO(@alice,2027-01-01)', options: [expiry] },
    { code: '// TODO( @a.b-c , 2027-01-01 ) spaced', options: [expiry] },
    { code: '/* HACK(@alice, 2027-06-30) */', options: [expiry] },
    { code: '// no marker words here', options: [expiry] },
    // A full ISO timestamp is accepted as the clock.
    {
      code: '// TODO(@alice, 2026-12-04)',
      options: [{ mode: 'owner-and-expiry', now: '2026-12-04T23:59:59Z' }],
    },
  ],
  invalid: [
    {
      code: '// TODO: later',
      errors: [{ messageId: 'banned', data: { marker: 'TODO' } }],
    },
    { code: '// todo later', options: [{ ignoreCase: true }], errors: [{ messageId: 'banned', data: { marker: 'TODO' } }] },
    { code: '// Hack it, xxx', options: [{ ignoreCase: true }], errors: [{ messageId: 'banned', data: { marker: 'HACK' } }, { messageId: 'banned', data: { marker: 'XXX' } }] },
    { code: '// Todo item', options: [{ ignoreCase: true }], errors: [{ messageId: 'banned' }] },
    { code: '// FIXME later', errors: [{ messageId: 'banned', data: { marker: 'FIXME' } }] },
    { code: '// fixme: later', options: [{ ignoreCase: true }], errors: [{ messageId: 'banned', data: { marker: 'FIXME' } }] },
    { code: '// HACK around the parser', errors: [{ messageId: 'banned', data: { marker: 'HACK' } }] },
    { code: '// XXX revisit', errors: [{ messageId: 'banned', data: { marker: 'XXX' } }] },
    { code: 'const a = 1; // TODO(@alice): tidy', errors: [{ messageId: 'banned' }] },
    { code: '/**\n * Parse it.\n * @todo handle empty\n */\nfunction f() {}', errors: [{ messageId: 'banned', line: 3, column: 4 }] },
    { code: '/*\n TODO one\n FIXME two\n*/', errors: [{ messageId: 'banned', line: 2 }, { messageId: 'banned', line: 3 }] },
    // Explicit ban mode, with a usable now it does not read.
    { code: '// TODO later', options: [{ mode: 'ban', now: '2026-12-04' }], errors: [{ messageId: 'banned' }] },
    { code: '// @TODO later', errors: [{ messageId: 'banned', line: 1, column: 4 }] },
    { code: '// @TODO(@a, 2020-01-01)', options: [expiry], errors: [{ messageId: 'expired', column: 4 }] },
    { code: '// TODO(@alice, 2099-01-01)', options: [{ mode: 'ban' }], errors: [{ messageId: 'banned' }] },
    // owner-and-expiry
    // Every marker on a line is checked.
    { code: '// TODO(@a, 2027-01-01) FIXME later', options: [expiry], errors: [{ messageId: 'missingOwnerAndExpiry', data: { marker: 'FIXME' } }] },
    { code: '// TODO(@a, 2020-01-01) FIXME(@b, 2027-01-01)', options: [expiry], errors: [{ messageId: 'expired', data: { marker: 'TODO', owner: '@a', date: '2020-01-01' } }] },
    {
      code: '// TODO: later',
      options: [expiry],
      errors: [{ messageId: 'missingOwnerAndExpiry', data: { marker: 'TODO' } }],
    },
    { code: '// TODO(@alice): later', options: [expiry], errors: [{ messageId: 'missingOwnerAndExpiry' }] },
    { code: '// TODO(alice, 2027-01-01)', options: [expiry], errors: [{ messageId: 'missingOwnerAndExpiry' }] },
    { code: '// TODO(@alice, soon)', options: [expiry], errors: [{ messageId: 'missingOwnerAndExpiry' }] },
    { code: '// HACK(@alice)', options: [expiry], errors: [{ messageId: 'missingOwnerAndExpiry' }] },
    {
      code: '// TODO(@alice, 2026-12-03): overdue',
      options: [expiry],
      errors: [{ messageId: 'expired', data: { marker: 'TODO', date: '2026-12-03', owner: '@alice' } }],
    },
    { code: '// XXX(@bob, 2020-01-01)', options: [expiry], errors: [{ messageId: 'expired' }] },
    // An impossible calendar date is malformed, not a future date.
    { code: '// TODO(@alice, 2026-13-45)', options: [expiry], errors: [{ messageId: 'missingOwnerAndExpiry' }] },
    { code: '// TODO(@alice, 2026-02-30)', options: [expiry], errors: [{ messageId: 'missingOwnerAndExpiry' }] },
    // The clock is the option, never the real time.
    {
      code: '// TODO(@alice, 2027-01-01)',
      options: [{ mode: 'owner-and-expiry', now: '2027-01-02' }],
      errors: [{ messageId: 'expired' }],
    },
  ],
});

describe('no-todo-comment clock option', () => {
  const lint = (options: object): string[] => {
    const linter = new Linter({ configType: 'flat' });
    return linter
      .verify('// TODO(@a, 2026-12-04): live\n', [
        {
          plugins: { 'noctcore-code-quality': { rules: { 'no-todo-comment': noTodoCommentRule } } },
          rules: { 'noctcore-code-quality/no-todo-comment': ['error', options] },
        },
      ])
      .map((message) => message.messageId ?? message.message);
  };

  it('uses a valid now', () => {
    expect(lint({ mode: 'owner-and-expiry', now: '2026-12-04' })).toEqual([]);
    expect(lint({ mode: 'owner-and-expiry', now: '2026-12-05' })).toEqual(['expired']);
  });

  it('validates now in ban mode too', () => {
    expect(() => lint({ mode: 'ban', now: '2026-99-99' })).toThrow();
    expect(() => lint({ now: '2026-99-99' })).toThrow();
  });

  it.each(['2026-99-99', '2026-02-30', '2026-12-04junk', '2026-12-4'])(
    'refuses the unusable now %s instead of guessing a date',
    (now) => {
      expect(() => lint({ mode: 'owner-and-expiry', now })).toThrow();
    },
  );
});
