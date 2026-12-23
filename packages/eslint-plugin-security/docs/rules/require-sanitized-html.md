# `noctcore-security/require-sanitized-html`

> HTML reaching `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML` or `insertAdjacentHTML` must be static markup or pass through a sanitizer. Opt-in.

<!-- begin generated rule header -->
🔘 Opt-in: not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

React escapes everything it renders except the one prop named for the danger, and the DOM parses
whatever is assigned to `innerHTML`. Those are the places where a stored comment or a reflected
query parameter becomes a `<img onerror>` that runs in your users' sessions:

```tsx bad
export function Comment({ comment }: { comment: { body: string } }) {
  // a comment body of `<img src=x onerror=alert(1)>` runs as script
  return <div dangerouslySetInnerHTML={{ __html: comment.body }} />;
}
```

```tsx good
import DOMPurify from 'dompurify';

export function Comment({ comment }: { comment: { body: string } }) {
  return <div dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(comment.body) }} />;
}
```

`react/no-danger` bans the prop outright, so a codebase that genuinely needs it turns that rule off
and loses the check everywhere. `eslint-plugin-no-unsanitized` covers the DOM sinks but not React.
This rule allows the sink and asks for proof that what reaches it is safe.

### Why it is opt-in

A real codebase has HTML it trusts that no syntactic rule can prove safe: a syntax highlighter's
output, Markdown compiled at build time from files in the repo, a JSON-LD `<script>`. Staying quiet
on those takes a per-project list, and a rule that needs one does not belong in a shared preset.
Enable it and name your producers:

```tsx bad options={"trustedSources":["highlighter.codeToHtml()"]}
// `marked` renders Markdown; it does not sanitize it
export function Post({ md }: { md: string }) {
  return <article dangerouslySetInnerHTML={{ __html: marked(md) }} />;
}
```

```tsx good options={"trustedSources":["highlighter.codeToHtml()"]}
export function Code({ code }: { code: string }) {
  return <pre dangerouslySetInnerHTML={{ __html: highlighter.codeToHtml(code, { lang: 'ts' }) }} />;
}
```

A JSON-LD block is only safe when `<` is escaped, since a `</script>` inside the data ends the
element. Put the escaping in a function and trust that function, not `JSON.stringify` itself.

## What it flags

The sinks:

- JSX `dangerouslySetInnerHTML={{ __html: X }}`, including a `const` object literal passed as the
  prop value. A markup object the rule cannot see into (`dangerouslySetInnerHTML={props.markup}`,
  or one built with a spread) is reported as a whole. A `const` markup object is read only while
  nothing can change it: it is not exported or declared at the top level of a classic script,
  holds plain data, and every use of it reads a fixed key, apart from the
  `dangerouslySetInnerHTML` being judged on a plain element (`<div>`; not a component or a custom
  element such as `<x-card>`, which may receive the object itself). A write in the file
  (`markup.__html = x`, `Object.assign(markup, x)`), an alias that is written, a hand-off to a
  function or a component, the same object rendered on a second element (which holds it and can
  be written), or an `eval` that can reach it gets the object reported.
- `el.innerHTML = X`, `el.outerHTML = X`, and their `+=` forms.
- `el.insertAdjacentHTML(position, X)`.

`X` passes when the rule can see that it is safe:

- author-written markup: a string literal, or a template or `+` concatenation whose every part
  passes;
- a `?:`, `||` or `??` whose branches all pass, and `cond && X` when `X` passes (the falsy left
  side of `&&` never renders as markup);
- a `const` declared in the same file whose initializer passes;
- a call to a sanitizer in `sanitizers`, or an expression named in `trustedSources`.

Everything else is reported, because nothing else is proof.

```ts bad
// one dynamic part is enough
list.innerHTML += `<li>${item.title}</li>`;
```

```ts good
import DOMPurify from 'dompurify';

list.innerHTML += `<li>${DOMPurify.sanitize(item.title)}</li>`;
```

```tsx bad
import DOMPurify from 'dompurify';

export function Bio({ bio, raw }: { bio: string; raw: string }) {
  const markup = { __html: DOMPurify.sanitize(bio) };
  markup.__html = raw;
  return <div dangerouslySetInnerHTML={markup} />;
}
```

There is no autofix: which sanitizer, and with which configuration, is the author's call.

## What it does not flag

Static markup needs nothing: a literal, or a same-file `const` built only from literals.

```tsx good
const ICON = '<svg viewBox="0 0 16 16"><path d="M0 0h16v16H0z"/></svg>';

export function Icon() {
  return <i dangerouslySetInnerHTML={{ __html: ICON }} />;
}
```

`textContent`, `innerText` and `insertAdjacentText` are not HTML sinks and are never reported;
they are usually the better fix when the value was never meant to be markup.

`new DOMParser().parseFromString(markup, 'text/html')` is not a sink and is not reported.

### Limits

A file counts as a classic script when its configured source type is `script`, even when it is
plainly CommonJS (`module.exports = h`): its top-level bindings are then not trusted, and checks on
them are reported. So does a legacy `.eslintrc` setup, where ESLint assumes `script` unless
`sourceType` is set. Configure such files as `sourceType: 'commonjs'` (or `'module'`).

