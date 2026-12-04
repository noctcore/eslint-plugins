import { ruleTester } from '@noctcore/eslint-test-utils';

import { emptyStateRequiresErrorGateRule } from '../../src/rules/empty-state-requires-error-gate';

const FILE = 'src/list.hooks.ts';

ruleTester.run('empty-state-requires-error-gate', emptyStateRequiresErrorGateRule, {
  valid: [
    // Gated on the error flag.
    {
      code: 'const isEmpty = !isLoading && !isError && notifications.length === 0;',
      filename: FILE,
    },
    // Gated on a load-error flag.
    {
      code: 'const isEmpty = !isLoading && !hasLoadError && notifications.length === 0;',
      filename: FILE,
    },
    // Gated on the data being defined.
    {
      code: 'const isEmpty = !isPending && data !== undefined && data.length === 0;',
      filename: FILE,
    },
    {
      code: 'const query = useQuery(); const isEmpty = !isLoading && query.data != null && query.data.length === 0;',
      filename: FILE,
    },
    // Not a query: no loading flag at all.
    { code: 'const isEmpty = value.length === 0;', filename: FILE },
    { code: 'const isEmpty = !value || value.trim() === "";', filename: FILE },
    // A property whose value is gated.
    {
      code: 'const state = { isEmpty: !query.isPending && !query.isError && rows.length === 0 };',
      filename: FILE,
    },
    // A status ternary that handles error before empty.
    {
      code: "const status = isLoading ? 'loading' : isError ? 'error' : rows.length === 0 ? 'empty' : 'ready';",
      filename: FILE,
    },
    // A status string compared against 'error'.
    {
      code: "const status = isLoading ? 'loading' : status === 'error' ? 'error' : 'empty';",
      filename: FILE,
    },
    // 'empty' with no loading flag.
    { code: "const label = rows.length === 0 ? 'empty' : 'full';", filename: FILE },
    // Not named isEmpty.
    { code: 'const nothingToShow = !isLoading && rows.length === 0;', filename: FILE },
    // A destructured isEmpty is a value some other hook computed.
    { code: 'const { isEmpty } = useNotifications();', filename: FILE },
    // Negated group that holds the error flag.
    { code: 'const isEmpty = !(isLoading || isError) && rows.length === 0;', filename: FILE },
    // Bare data as a conjunct, and a status check.
    { code: 'const isEmpty = !isLoading && data && data.length === 0;', filename: FILE },
    { code: "const isEmpty = !isLoading && status !== 'error' && rows.length === 0;", filename: FILE },
    // Error tested first in the chain, and the data-missing test first.
    {
      code: "const s = isLoading ? 'loading' : isError ? 'error' : rows.length === 0 ? 'empty' : 'ready';",
      filename: FILE,
    },
    {
      code: "const s = isLoading ? 'loading' : data === undefined ? 'error' : data.length === 0 ? 'empty' : 'ready';",
      filename: FILE,
    },
    // A negated error flag in the test of the empty branch.
    {
      code: "const s = isLoading ? 'loading' : !isError && rows.length === 0 ? 'empty' : 'ready';",
      filename: FILE,
    },
    // 'empty' as const, gated.
    {
      code: "const s = isLoading ? 'loading' : isError ? 'error' : rows.length === 0 ? ('empty' as const) : 'ready';",
      filename: FILE,
    },
    // A renamed destructured error flag.
    {
      code: 'const { isError: failed } = useQuery(); const isEmpty = !isLoading && !failed && rows.length === 0;',
      filename: FILE,
    },
    // A renamed destructured data.
    {
      code: 'const { data: items } = useQuery(); const isEmpty = !isLoading && items !== undefined && items.length === 0;',
      filename: FILE,
    },
    // Class fields and plain assignments are not checked.
    { code: 'class A { isEmpty = !isLoading && rows.length === 0; }', filename: FILE },
    { code: 'let isEmpty; isEmpty = !isLoading && rows.length === 0;', filename: FILE },
    // Wrappers around a gated expression.
    {
      code: 'const isEmpty = useMemo(() => !isLoading && !isError && rows.length === 0, [isLoading, isError, rows]);',
      filename: FILE,
    },
    {
      code: 'const isEmpty = useMemo(() => { return !isLoading && !isError && rows.length === 0; }, [rows]);',
      filename: FILE,
    },
    { code: 'const isEmpty = !!(!isLoading && !isError && rows.length === 0);', filename: FILE },
    { code: 'const isEmpty = Boolean(!isLoading && !isError && rows.length === 0);', filename: FILE },
    // Success gates.
    { code: 'const isEmpty = !isLoading && isSuccess && data.length === 0;', filename: FILE },
    { code: "const isEmpty = !isPending && status === 'success' && !items.length;", filename: FILE },
    { code: "const isEmpty = !isPending && query.status === 'success' && !items.length;", filename: FILE },
    // An error value compared with nothing, an explicit false.
    { code: 'const isEmpty = !isLoading && error == null && rows.length === 0;', filename: FILE },
    { code: 'const isEmpty = !isLoading && error === null && rows.length === 0;', filename: FILE },
    { code: 'const isEmpty = !isLoading && error === undefined && rows.length === 0;', filename: FILE },
    { code: 'const isEmpty = !isLoading && isError === false && rows.length === 0;', filename: FILE },
    // Optional chain on data compared with a literal: undefined === 0 is false.
    { code: 'const isEmpty = !isLoading && data?.length === 0;', filename: FILE },
    { code: 'const query = useQuery(); const isEmpty = !isLoading && query.data?.items.length === 0;', filename: FILE },
    // Data presence checks.
    { code: "const isEmpty = !isLoading && typeof data !== 'undefined' && data.length === 0;", filename: FILE },
    { code: 'const isEmpty = !isLoading && Boolean(data) && data.length === 0;', filename: FILE },
    { code: 'const isEmpty = !isLoading && Array.isArray(data) && data.length === 0;', filename: FILE },
    // An early return on the error flag in the same function.
    {
      code: `function useList() {
  if (isError) return { status: 'error' };
  const isEmpty = !isLoading && rows.length === 0;
  return { isEmpty };
}`,
      filename: FILE,
    },
    {
      code: `function useList() {
  if (isLoading || isError) { return null; }
  const view = { isEmpty: !isPending && rows.length === 0 };
  return view;
}`,
      filename: FILE,
    },
    // A ternary initializer where the branch that can be true is gated.
    { code: 'const isEmpty = isError ? false : !isLoading && rows.length === 0;', filename: FILE },
    {
      code: 'const isEmpty = isLoading ? false : isError ? false : rows.length === 0;',
      filename: FILE,
    },
    { code: 'const isEmpty = !isError ? !isLoading && rows.length === 0 : false;', filename: FILE },
    // A guard on a hook result's own error member.
    {
      code: `function useList() {
  const query = useQuery();
  if (query.error) return null;
  const isEmpty = !isLoading && rows.length === 0;
  return { isEmpty };
}`,
      filename: FILE,
    },
    // A query result received as a prop, a parameter, or from useQueries.
    {
      code: 'function View({ query }) { const isEmpty = !query.isLoading && query.data !== undefined && query.data.length === 0; return isEmpty; }',
      filename: FILE,
    },
    {
      code: 'function useView(query) { if (query.isError) return null; const isEmpty = !query.isLoading && !query.data?.length; return isEmpty; }',
      filename: FILE,
    },
    {
      code: 'const [a, b] = useQueries({ queries }); const isEmpty = !a.isLoading && a.data !== undefined && a.data.length === 0;',
      filename: FILE,
    },
    // The object whose loading flag the expression reads is a query result.
    {
      code: 'const isEmpty = !other.isPending && other.data !== undefined && other.data.length === 0;',
      filename: FILE,
    },
    // A branch that reads no loading flag and no data is not judged.
    {
      code: "const isEmpty = mode === 'search' ? term === '' : !isLoading && !isError && rows.length === 0;",
      filename: FILE,
    },
    // A custom error flag through the option.
    {
      code: 'const isEmpty = !isLoading && !fetchFailed && rows.length === 0;',
      filename: FILE,
      options: [{ errorFlags: ['fetchFailed'] }],
    },
  ],
  invalid: [
    // An outer test that reads a loading flag makes every branch under it relevant.
    {
      code: 'const isEmpty = isLoading ? false : hasFilter ? filtered.length === 0 : rows.length === 0;',
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate' }],
    },
    {
      code: 'const isEmpty = isLoading ? false : (search ? results.length === 0 : rows.length === 0);',
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate' }],
    },
    {
      code: 'const isEmpty = isLoading ? false : isError ? rows.length === 0 : false;',
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate' }],
    },
    {
      code: 'const isEmpty = !isLoading ? (hasFilter ? filtered.length === 0 : rows.length === 0) : false;',
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate' }],
    },
    // The other branch reads a loading flag and is not gated.
    {
      code: "const isEmpty = mode === 'search' ? term === '' : !isLoading && rows.length === 0;",
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate' }],
    },

    // A ternary initializer: the error test sits on the wrong branch.
    {
      code: 'const isEmpty = isError ? !isLoading && rows.length === 0 : false;',
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate' }],
    },
    {
      code: 'const isEmpty = isSuccess ? false : !isLoading && rows.length === 0;',
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate' }],
    },
    {
      code: 'const isEmpty = !isLoading ? rows.length === 0 : !isError;',
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate' }],
    },
    // .data of something that is not a query result.
    {
      code: 'const isEmpty = !isLoading && form.data !== undefined && rows.length === 0;',
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate' }],
    },
    {
      code: 'function onEvent(event) { const isEmpty = !isLoading && event.data != null && rows.length === 0; return isEmpty; }',
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate' }],
    },
    // A guard on the error member of something that is not a query result.
    {
      code: `function build(other) {
  if (other.error) return null;
  const isEmpty = !isLoading && rows.length === 0;
  return { isEmpty };
}`,
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate' }],
    },
    // 'error' compared against something that is not a status.
    {
      code: "const isEmpty = !isLoading && type !== 'error' && rows.length === 0;",
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate' }],
    },
    // data of an object the file builds is not the query's data.
    {
      code: 'const meta = { data: 1 };\nconst isEmpty = !isLoading && meta.data !== undefined && rows.length === 0;',
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate', line: 2 }],
    },
    // An early return that does not test failure.
    {
      code: `function useList() {
  if (isLoading) return null;
  const isEmpty = !isLoading && rows.length === 0;
  return { isEmpty };
}`,
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate' }],
    },
    // The same wrappers, ungated.
    {
      code: 'const isEmpty = useMemo(() => !isLoading && rows.length === 0, [rows]);',
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate' }],
    },
    { code: 'const isEmpty = Boolean(!isLoading && rows.length === 0);', filename: FILE, errors: [{ messageId: 'emptyWithoutErrorGate' }] },
    // Empty checked before error: the failed load still reads as empty.
    {
      code: "const s = isLoading ? 'loading' : rows.length === 0 ? 'empty' : isError ? 'error' : 'ready';",
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate' }],
    },
    // The error flag is a disjunct of the emptiness test.
    {
      code: 'const isEmpty = !isLoading && (rows.length === 0 || isError);',
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate' }],
    },
    // data === undefined makes it empty, not gated.
    {
      code: 'const isEmpty = !isLoading && (data === undefined || data.length === 0);',
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate' }],
    },
    // An 'error' literal that is not a status branch.
    {
      code: "const isEmpty = !isLoading && rows.filter((r) => r.level !== 'error').length === 0;",
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate' }],
    },
    // A .error member deep inside a callback.
    {
      code: 'const isEmpty = !isLoading && rows.every((r) => r.error) && rows.length === 0;',
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate' }],
    },
    // 'empty' as const, ungated.
    {
      code: "const s = isLoading ? 'loading' : rows.length === 0 ? ('empty' as const) : 'ready';",
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate' }],
    },
    // A renamed destructure that is not an error flag.
    {
      code: 'const { isFetching: failed } = useQuery(); const isEmpty = !isLoading && !failed && rows.length === 0;',
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate' }],
    },
    {
      code: 'const isEmpty = !isLoading && notifications.length === 0;',
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate', data: { name: 'isEmpty' }, line: 1, column: 7 }],
    },
    {
      code: 'const isEmpty = !isPending && rows.length === 0;',
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate' }],
    },
    // Read off a query result.
    {
      code: 'const isEmpty = !query.isLoading && query.data.length === 0;',
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate' }],
    },
    // A property in an object literal.
    {
      code: 'const view = { isEmpty: !isLoading && rows.length === 0 };',
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate' }],
    },
    // The 'empty' branch of a status ternary with no error branch.
    {
      code: "const status = isLoading ? 'loading' : rows.length === 0 ? 'empty' : 'ready';",
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate', data: { name: "'empty'" } }],
    },
    // A custom error name that is not configured does not count.
    {
      code: 'const isEmpty = !isLoading && !fetchFailed && rows.length === 0;',
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate' }],
    },
    // data compared to something else is not a gate.
    {
      code: 'const isEmpty = !isLoading && data === rows && rows.length === 0;',
      filename: FILE,
      errors: [{ messageId: 'emptyWithoutErrorGate' }],
    },
  ],
});
