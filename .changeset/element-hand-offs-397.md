---
'@noctcore/eslint-plugin-security': patch
---

Safe `dangerouslySetInnerHTML` markup is no longer trusted once its element is written through or handed to unknown code.

Behaviour change: `require-sanitized-html` (opt-in) and `no-unescaped-html-response` report markup they trusted before when the JSX element it is rendered on is bound to a variable and the file does one of two things with that variable, or with a `const` taken from it (`const p = el.props`, `const { props } = el`, `const e2 = el`). It writes the props, the markup object or its `__html` (`el.props.dangerouslySetInnerHTML.__html = raw`, `delete`, a destructuring target, `Object.assign(el.props, x)`, `Object.defineProperty`, `Reflect.set`). Or it hands the element, its props or its markup object straight to a function or constructor the rule cannot read (`patch(el)`, `new Layout(el)`).

Ordinary safe code newly reports: any call outside the list below that receives such an element directly, such as `cache.set(id, el)`, `resolve(el)`, `expect(el)`, `new ImageResponse(el)`, a method (`this.wrap(el)`), an imported helper that only reads it, `Object.entries(el.props)`, and `Object.assign(el.props, { className })`. An element without `dangerouslySetInnerHTML` never reports.

Action needed: build the element in the call or where it is rendered, or pass it to a component as a child or a prop.

The answer stays the same for an element that is returned, exported, rendered, passed as a child or a prop, compared, or put in a list or an object, for reads and writes of other props (`el.props.children`, `el.key`), and for these calls: functions of `react`, `react-dom`, `preact` and `preact-render-to-string`, a `useState` setter, anything named `render`, `rerender`, `hydrate`, `renderToString` or `renderToStaticMarkup`, `push` and `unshift`, `console` and other built-ins that only read, `Object.assign({}, el.props)`, and a function or class of the same file.

Docs: /rules/security/require-sanitized-html/
