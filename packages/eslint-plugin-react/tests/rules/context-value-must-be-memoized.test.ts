import { ruleTester } from '@noctcore/eslint-test-utils';

import { contextValueMustBeMemoizedRule } from '../../src/rules/context-value-must-be-memoized';

const TSX = 'TaskDetail.tsx';

// A memoized (stable) value passed to a `.Provider` — the correct shape.
const stableProviderValue = `
export function TaskDetail({ value }: Props) {
  return <TaskStreamContext.Provider value={value}>{null}</TaskStreamContext.Provider>;
}
`;

// A bare-context (React 19) provider with a stable value.
const stableBareContextValue = `
export function TaskDetail({ value }: Props) {
  return <TaskStreamContext value={value}>{null}</TaskStreamContext>;
}
`;

// A non-context element with an inline object attribute is untouched.
const inlineStyleOnDiv = `
export function TaskDetail() {
  return <div style={{ color: 'red' }} />;
}
`;

// A custom wrapper component (not matched) may take an inline value — its own
// call site is where memoization is enforced, not here.
const customWrapperInlineValue = `
export function TaskDetail() {
  return <BoardChromeProvider value={{ a: 1 }}>{null}</BoardChromeProvider>;
}
`;

// An inline object literal on a `.Provider` — the churn the rule forbids.
const inlineObjectOnProvider = `
export function TaskDetail({ children }: Props) {
  return <TaskStreamContext.Provider value={{ a: 1, b: 2 }}>{children}</TaskStreamContext.Provider>;
}
`;

// The React 19 bare-context form with an inline object.
const inlineObjectOnBareContext = `
export function TaskDetail({ children }: Props) {
  return <TaskStreamContext value={{ a: 1 }}>{children}</TaskStreamContext>;
}
`;

const provide = (
  subtree: string,
  params = subtree.includes('children') ? '{ children, header, ...props }' : '{ header, ...props }',
): string =>
  `function P(${params}) { return <Ctx.Provider value={{ a: 1 }}>${subtree}</Ctx.Provider>; }`;

/** A provider in a class, whose content comes from `this.props`. */
const classProvider = (subtree: string): string =>
  `class P extends React.Component { render() { return <Ctx.Provider value={{ a: 1 }}>${subtree}</Ctx.Provider>; } }`;

/** Every element under the provider is built in this render, so it renders again anyway. */
const BUILT_HERE: readonly string[] = [
  provide('<SaveButton />'),
  provide('{renderBody()}'),
  provide('<Field {...props} />'),
  provide('<div>{open && <SaveButton />}</div>'),
  provide('{items.map((item) => <li key={item}>{item}</li>)}', '{ items }'),
  provide('<Consumer>{(value) => <span>{value}</span>}</Consumer>'),
  provide('<Layout header={header} />'),
  classProvider('{this.renderBody()}'),
  // The argument of a list callback is not an input of the component.
  ...[
    'const rows = items.map((item) => <li key={item.id}>{item.name}</li>);',
    'const rows = useMemo(() => items.map((item) => <li key={item.id}>{item.name}</li>), [items]);',
  ].flatMap((rows) => [
    `function P() { const [items] = useState([]); ${rows} return <Ctx.Provider value={{ a }}><ul>{rows}</ul></Ctx.Provider>; }`,
    `function P({ items }) { ${rows} return <Ctx.Provider value={{ a: 1 }}><ul>{rows}</ul></Ctx.Provider>; }`,
  ]),
  // A callback of a data list that renders the provider itself is not a component.
  'function P({ items }) { const rows = items.map((item) => <Row.Provider value={{ item }}><li>{item.name}</li></Row.Provider>); return <ul>{rows}</ul>; }',
  'function P({ items }) { return <ul>{items.map((item) => <Row.Provider value={{ item }}>{item.name}</Row.Provider>)}</ul>; }',
  `function P() { const [data] = useState(); const body = <Body />; return <Ctx.Provider value={{ data }}>{body}{data}</Ctx.Provider>; }`,
];

/** Something made elsewhere sits under the provider and could be skipped. */
const FROM_OUTSIDE: readonly string[] = [
  provide('{children}', '{ children }'),
  provide('{header.title}'),
  provide('<main><Frame>{children}</Frame></main>'),
  provide('{props.children}', 'props'),
  provide('{header}<Body />'),
  provide('{open ? children : null}'),
  provide('{open && children}'),
  provide('<Frame children={children} />'),
  provide('<div {...props} />'),
  provide('{React.Children.map(children, (child) => child)}'),
  provide('{cloneElement(children, { id })}'),
  provide('{typeof children === "function" ? children(api) : children}'),
  provide('{props.render()}', 'props'),
  classProvider('{this.props.children}'),
  `function P(props) { const { children } = props; return <Ctx.Provider value={{ a: 1 }}>{children}</Ctx.Provider>; }`,
  `function P({ children }) { let body = null; if (open) body = children; return <Ctx.Provider value={{ a: 1 }}>{body}</Ctx.Provider>; }`,
  `function P(props) { return <Ctx.Provider {...props} value={{ a: 1 }} />; }`,
  `function P({ children }) { return <TagContext value={[a]}>{children}</TagContext>; }`,
  `function P({ children }) { function renderBody() { return <div>{children}</div>; } return <Ctx.Provider value={{ a: 1 }}>{renderBody()}</Ctx.Provider>; }`,
  `const P = forwardRef(({ children }, ref) => <Ctx.Provider value={{ a: 1 }}>{children}</Ctx.Provider>);`,
  `const P = memo(({ children }) => <Ctx.Provider value={{ a: 1 }}>{children}</Ctx.Provider>);`,
];

