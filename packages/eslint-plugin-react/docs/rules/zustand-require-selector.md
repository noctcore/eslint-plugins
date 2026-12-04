# `noctcore-react/zustand-require-selector`

> Require a zustand store hook to be called with a selector: with none it returns the whole store and re-renders on every change to any field.

<!-- begin generated rule header -->
🔘 Opt-in: not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

A zustand hook called with no arguments returns the entire store and subscribes the component to all
of it. `const { theme, setTheme } = useUIStore()` is fine the day it is written, and starts
re-rendering a settings panel on every tick the day someone adds a field that changes on a timer. A
selector subscribes to the fields the component reads and nothing else.

```ts bad
const { theme, setTheme } = useUIStore();
```

```ts good
const theme = useUIStore((s) => s.theme);
const setTheme = useUIStore((s) => s.setTheme);
```

### Severity

Left out of `recommended`. The cost is a re-render, not a wrong result, and a tiny store that
everything reads is fine subscribing to all of it (list it in `allowHooks`).

## What it flags

A call with no selector (no argument, or an explicit `undefined`) to a store hook. A name is a store
hook when either:

- it resolves, through scope, to a variable bound in the same file to `create(...)` or
  `create<T>()(...)` from `zustand` or `zustand/react`, or `createWithEqualityFn(...)` from
  `zustand/traditional` (renamed imports, namespace imports such as `z.create(...)` and middleware
  wrappers included), or
- it matches `storeHookPattern`, for stores imported from another file. The default is
  `^use[A-Z]\w*Store$`: `useUIStore` and `useUpdateStore` match; a bare `useStore` does not.

The vanilla hooks are reported too: `useStore(store)` from `zustand` or `zustand/react`, and
`useStoreWithEqualityFn(api)` from `zustand/traditional` (also through a namespace import), with no
selector as the second argument.

```ts bad reports=3
import { create, useStore } from 'zustand';

export const useCart = create<CartState>()((set) => ({ items: [] }));

export function Cart() {
  const { items } = useCart();
  const updates = useUpdateStore();
  const all = useStore(cartStore);
  return null;
}
```

```ts good
import { create, useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';

export const useCart = create<CartState>()((set) => ({ items: [], total: 0 }));

export function Cart() {
  const { items, total } = useCart(useShallow((s) => ({ items: s.items, total: s.total })));
  const updates = useUpdateStore((s) => s.available);
  const all = useStore(cartStore, (s) => s.items);
  return null;
}
```

## What it does not flag

- A call with a selector: a function, `useShallow(...)`, an equality function.
- `useCart.getState()`, `useCart.setState(...)` and `useCart.subscribe(...)`: member calls, not hook
  calls, and the supported way to read a store outside React.
- A name that matches the pattern but that the file binds to something that is not a zustand
  factory: a local function, `useStore.withTypes<AppStore>()` (Redux Toolkit's typed hook, in the
  file that defines it), a parameter that shadows the store.
- A name imported from a package specifier other than zustand (`@ariakit/react`, `react-redux`,
  `mobx-react`): the package decides what the hook is. Only `./`, `../`, `@/`, `~/` and `#` imports
  are matched by name. Anything else that looks like a package is skipped: a base-URL path
  (`stores/ui`, `src/stores/ui`), a scoped alias (`@app/stores`) and a workspace package
  (`@acme/store`). List those specifiers in `storeModules` to check them too; a listed specifier also covers its subpaths (`@acme/store` covers `@acme/store/ui`). A typed hook
  re-exported from your own `../app/hooks` goes in `allowHooks`.
- A `create` imported from another module.
- Hooks listed in `allowHooks`.
- Matching a store imported from another file is a name heuristic: the rule cannot see what
  `useRootStore` is bound to there. A hook that matches the pattern but is not a zustand store
  (MobX-style `useRootStore()`) goes in `allowHooks`, or narrow `storeHookPattern`.
- A store created in one file and called in another under a name the pattern does not match.
  Widen `storeHookPattern` for those.

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `storeHookPattern` | `string` | `"^use[A-Z]\\w*Store$"` | Regular expression for store hooks created in other files. An invalid expression is reported once on the file and the rule checks nothing. |
| `storeModules` | `string[]` | `[]` | Package-looking module specifiers, and their subpaths (base-URL paths, scoped aliases, workspace packages), whose hooks are matched by name. |
| `allowHooks` | `string[]` | `[]` | Store hooks where subscribing to the whole store is intended. |

```js
'noctcore-react/zustand-require-selector': ['error', {
  storeHookPattern: '^use\\w+(Store|State)$',
  storeModules: ['@acme/store', 'stores/ui'],
  allowHooks: ['useTinyStore'],
}]
```

```ts bad options={"allowHooks":["useTinyStore"]}
const ui = useUIStore();
```

```ts good options={"allowHooks":["useTinyStore"]}
const tiny = useTinyStore();
```

## When not to use it

When stores are small and every component reads most of every store, or the project does not use
zustand. The rule only trades a re-render for a longer call.