Sanitized HTML handed to a callback written in place
(`[DOMPurify.sanitize(bio)].map((html) => ...)`) stays sanitized under the callback's one parameter.
A callback that uses its own name, even only to read it (`function render(html) { ... render.name
... }`), is not trusted, so the markup is reported. An `async` callback counts under the conditions
of [no-user-controlled-redirect](./no-user-controlled-redirect.md#what-it-does-not-flag), when the
sanitizer is imported and receives only text (`DOMPurify.sanitize(String(bio))`).

The rule does not know which document an element belongs to, so a write to a detached, inert
document is reported like any other:

```ts bad
export function parseMarkup(markup: string) {
  const doc = document.implementation.createHTMLDocument('');
  doc.body.innerHTML = markup;
  return doc.body.childNodes;
}
```

Scripts do not run in such a document, but its nodes are usually moved into the live one next,
and an `onerror` attribute runs there. The write is safe only when everything taken out of the
inert document is filtered first, which the rule cannot follow. When your code does that, name
the value in `trustedSources`, or keep the parser in one function and disable the rule on that
line with the reason.

A JSX element is a value: code holding the element a markup object is rendered on can write
`el.props.dangerouslySetInnerHTML.__html` after the check. So the markup of an element that is
the initial value of a variable (`const el = <div ... />`) is reported when the file, through that
variable or a `const` taken from it (`const p = el.props`, `const { props } = el`,
`const e2 = el`):

- writes the props, the markup object or its `__html` (an assignment, `delete`, a destructuring
  target, `Object.assign(el.props, x)`, `Reflect.set(...)`); or
- hands the element, its props or its markup object straight to a function or constructor the rule
  cannot read, such as an imported `patch(el)` or `new Layout(el)`, or a callback received as a
  parameter or a prop (`onBuild(el)`, `resolve(el)`).

A prop picked by a key that is not written as a name, string or number in the brackets
(`el.props[name] = 1`, `log(el.props[KEY])` with a `const KEY`, a template literal) may be the
markup and counts as it; other props (`el.props.children`, `el.props['data-id']`) do not.

```tsx bad
import DOMPurify from 'dompurify';

export function Bio({ bio, raw }: { bio: string; raw: string }) {
  const el = <div dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(bio) }} />;
  el.props.dangerouslySetInnerHTML.__html = raw;
  return el;
}
```

```tsx good
import DOMPurify from 'dompurify';

export function Bio({ bio }: { bio: string }) {
  const el = <div dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(bio) }} />;
  return <main>{el}</main>;
}
```

These calls keep the element as it is:

- functions of `react`, `react-dom`, `preact` and `preact-render-to-string`, loaded with `import`,
  `require` or `await import(...)` into a `const`, or a `let` or `var` that is declared once and not
  assigned again, and `React.x` or `ReactDOM.x` when the file declares no such name;
- the setter of a `useState` (this hook and `useCallback` are known by their own name, or when
  renamed in an `import` or a `const` `require`, not in `const { useState: useS } = React`);
- anything named `render`, `rerender`, `hydrate`, `renderToString` or `renderToStaticMarkup`, and a
  list's `push` and `unshift`;
- `console` methods, `JSON.stringify` without a replacer, `Object.keys`, `Object.freeze`,
  `Object.isFrozen`, `Object.getOwnPropertyNames`, `Object.hasOwn`, `Array.isArray`, `String`,
  `Boolean` and the other conversion functions of the language, and a method of `Object` that gets
  it after its first argument, such as `Object.assign({}, el.props)`;
- a function or class written in the same file with its body, `useCallback((node) => ...)` included,
  called by its own name, unless that name is assigned again or also declared as something else.
  `wrap.call(null, el)`, `wrap.bind(null, el)`, a copy (`const w = wrap`) and a
  `declare class` report.

Any other call reports even when it is harmless (`cache.set(id, el)`, `this.wrap(el)`,
`expect(el)`, `new ImageResponse(el)`, `Object.is(el, previous)`, `Object.entries(el.props)`,
`structuredClone(el.props)`, `list.includes(el)`, the `dispatch(el)` of a reducer, a method of an
object of the same file, or a React module received from `import('react-dom/server').then(...)` or
`Promise.all([import('react'), ...])`, or assigned to its variable later): build the element in the
call, or where it is rendered. So does `Object.assign(el.props, { className })`, which writes the
props.

Not seen: a write by a function or class of the same file that receives the element, by a
component that gets it as a child or a prop, or by code that gets it returned, exported or inside
a list or an object. An element that is not the initial value of a variable is not followed
either: one assigned later, chosen by a condition, or held by a `var` that is declared more than
once. A local `@jsx` factory that keeps or changes the element is not read.

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `sanitizers` | `string[]` | `['DOMPurify.sanitize', 'sanitize', 'sanitizeHtml', 'xss', 'filterXSS']` | Functions (callee source text) whose result is sanitized HTML, with or without a trailing `()`. Replaces the default when set, so `[]` accepts no sanitizer at all. |
| `trustedSources` | `string[]` | `[]` | Expressions (source text) that hold trusted HTML the rule cannot see into: `post.contentHtml`. An entry ending in `()` matches any call to that callee, whatever its arguments: `highlighter.codeToHtml()`, `renderMarkdown()`. |

```js
'noctcore-security/require-sanitized-html': ['error', {
  sanitizers: ['DOMPurify.sanitize', 'purify.sanitize'],
  trustedSources: ['highlighter.codeToHtml()', 'post.contentHtml'],
}]
```

The default sanitizers are DOMPurify (`DOMPurify.sanitize`, and `sanitize`, the named export of
`isomorphic-dompurify`), `sanitize-html` under its documented import name `sanitizeHtml`, and
`xss` / `filterXSS` from js-xss. A sanitizer is matched by the callee's source text, so an import
under another name (`import purify from 'dompurify'`) needs its own entry: `'purify.sanitize'`.
A project function that happens to be called `sanitize` but does something else would pass
unchecked; if you have one, set `sanitizers` explicitly.

## When not to use it

If your HTML comes only from sources you control and the list of them keeps growing, the rule is
more friction than protection. It earns its place where user-supplied or third-party content can
reach one of these sinks.
