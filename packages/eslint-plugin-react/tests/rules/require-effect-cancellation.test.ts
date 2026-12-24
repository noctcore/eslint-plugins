import { ruleTester } from '@noctcore/eslint-test-utils';

import { requireEffectCancellationRule } from '../../src/rules/require-effect-cancellation';

const FILE = 'Widget.tsx';

const component = (effect: string): string => `function C({ query, request }) {
  const [rows, setRows] = useState([]);
  const latest = useRef(0);
  useEffect(() => { ${effect} }, [query]);
}`;

const TICKET = 'const ticket = ++latest.current;';

/** Every late update is dropped when a newer run of the effect has taken over. */
const TOKEN_GUARDED: readonly string[] = [
  `${TICKET} search(query).then((found) => { if (ticket === latest.current) setRows(found); });`,
  `${TICKET} search(query).then((found) => { if (latest.current !== ticket) return; setRows(found); }, () => { if (ticket !== latest.current) { return; } setRows([]); });`,
  `${TICKET} const timer = setTimeout(() => { search(query).then((found) => { if (ticket !== latest.current || !found) return; setRows(found); }); }, 300); return () => clearTimeout(timer);`,
  `${TICKET} search(query).then((found) => ticket === latest.current && setRows(found));`,
  // The check is in the loop, or the loop has no `await`.
  `(async () => { ${TICKET} for (const part of parts) { const rows = await search(part); if (ticket !== latest.current) return; setRows(rows); } })();`,
  `(async () => { ${TICKET} const found = await search(query); if (ticket !== latest.current) return; for (const row of found) setRows(row); })();`,
  `(async () => { ${TICKET} for await (const chunk of search(query)) { if (ticket !== latest.current) return; setRows(chunk); } })();`,
  `${TICKET} search(query).then((found) => { if (ticket !== latest.current) {} else { setRows(found); } });`,
  `(async () => { ${TICKET} const found = await search(query); if (ticket !== latest.current) return; setRows(found); })();`,
  // The effect itself waits for nothing, wherever the update stands in it.
  `${TICKET} (async () => { const found = await search(query); if (ticket !== latest.current) return; setRows(found); })(); setRows([]);`,
  `${TICKET} const load = async () => { const found = await search(query); if (ticket !== latest.current) return; setRows(found); }; setRows([]); load();`,
  `const key = query; search(query).then(() => setRows((prev) => (prev.key === key ? { ...prev, done: true } : prev)));`,
  `const key = query; search(query).then((found) => setRows((prev) => { if (prev.key !== key) return prev; return { ...prev, found }; }));`,
  `const api = request; api.then(() => { setRows((prev) => (prev.api !== api ? prev : { ...prev, ok: true })); });`,
  // The bump comes first, so a run that returns early drops the older reply too.
  `${TICKET} if (!query) { setRows([]); return; } search(query).then((found) => { if (ticket === latest.current) setRows(found); });`,
  `void (async () => { ${TICKET} const found = await search(query); if (ticket === latest.current) setRows(found); })();`,
  // A chained handler leaves the call on the spot, and an update before the first `await` is not late.
  `(async () => { ${TICKET} const found = await search(query); if (ticket === latest.current) setRows(found); })().catch(console.error);`,
  `${TICKET} (async () => { setRows([]); const found = await search(query); if (ticket === latest.current) setRows(found); })();`,
];