/** One provider around each child the parent passed in. */
const PER_CHILD: readonly string[] = [
  'return <ol>{React.Children.map(children, (child, i) => <Step.Provider value={{ i }}>{child}</Step.Provider>)}</ol>;',
  'return <ol>{React.Children.map(children, (child, i) => { if (!isValidElement(child)) return null; return <Step.Provider value={{ i }}>{child}</Step.Provider>; })}</ol>;',
  'return <ol>{React.Children.map(children, (child, i) => <StepContext value={{ i }}>{child}</StepContext>)}</ol>;',
  'return <ol>{Children.toArray(children).map((child, i) => <Step.Provider value={{ i }}>{child}</Step.Provider>)}</ol>;',
  'const steps = Children.toArray(children).filter(isValidElement); return <ol>{steps.map((child, i) => <Step.Provider value={{ i }}>{child}</Step.Provider>)}</ol>;',
].map((body) => `function Stepper({ children }) { ${body} }`);

/** `children` can reach the subtree in many ways, so a component that names it is reported whatever it does with it. */
const NAMES_CHILDREN: readonly string[] = [
  'const rows = Children.toArray(children).map((c) => <li>{c}</li>);',
  'const rows = Children.toArray(children).filter(Boolean).map((c) => <li>{c}</li>);',
  'const rows = Children.toArray(children).filter(isValidElement);',
  'const all = Children.toArray(children); const rows = all.slice(1);',
  'const rows = children.map((c) => <li>{c}</li>);',
  'const rows = (children ?? []).map((c) => <li>{c}</li>);',
  'const rows = [...children].map((c) => <li>{c}</li>);',
  'const list = Array.isArray(children) ? children : [children]; const rows = list.map((c) => <li>{c}</li>);',
  'const rows = Children.toArray(children).find((c) => c.type === Trigger);',
  'const rows = Children.toArray(children).at(-1);',
  'const rows = []; Children.forEach(children, (c) => { rows.push(<li>{c}</li>); });',
  'const rows = Children.toArray(children).reduce((all, c) => [...all, <li>{c}</li>], []);',
  'const rows = useMemo(() => children, [children]);',
  'const rows = React.createElement("div", null, children);',
  'const frame = (inner) => <div>{inner}</div>; const rows = frame(children);',
  // Also when it is not rendered under the provider.
  'const rows = children ? <Spinner /> : null;',
].map((body) => `function P({ children }) { ${body} return <Ctx.Provider value={{ a: 1 }}><ul>{rows}</ul></Ctx.Provider>; }`);

/** Outside content inside JSX that is built first and rendered under the provider. */
const HELD: readonly string[] = [
  'const body = <section><h2>{title}</h2>{children}</section>;',
  'let body; if (wide) body = <Box>{children}</Box>; else body = <div>{children}</div>;',
  'const body = useMemo(() => <Big>{children}</Big>, [children]);',
].map((body) => `function P({ children, title, wide }) { ${body} return <Ctx.Provider value={{ a: 1 }}>{body}</Ctx.Provider>; }`);

/** Any other prop is followed to the subtree, where `children` is matched by name. */
const OTHER_PROPS: readonly string[] = [
  provide('<main><Frame>{header}</Frame></main>'),
  provide('{open ? header : null}'),
  provide('{open && header}'),
  provide('{fallback ?? header}'),
  provide('{[<Body />, header]}'),
  provide('{cloneElement(header, { id })}'),
  provide('{typeof header === "function" ? header(api) : header}'),
  provide('{props.header}', 'props'),
  classProvider('{this.props.header}'),
  `function P(props) { const { header } = props; return <Ctx.Provider value={{ a: 1 }}>{header}</Ctx.Provider>; }`,
  `function P({ header }) { let body = null; if (open) body = header; return <Ctx.Provider value={{ a: 1 }}>{body}</Ctx.Provider>; }`,
  `function P({ header }) { const body = <section>{header}</section>; return <Ctx.Provider value={{ a: 1 }}>{body}</Ctx.Provider>; }`,
  `function P({ header }) { const body = useMemo(() => <Big>{header}</Big>, [header]); return <Ctx.Provider value={{ a: 1 }}>{body}</Ctx.Provider>; }`,
  `function P({ header }) { function renderBody() { return <div>{header}</div>; } return <Ctx.Provider value={{ a: 1 }}>{renderBody()}</Ctx.Provider>; }`,
  `const P = memo(({ header }) => <Ctx.Provider value={{ a: 1 }}>{header}</Ctx.Provider>);`,
];

