import { ruleTester } from '@noctcore/eslint-test-utils';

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
    { code: '// todo later', errors: [{ messageId: 'banned', data: { marker: 'TODO' } }] },
    { code: '// FIXME later', errors: [{ messageId: 'banned', data: { marker: 'FIXME' } }] },
    { code: '// fixme: later', errors: [{ messageId: 'banned', data: { marker: 'FIXME' } }] },
    { code: '// HACK around the parser', errors: [{ messageId: 'banned', data: { marker: 'HACK' } }] },
    { code: '// XXX revisit', errors: [{ messageId: 'banned', data: { marker: 'XXX' } }] },
    { code: 'const a = 1; // TODO(@alice): tidy', errors: [{ messageId: 'banned' }] },
    { code: '/**\n * Parse it.\n * @todo handle empty\n */\nfunction f() {}', errors: [{ messageId: 'banned', line: 3, column: 5 }] },
    { code: '/*\n TODO one\n FIXME two\n*/', errors: [{ messageId: 'banned', line: 2 }, { messageId: 'banned', line: 3 }] },
    // Explicit ban mode, and the default clock is not needed.
    { code: '// TODO(@alice, 2099-01-01)', options: [{ mode: 'ban' }], errors: [{ messageId: 'banned' }] },
    // owner-and-expiry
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