/** The token does not protect every late update. */
const NOT_TOKEN_GUARDED: readonly string[] = [
  `${TICKET} search(query).then((found) => setRows(found));`,
  `${TICKET} search(query).then((found) => { if (query === found.query) setRows(found); });`,
  // An `await` between the check and the update: the argument, or a later round of a loop.
  `(async () => { ${TICKET} const res = await search(query); if (ticket !== latest.current) return; setRows(await res.json()); })();`,
  `${TICKET} search(query).then(async (res) => { if (ticket === latest.current) { setRows(await res.json()); } });`,
  `(async () => { ${TICKET} await ready(); if (ticket === latest.current) setRows(await search(query)); })();`,
  `(async () => { ${TICKET} let page = await search(query); if (ticket !== latest.current) return; while (page) { setRows(page.rows); page = await search(query, page.next); } })();`,
  `(async () => { ${TICKET} const pages = await search(query); if (ticket !== latest.current) return; for (const page of pages) { setRows(page); await delay(); } })();`,
  `(async () => { ${TICKET} const stream = await search(query); if (ticket !== latest.current) return; for await (const chunk of stream) { setRows(chunk); } })();`,
  `(async () => { ${TICKET} const stream = await search(query); if (ticket !== latest.current) return; for await (const chunk of stream) log(chunk); setRows([]); })();`,
  `${TICKET} search(query).then((found) => { if (ticket === found.ticket) setRows(found); });`,
  `${TICKET} search(query).then((ticket) => { if (ticket === latest.current) setRows(ticket); });`,
  `${TICKET} search(query).then((found) => { if (ticket === latest.current) log(); setRows(found); });`,
  `${TICKET} search(query).then((found) => { if (ticket === latest.current || found) setRows(found); });`,
  `${TICKET} search(query).then((found) => { if (ticket !== latest.current) log(); setRows(found); });`,
  `${TICKET} search(query).then((found) => { if (ticket === latest.current) setRows(found); }, () => setRows([]));`,
  `${TICKET} search(query).then((found) => { if (ticket === latest.current) setRows(found); }).catch(setRows);`,
  `(async () => { ${TICKET} const found = await search(query); if (ticket !== latest.current) return; const more = await next(found); setRows(more); })();`,
  `search(query).then((found) => { const late = ++latest.current; if (late === latest.current) setRows(found); });`,
  `search(query).then((found) => setRows((prev) => [...prev, found]));`,
  `search(query).then((found) => setRows((prev) => (prev.id === found.id ? found : prev)));`,
  `(async () => { const found = await search(query); setRows((prev) => (prev.id === found ? found : prev)); })();`,
  `const key = query; search(query).then((found) => setRows((prev) => (prev.key === key ? found : [])));`,
  `const key = query; search(query).then((found) => setRows((prev) => { switch (prev.kind) { case 'a': return found; } if (prev.key !== key) return prev; return found; }));`,
  // A run that does not bump the counter leaves the older reply current.
  `if (query === '') { setRows([]); return; } ${TICKET} search(query).then((found) => { if (ticket !== latest.current) return; setRows(found); });`,
  `if (!query) return; ${TICKET} async function load() { const found = await search(query); if (ticket === latest.current) setRows(found); } void load();`,
  `async function load() { if (!query) { return; } ${TICKET} const found = await search(query); if (ticket === latest.current) setRows(found); } void load();`,
  `if (query) { ${TICKET} search(query).then((found) => { if (ticket === latest.current) setRows(found); }); } else { setRows([]); }`,
  `if (!query) return; (async () => { ${TICKET} const found = await search(query); if (ticket === latest.current) setRows(found); })();`,
  `(async () => { if (!query) throw new Error(); ${TICKET} const found = await search(query); if (ticket === latest.current) setRows(found); })();`,
  // A later round of a loop runs the update after an `await`.
  `(async () => { ${TICKET} let page = first(query); while (page) { setRows(page.rows); page = await search(query, page.next); } if (ticket !== latest.current) return; setRows([]); })();`,
  // The `await` in the arguments runs before the update.
  `${TICKET} (async () => { setRows(await search(query)); if (ticket === latest.current) setRows([]); })();`,
  // A named function can be called again later.
  `${TICKET} (async function poll() { setRows([]); await delay(); if (ticket === latest.current) { setRows([1]); poll(); } })();`,
  // Only a ref of `useRef` outlives the run.
  ...['const box = { current: 0 };', 'const box = createRef();'].map(
    (box) => `${box} const t = ++box.current; search(query).then((found) => { if (t === box.current) setRows(found); });`,
  ),
  `const timer = setTimeout(() => { ${TICKET} search(query).then((found) => { if (ticket === latest.current) setRows(found); }); }, 300); return () => clearTimeout(timer);`,
];

