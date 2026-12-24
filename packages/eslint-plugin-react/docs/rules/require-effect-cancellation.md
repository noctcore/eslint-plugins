# `noctcore-react/require-effect-cancellation`

> A `setState` after an `await`/`.then` inside an effect needs a cancellation guard.

<!-- begin generated rule header -->
✅ In `recommended` at `error` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

A state update that runs after an async step inside an effect, with nothing to cancel it, is the
classic "setState after unmount / stale response" bug. If the effect re-runs (its deps change) or
the component unmounts before the promise settles, the update lands on a dead effect — and a slow
response can overwrite a newer one. Guard it with an `AbortController`, a `cancelled`/`isMounted`
flag, or a cleanup `return`.

### Severity

Ships as `error` in the `recommended` preset. It is a heuristic and not autofixable, which is an
argument for making it precise rather than for making it advisory: a preset that ships `warn`
gives a consumer a severity they cannot act on, and a project that forbids `warn` outright
cannot use the preset at all. A state update after an await with nothing to cancel it is a real
bug, and any recognisable guard (an AbortController, a cancel flag, a cleanup) silences it.

## What it flags

An `await` (or a `.then(cb)`) inside a `useEffect` / `useLayoutEffect` callback, followed by a
call of a `useState` setter or a `useReducer` dispatch, when the effect has **no** recognisable
cancellation guard. The setter is resolved through scope analysis, so `setTimeout`, `setInterval`
and a setter from a context hook or a prop are not state updates here:

```tsx bad
// nothing cancels the update
const [data, setData] = useState(null);
useEffect(() => {
  async function load() {
    const data = await fetchThing(id);
    setData(data);
  }
  load();
}, [id]);
```

```tsx good
// guarded with a cancelled flag
const [data, setData] = useState(null);
useEffect(() => {
  let cancelled = false;
  fetchThing(id).then((data) => {
    if (!cancelled) setData(data);
  });
  return () => { cancelled = true; };
}, [id]);
```

### A cleanup that cancels something else

A cleanup that only clears a timer or removes a listener does nothing for the pending request, so
the effect is still checked.

```tsx bad
// the cleanup stops the poll, not the load
function Feed() {
  const [items, setItems] = useState([]);
  useEffect(() => {
    const id = setInterval(poll, 1000);
    load().then((next) => setItems(next));
    return () => clearInterval(id);
  }, []);
  return <List items={items} />;
}
```

```tsx good
// the same cleanup also stops the pending update
function Feed() {
  const [items, setItems] = useState([]);
  useEffect(() => {
    let cancelled = false;
    const id = setInterval(poll, 1000);
    load().then((next) => {
      if (!cancelled) setItems(next);
    });
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);
  return <List items={items} />;
}
```

### A token that drops a stale result

Two ways of ignoring an older reply count as a guard, without a cancel flag.

A counter: a `const` taken from a `useRef` ref the effect bumps, compared with the ref before the
update. A plain object or a `createRef()` can be a new one in each run, so it does not count, and
neither does a ref that arrives from a prop or a custom hook.
**Every run of the effect has to bump it**, so the bump comes before any early return: a run that
leaves first keeps the older reply current. It is read in the effect body, or in a function called on
the spot there (`(async () => { ... })()`, with or without a `.catch` behind it). A bump inside an `if`, a timer or a function that is
called by name does not count.

```tsx good
function Search({ query }) {
  const [rows, setRows] = useState([]);
  const latest = useRef(0);
  useEffect(() => {
    const ticket = ++latest.current;
    search(query).then((found) => {
      if (ticket !== latest.current) return;
      setRows(found);
    });
  }, [query]);
  return <List rows={rows} />;
}
```

A state updater that keeps the previous state unless a member of it still equals a `const` bound in
the effect before the async step.

```tsx good
function Loader({ request }) {
  const [state, setState] = useState({ request, done: false });
  useEffect(() => {
    const current = request;
    current.then(() => {
      setState((prev) => (prev.request === current ? { ...prev, done: true } : prev));
    });
  }, [request]);
  return <Status done={state.done} />;
}
```

```tsx bad
// an empty query returns before the bump, so the reply still in flight fills the list again
function Search({ query }) {
  const [rows, setRows] = useState([]);
  const latest = useRef(0);
  useEffect(() => {
    if (!query) {
      setRows([]);
      return;
    }
    const ticket = ++latest.current;
    search(query).then((found) => {
      if (ticket === latest.current) setRows(found);
    });
  }, [query]);
  return <List rows={rows} />;
}
```

An update runs late after an `await`, in a loop that awaits, or inside a function. The one
exception is an unnamed function called on the spot: what it does before the first `await` runs at
once. The same update in a function that is called by name (`const load = async () => { ... };
load()`) is still reported, so set such state in the effect body, above or below that function.

The check has to cover **every** update that runs late, and no `await` may run between the check and
the update. That rules out an `await` in the update's own arguments
(`setRows(await response.json())`), and a check outside a loop that awaits or is a `for await`. One
unguarded update, in a reject callback for example, or a setter passed on as a value
(`.catch(setError)`), keeps the report. Comparing the token with something in the reply is not a
check.

```tsx bad
// the failure path still overwrites a newer result
function Search({ query }) {
  const [rows, setRows] = useState([]);
  const latest = useRef(0);
  useEffect(() => {
    const ticket = ++latest.current;
    search(query).then(
      (found) => {
        if (ticket === latest.current) setRows(found);
      },
      () => setRows([]),
    );
  }, [query]);
  return <List rows={rows} />;
}
```

Only the updates written inside the effect are checked: one made by a function declared outside it
(`.catch(fail)`, where `fail` calls `setRows`) is not seen, so guard it yourself.

A token drops stale replies, not replies that arrive after an unmount. The rule also cannot tell
whether the member an updater compares identifies the request.

### Effects with `[]`

An effect with an empty dependency list is checked like any other, on purpose, and a token check
counts there too. It does not run again,
but its component can unmount before the promise settles, and a late reply can overwrite what an
event handler has set since. One file cannot show that a component stays mounted: in one that does,
disable the rule on that line.

## What it does not flag

The rule is intentionally conservative: any recognisable guard — an `AbortController`/`AbortSignal`,
a `cancelled`/`isMounted`-style boolean flag that is read, an `if` test on such a flag, or a cleanup
`return` that can stop the update — silences it, so a real finding is almost always genuine. A
returned cleanup counts when it sets something (`cancelled = true`, `live.current = false`) or calls
an abort or cancel method (`request.cancel()`), and when the rule cannot see into it
(`return unsubscribe`). It also leaves alone:

- a synchronous `setState` in an effect, with no async step;
- an `await` or `.then` with no state update after it.

## When not to use it

If your effects never touch component state after an async step, or you manage cancellation through a
pattern this rule cannot see, disable it.
