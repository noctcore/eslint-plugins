---
'@noctcore/eslint-plugin-security': patch
---

Safe `dangerouslySetInnerHTML` markup is no longer trusted once its element is written through or handed to unknown code.

Behaviour change: `require-sanitized-html` (opt-in) and `no-unescaped-html-response` report markup they trusted before when the JSX element it is rendered on is the initial value of a variable (`const el = <div ... />`) and the file does one of two things with that variable, or with a `const` taken from it (`const p = el.props`, `const { props } = el`, `const e2 = el`). It writes the props, the markup object or its `__html` (`el.props.dangerouslySetInnerHTML.__html = raw`, `delete`, a destructuring target, `Object.assign(el.props, x)`, `Object.defineProperty`, `Reflect.set`). Or it hands the element, its props or its markup object straight to a function or constructor the rule cannot read (`patch(el)`, `new Layout(el)`), a callback received as a parameter or a prop included (`onBuild(el)`).

Ordinary safe code newly reports: any call outside the list below that receives such an element directly, such as `cache.set(id, el)`, the `resolve(el)` of a promise, `expect(el)`, `new ImageResponse(el)`, a method, of an object of the same file too (`this.wrap(el)`), the `dispatch(el)` of a reducer, an imported helper that only reads it, built-ins such as `Object.entries(el.props)`, `Object.is(el, previous)`, `list.includes(el)` and `structuredClone(el.props)`, a React function received in `import('react-dom/server').then(...)`, and `Object.assign(el.props, { className })`. An element without `dangerouslySetInnerHTML` never reports.

Action needed: build the element in the call or where it is rendered, or pass it to a component as a child or a prop.

The answer stays the same for an element that is returned, exported, rendered, passed as a child or a prop, compared with an operator, or put in an array or object literal, for an element that is assigned to its variable later, chosen by a condition or held by a `var` declared more than once, for reads and writes of other props (`el.props.children`, `el.key`), and for these calls: functions of `react`, `react-dom`, `preact` and `preact-render-to-string` loaded with `import`, `require` or `await import(...)`, the setter of a `useState`, anything named `render`, `rerender`, `hydrate`, `renderToString` or `renderToStaticMarkup`, `push` and `unshift`, `console` methods, `JSON.stringify` without a replacer, `Object.keys`, `Object.freeze`, `Object.isFrozen`, `Object.getOwnPropertyNames`, `Object.hasOwn`, `Array.isArray`, `String`, `Boolean` and the other conversion functions of the language, `Object.assign({}, el.props)`, and a function or class written in the same file (`useCallback((node) => ...)` included) whose name is not assigned again.

Docs: /rules/security/require-sanitized-html/