ruleTester.run('require-effect-cancellation', requireEffectCancellationRule, {
  valid: [
    ...TOKEN_GUARDED.map((effect) => ({ code: component(effect), filename: FILE })),
    // No async step — a synchronous setState is not this rule's concern.
    {
      code: `function C() { const [ready, setReady] = useState(false); useEffect(() => { setReady(true); }, []); }`,
      filename: FILE,
    },
    // An await with no state update afterwards.
    {
      code: `useEffect(() => { async function ping() { await fetch(url); } ping(); }, [url]);`,
      filename: FILE,
    },
    // A `.then` with no setter inside the callback.
    {
      code: `useEffect(() => { fetch(url).then((r) => r.json()); }, [url]);`,
      filename: FILE,
    },
    // Guarded with an AbortController + cleanup return.
    {
      code: `function C({ url }) {
        const [data, setData] = useState(null);
        useEffect(() => {
          const controller = new AbortController();
          async function load() { const d = await fetch(url, { signal: controller.signal }); setData(d); }
          load();
          return () => controller.abort();
        }, [url]);
      }`,
      filename: FILE,
    },
    // Guarded with a cancelled flag checked before the update.
    {
      code: `function C() {
        const [data, setData] = useState(null);
        useEffect(() => {
          let cancelled = false;
          load().then((d) => { if (!cancelled) setData(d); });
          return () => { cancelled = true; };
        }, []);
      }`,
      filename: FILE,
    },
    // A timer after an async step is not a state update.
    {
      code: `function C() { useEffect(() => { (async () => { await load(); setTimeout(tick, 100); })(); }, []); }`,
      filename: FILE,
    },
    // A setter from a context hook is not this component's state.
    {
      code: `function C({ id }) { const { setUser } = useAuth(); useEffect(() => { fetchUser(id).then((u) => setUser(u)); }, [id]); }`,
      filename: FILE,
    },
    // A cleanup that flips a ref, or a returned value the rule cannot see into.
    {
      code: `function C() {
        const [data, setData] = useState(null);
        const live = useRef(true);
        useEffect(() => {
          load().then((d) => setData(d));
          return () => { live.current = false; };
        }, []);
      }`,
      filename: FILE,
    },
    {
      code: `function C() {
        const [data, setData] = useState(null);
        useEffect(() => {
          const unsubscribe = feed.subscribe((d) => setData(d));
          load().then((d) => setData(d));
          return unsubscribe;
        }, []);
      }`,
      filename: FILE,
    },
    // A cleanup that calls a cancel method counts.
    {
      code: `function C() {
        const [data, setData] = useState(null);
        useEffect(() => {
          const request = client.get('/me');
          request.then((d) => setData(d));
          return () => request.cancel();
        }, []);
      }`,
      filename: FILE,
    },
  ],
  invalid: [
    {
      code: `function C({ query }) { const [rows, setRows] = useState([]); const box = { current: 0 };
        useEffect(() => { const t = ++box.current; search(query).then((found) => { if (t === box.current) setRows(found); }); }, [query]); }`,
      filename: FILE,
      errors: [{ messageId: 'missingCancellation' }],
    },
    {
      code: component(`${TICKET} let page = first(query); while (page) { setRows(page.rows); page = await search(query, page.next); } if (ticket !== latest.current) return; setRows([]);`).replace('useEffect(() =>', 'useEffect(async () =>'),
      filename: FILE,
      errors: [{ messageId: 'missingCancellation' }],
    },
    ...NOT_TOKEN_GUARDED.map((effect) => ({
      code: component(effect),
      filename: FILE,
      errors: [{ messageId: 'missingCancellation' as const }],
    })),
    // A cleanup that only clears a timer or a listener does not cancel the fetch.
    {
      code: `function C() {
        const [data, setData] = useState(null);
        useEffect(() => {
          const id = setInterval(poll, 1000);
          load().then((d) => setData(d));
          return () => clearInterval(id);
        }, []);
      }`,
      filename: FILE,
      errors: [{ messageId: 'missingCancellation', line: 5 }],
    },
    {
      code: `function C() {
        const [width, setWidth] = useState(0);
        useEffect(() => {
          const onResize = () => setWidth(window.innerWidth);
          window.addEventListener('resize', onResize);
          (async () => {
            const size = await measure();
            setWidth(size);
          })();
          return () => {
            window.removeEventListener('resize', onResize);
          };
        }, []);
      }`,
      filename: FILE,
      errors: [{ messageId: 'missingCancellation', line: 8 }],
    },
    // await shape, no guard.
    {
      code: `function C({ id }) {
        const [data, setData] = useState(null);
        useEffect(() => {
          async function load() { const d = await fetchThing(id); setData(d); }
          load();
        }, [id]);
      }`,
      filename: FILE,
      errors: [{ messageId: 'missingCancellation' }],
    },
    // `.then` shape, no guard.
    {
      code: `function C({ id }) { const [data, setData] = React.useState(null); useEffect(() => { fetchThing(id).then((d) => setData(d)); }, [id]); }`,
      filename: FILE,
      errors: [{ messageId: 'missingCancellation' }],
    },
    // dispatch after await, no guard.
    {
      code: `function C() {
        const [state, dispatch] = useReducer(reducer, init);
        useEffect(() => {
          (async () => { const d = await load(); dispatch({ type: 'set', payload: d }); })();
        }, []);
      }`,
      filename: FILE,
      errors: [{ messageId: 'missingCancellation' }],
    },
  ],
});
