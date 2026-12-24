# `noctcore-react/no-prop-drilling`

> A bundle of props forwarded unchanged to the same child is prop drilling — compose instead.

<!-- begin generated rule header -->
✅ In `recommended` at `error` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

Passing a single prop straight through (`onClose`, `className`) is fine — that's leaf forwarding.
But when a component destructures four-or-more props from its `*Props` contract and forwards **every
one of them unchanged** (`name={name}`) to the **same** child, that component isn't an owner of
anything; it's a wire. The state wants to live closer to where it's used. Fixes: pass a grouped
object, render the child as `children`, or read the values from a scoped context.

## What it flags

Inside any function component whose first parameter is an object pattern annotated with a `*Props`
type, the rule groups props by the child they're forwarded to and reports when a single child
receives `maxForwarded` (default **4**) or more **unchanged** pass-throughs.

A prop is only counted when **every** read of it is a `name={name}` pass-through to an
uppercase (component-typed) JSX element of **one name**. Any local use, rename (`x={y}`), spread,
`key` forward, or forward to a lowercase DOM element disqualifies it. So does a second child: a prop
that two different children need is state they share. The same child rendered in two branches is one
child.

A child whose name ends in `Provider` is left alone: its props configure the context that the subtree
reads, which is the fix this rule suggests.

```tsx bad
// four unchanged forwards to one child
function Board({ a, b, c, d }: BoardProps) {
  return <Column a={a} b={b} c={c} d={d} />;
}
```

```tsx good
// split across children, renamed, or locally used
function Board({ a, b, c, d }: BoardProps) {
  return (
    <>
      <Column a={a} b={b} />
      <Sidebar c={c} d={d} />
    </>
  );
}
```

## What it does not flag

- Fewer than `maxForwarded` unchanged forwards to one child, including a bundle split across
  children (two to `Column`, two to `Sidebar`).
- A prop that goes to two different children, so `value` below counts for neither, and `List` is left
  with three.
- A child named `...Provider`. This is a name check: an ordinary component with such a name is not
  reported either.

```tsx good
function Picker({ value, a, b, c }: PickerProps) {
  return (
    <>
      <Trigger value={value} />
      <List value={value} a={a} b={b} c={c} />
    </>
  );
}
```

- Renamed forwards (`x={y}`), spread forwarding, a prop with any local use, and forwards to a
  lowercase DOM element.
- A component whose first parameter is not annotated with a `*Props` type.

### Limits

A wrapper around a library component that hands several of its own props to the library's extension
points is reported. One file does not reliably tell a library import from a path alias, so disable
the rule on that line.

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `maxForwarded` | `integer` (≥2) | `4` | Number of unchanged forwards to one child that trips the rule. |

```js
'noctcore-react/no-prop-drilling': ['error', { maxForwarded: 3 }]
```

## When not to use it

If your codebase does not name prop types with a `*Props` suffix, this rule never fires — it keys
off that convention to stay quiet on non-component functions.
