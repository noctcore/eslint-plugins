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

A call with no arguments to a store hook. A name is a store hook when either:

- it is bound in the same file to `create(...)` or `create<T>()(...)` imported from `zustand`, or to
  `createWithEqualityFn(...)` from `zustand/traditional` (renamed imports and middleware wrappers
  included), or
- it matches `storeHookPattern`, for stores imported from another file. The default is
  `^use[A-Z]\w*Store$`: `useUIStore` and `useUpdateStore` match; `useStore` does not, because
  react-redux's `useStore()` takes no argument by design.

```ts bad reports=2
import { create } from 'zustand';

export const useCart = create<CartState>()((set) => ({ items: [] }));

export function Cart() {
  const { items } = useCart();
  const updates = useUpdateStore();
  return null;
}
```

```ts good
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';

export const useCart = create<CartState>()((set) => ({ items: [], total: 0 }));

export function Cart() {
  const { items, total } = useCart(useShallow((s) => ({ items: s.items, total: s.total })));
  const updates = useUpdateStore((s) => s.available);
  return null;
}
```

## What it does not flag

- A call with any argument: a selector, `useShallow(...)`, an equality function.
- `useCart.getState()`, `useCart.setState(...)` and `useCart.subscribe(...)`: member calls, not hook
  calls, and the supported way to read a store outside React.
- A `create` imported from another module, and a hook whose name neither matches the pattern nor is
  bound to a zustand `create` in the file.
- Hooks listed in `allowHooks`.
- A store created in one file and called in another under a name the pattern does not match: the
  rule sees one file at a time. Widen `storeHookPattern` for those.

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `storeHookPattern` | `string` | `"^use[A-Z]\\w*Store$"` | Regular expression for store hooks created in other files. |
| `allowHooks` | `string[]` | `[]` | Store hooks where subscribing to the whole store is intended. |

```js
'noctcore-react/zustand-require-selector': ['error', {
  storeHookPattern: '^use\\w+(Store|State)$',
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
