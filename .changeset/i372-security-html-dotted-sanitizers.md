---
'@noctcore/eslint-plugin-security': patch
---

`no-unescaped-html-response` reads a dotted `sanitizers` entry (`utils.escapeHtml`) more exactly, in both directions. The option, its default and bare entries (`escapeHtml`) keep their meaning, apart from the global object lines below.

New reports (the entry stops being trusted, so its calls are reported):

- a reach for the prototype of the object or of a member on the way: `Object.getPrototypeOf(utils).escapeHtml = f`, `Reflect.getPrototypeOf(utils)`, `utils.__proto__`, `utils.constructor`, `utils.prototype`, `Reflect.get(utils, key)`, `Object.create(utils)`, a destructured `__proto__` or `constructor`, `__defineGetter__` / `__defineSetter__`, also spelled as a string key;
- a member read under a key computed at run time that is used for anything but calling it or a member of it, a `typeof`, a comparison or a test (`utils[k].escapeHtml = f`, `patch(utils[k])`): the key may name the prototype;
- the object as `this` of a call through `Reflect.apply(fn, utils, [])`; any `Object.*` / `Reflect.*` method that is not one of the reads listed in the rule docs, or whose name is computed at run time (`Object[k](utils)`); a tagged template given the object; `Object.keys(...list, utils)` and other calls with a spread before the object;
- an alias of the global object: `const g = globalThis; g.utils = ...`, `(globalThis || window).utils`, `globalThis.window.utils`. For a name the file does not declare (a dotted or a bare entry), the trust also ends when the global object is used for anything but a member read or write, an alias that is never reassigned, `||` / `&&` / `??` / `?:`, `typeof`, `!`, `void`, a comparison, `in`, `instanceof` or an `if` test (`patch(globalThis)`);
- `globalThis.escapeHtml = f` (and the same through an alias) for a bare entry the file does not declare, which was missed;
- `console.*` and the reading `Object.*` / `Reflect.*` methods given the object no longer count as reads when they are not the globals (a local `const Object = ...`, a `console` parameter) or when the file itself may have replaced them: `console.log = patch`, `Object.keys = patch`, an alias (`const c = console`), or `console`, `Object` or `Reflect` reached through the global object.

Reports that go away. Each of these is a read of the object, and before made every call of the entry in the file report:

- `console.log(utils)` and any other `console.*` call given the object, while the file leaves `console` alone as above;
- a destructuring declaration: `const { escapeHtml: e } = utils`. A member on the way bound by the pattern (`const { html } = utils` for `utils.html.escape`) is followed as an alias, so a write through it still ends the trust; a rest element, a computed key and `__proto__` / `constructor` in the pattern are not reads;
- an export: `export { utils }`, `export default utils`. Other modules reach the object without it, and what they do to it is not read (as before);
- a store in a property, as a statement of its own, that the file never reads back: `app.locals.utils = utils`, `exports.utils = utils`, `module.exports = { utils }`. The target must be a chain of fixed keys starting from an import, a `const` bound to the result of a call (`const app = express()`) or a name the file does not declare and does not reach through the global object (`module` and `exports` are read together); every other use of that name must read another member under a fixed key (`app.get(...)`), be an export, a `typeof` or a comparison, or store the name the same way (`module.exports = app`); and nowhere else may the file read a member or destructure a key named like the slot (`utils`) or like a key of the stored literal, read a member or destructure under a key computed at run time, or use `this` other than to read a member under a fixed key. So `app.locals.utils.escapeHtml = f`, `patch(app.locals)`, `req.app.locals.utils`, `const l = app.locals` and a store on `this` or on a parameter all keep the report;
- `await utils`, judged by where its result goes (`const u = await utils; u.escapeHtml = f` still ends the trust);
- an argument of a function of this file (a declaration never reassigned, or a `const` bound to a function), whose parameter is followed like an alias: the trust ends when the function writes a member through it, returns it, stores it or hands it to another call. A function that reads `arguments`, a spread before the argument, a destructuring, default or rest parameter and `fn.call(null, utils)` are not followed and keep the report.

Still reported, on purpose: a call from elsewhere given the object (`patch(utils)`, `render(utils, data)`, `res.render('page', { utils })`, `_.merge(utils, x)`), since the rule cannot tell a renderer from a function that replaces a member; `new Renderer(utils)`; `fn.call(utils)`, `fn.apply(utils)`, `fn.bind(utils)`; a `return`; an array or object literal that is not stored as above.

Not read, now said plainly in the rule docs: a configured escaper, or the object a dotted entry starts from, that is written in another module, or in this file through a value code from elsewhere returns (a second `require('./utils')`).
