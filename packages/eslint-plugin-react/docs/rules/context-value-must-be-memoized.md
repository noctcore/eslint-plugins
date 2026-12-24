# `noctcore-react/context-value-must-be-memoized`

> A context Provider that renders content from outside must take a stable `value`, not an inline object, array or function.

<!-- begin generated rule header -->
☑️ In `strict` at `error`, not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

A context Provider whose `value` is an inline object literal (`<XContext.Provider value={{...}}>`)
allocates a fresh reference every render, so **every** consumer re-renders whenever the provider
does, even when nothing in the value changed. The value should be a stable reference, produced by
`useMemo` (or held in a `useRef`).

This costs renders only when the subtree holds elements that React could otherwise skip, such as the
`children` a parent passed in. Elements built in the same render as the value are new anyway.

It is in `strict`, not in `recommended`: one file cannot show how often the parents render the
provider, so on real projects too many reports were about values that cost no extra render. Turn it
on with `'noctcore-react/context-value-must-be-memoized': 'error'`.

## What it flags

In any file with JSX outside the test folders, a `value` attribute that is an inline object literal (`value={{ ... }}`), an
array literal (`value={[a, b]}`), or an arrow or function expression (`value={() => toggle()}`) on:

- `<Foo.Provider ...>` / `<FooContext.Provider ...>` — a JSX member element whose property is
  `Provider`;
- `<FooContext ...>` — a bare element whose name ends `Context` (the React 19 context-as-provider
  form),

and only when something passed in from outside can sit under the provider:

- the component names `children` anywhere, as a parameter, a property (`props.children`) or an
  attribute, or uses `React.Children` on any prop (`Children.toArray(actions)`). How `children` travels is not followed, so a component that takes them and renders them
  elsewhere, or that reads a data field of that name (`node.children`), is reported too;
- another parameter or prop of the component is rendered as a child in the subtree, at any depth, also
  through a variable taken from one, or inside JSX that is held in a variable, a `useMemo` or a local
  function and rendered under the provider;
- a render function from outside is called there (`{header(api)}`, `{props.render()}`), or
  `cloneElement` over such a prop;
- anything is spread onto a host element (`<div {...props} />`) or onto the provider itself.

The component is the outermost function or class around the provider.

```tsx bad filename=src/tasks/TaskStream.tsx
// fresh object every render, and the children would otherwise be skipped
function TaskStream({ a, b, children }: TaskStreamProps) {
  return <TaskStreamContext.Provider value={{ a, b }}>{children}</TaskStreamContext.Provider>;
}
```

```tsx good filename=src/tasks/TaskStream.tsx
// stable, memoized reference
const value = useMemo(() => ({ a, b }), [a, b]);
<TaskStreamContext.Provider value={value}>{children}</TaskStreamContext.Provider>
```

```tsx bad filename=src/steps/Stepper.tsx
// each child was made by the parent, so only the context value is new
function Stepper({ children }: StepperProps) {
  return (
    <ol>
      {Children.map(children, (child, index) => (
        <StepContext.Provider value={{ index }}>{child}</StepContext.Provider>
      ))}
    </ol>
  );
}
```

## What it does not flag

```tsx good filename=src/tasks/TaskStream.tsx
// everything under the provider is created in this render, so it renders again anyway
function Toolbar({ size }: ToolbarProps) {
  return (
    <SizeContext.Provider value={{ size }}>
      <SaveButton />
    </SizeContext.Provider>
  );
}
```

- A provider in a component without `children` or `React.Children` whose whole subtree is built in the same render: elements, calls such as
  `{this.renderBody()}`, and custom elements that only receive props, a props spread included
  (`<Field {...props} />`).
- A list built from data with a callback, `items.map((item) => <li>{item.name}</li>)`, written in
  place or held in a variable: its elements are new in every render. This holds too when the
  callback renders the provider itself around that data.
- A test file (see `allowIn`).
- A `value` that is an identifier, a call (`value={store.snapshot()}`, which may return a stable
  reference) or any other expression that is not an inline literal or function, on either provider
  form.
- Inline objects on other elements and attributes (`<div style={{ color: 'red' }} />`).

Custom wrapper components (`<FooProvider value={...}>`) are intentionally **not** matched: the value
they forward is memoized at their single call site, and matching every `*Provider`-named element
would flag unrelated library providers.

### Limits

- One file cannot show whether an imported child is memoized. A `memo` component created under the
  provider would be skipped with a stable value, and is not reported.
- Content that reaches the subtree another way, such as a router outlet component, or a spread onto a
  custom component (`<Field {...props} />`), is not seen.
- A prop other than `children` is not followed through what a local function or a `useMemo` callback
  returns without any JSX around it (`useMemo(() => header, [header])`), what a method returns
  (`{this.renderBody()}`), what a local function takes as an argument (`{frame(header)}`), a function
  declared below the JSX that calls it, `React.createElement('div', null, header)`, or a list of data
  whose items hold elements (`tabs.map((tab) => <li>{tab.content}</li>)`).
- One file cannot show how often the parents render either. A provider at the root of an app is
  reported although it may only render when the value really changes.

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `allowIn` | `string[]` (globs) | `["**/*.test.*", "**/*.spec.*", "**/__tests__/**", "**/test/**", "**/tests/**", "**/e2e/**"]` | Files that are not checked. A test wrapper renders once. Replaces the default list; `[]` checks every file. |

## When not to use it

If your providers sit at the root of the app and render only when their value changes, the extra
memo saves nothing.