/** Other spellings of the name, a data field among them. */
const OTHER_SPELLINGS: readonly string[] = [
  'function P({ children: kids }) { return <ol>{kids.map((c, i) => <Step.Provider value={{ i }}>{c}</Step.Provider>)}</ol>; }',
  `function P(input) { const props = useDefaultProps(input); return <Ctx.Provider value={{ a: 1 }}>{props['children']}</Ctx.Provider>; }`,
  'function P() { return <Table row={({ children }) => <Row.Provider value={{ a: 1 }}>{children}</Row.Provider>} />; }',
  'class P extends Component { body() { return this.props.children; } render() { return <Ctx.Provider value={{ a: 1 }}>{this.body()}</Ctx.Provider>; } }',
  'function P(props) { const rows = [].concat(props[`children`]); return <Ctx.Provider value={{ a: 1 }}>{rows}</Ctx.Provider>; }',
  // `React.Children` walks elements that came from outside, whatever the prop is called.
  provide('<ul>{Children.toArray(actions).map((action, i) => <li key={i}>{action}</li>)}</ul>', '{ actions }'),
  'function P({ actions }) { const all = React.Children.toArray(actions); return <Ctx.Provider value={{ a: 1 }}>{all.slice(1)}</Ctx.Provider>; }',
  'function P({ steps }) { return <ol>{Children.map(steps, (c, i) => <Step.Provider value={{ i }}>{c}</Step.Provider>)}</ol>; }',
  'function P({ actions }) { const rows = []; Children.forEach(actions, (c) => { rows.push(<li>{c}</li>); }); return <Ctx.Provider value={{ a: 1 }}>{rows}</Ctx.Provider>; }',
  provide('<ul>{node.children.map((child) => <li key={child.id}>{child.name}</li>)}</ul>', '{ node }'),
];

const WRAPPER = provide('{children}', '{ children }');

ruleTester.run('context-value-must-be-memoized', contextValueMustBeMemoizedRule, {
  valid: [
    ...BUILT_HERE.map((code) => ({ code, filename: TSX })),
    // Another component of the file names `children`.
    { code: `${provide('<SaveButton />')} function Box({ children }) { return <div>{children}</div>; }`, filename: TSX },
    // Test files are skipped by default.
    { code: WRAPPER, filename: 'src/test/render.tsx' },
    { code: WRAPPER, filename: 'src/Theme.test.tsx' },
    { code: WRAPPER, filename: 'tests/helpers/wrapper.tsx' },
    { code: WRAPPER, filename: 'src/stories/a.tsx', options: [{ allowIn: ['**/stories/**'] }] },
    { code: stableProviderValue, filename: TSX },
    { code: stableBareContextValue, filename: TSX },
    { code: inlineStyleOnDiv, filename: TSX },
    { code: customWrapperInlineValue, filename: TSX },
    // A file without JSX has nothing to report.
    { code: `export const x = 1;`, filename: 'actions.ts' },
    // A call may return a stable reference.
    { code: `export function P({ children }) { return <ThemeContext.Provider value={store.snapshot()}>{children}</ThemeContext.Provider>; }`, filename: TSX },
  ],
  invalid: [
    ...[...PER_CHILD, ...NAMES_CHILDREN, ...OTHER_PROPS, ...OTHER_SPELLINGS].map((code) => ({ code, filename: TSX, errors: [{ messageId: 'inlineValue' as const }] })),
    ...HELD.map((code) => ({ code, filename: TSX, errors: [{ messageId: 'inlineValue' as const }] })),
    ...FROM_OUTSIDE.map((code) => ({ code, filename: TSX, errors: [{ messageId: 'inlineValue' as const }] })),
    // The same wrapper in source code, and in a test file once the list is replaced.
    { code: WRAPPER, filename: 'src/testing-tools.tsx', errors: [{ messageId: 'inlineValue' }] },
    { code: WRAPPER, filename: 'src/test/render.tsx', options: [{ allowIn: [] }], errors: [{ messageId: 'inlineValue' }] },
    {
      code: inlineObjectOnProvider,
      filename: TSX,
      errors: [{ messageId: 'inlineValue' }],
    },
    {
      code: inlineObjectOnBareContext,
      filename: TSX,
      errors: [{ messageId: 'inlineValue' }],
    },
    // An inline array or function is a fresh reference too.
    {
      code: `export function P({ a, b, children }) { return <PairContext.Provider value={[a, b]}>{children}</PairContext.Provider>; }`,
      filename: TSX,
      errors: [{ messageId: 'inlineValue' }],
    },
    {
      code: `export function P({ children }) { return <ToggleContext value={() => setOpen(true)}>{children}</ToggleContext>; }`,
      filename: TSX,
      errors: [{ messageId: 'inlineValue' }],
    },
    // A .jsx file is scanned.
    {
      code: inlineObjectOnProvider,
      filename: 'TaskDetail.jsx',
      errors: [{ messageId: 'inlineValue' }],
    },
  ],
});
