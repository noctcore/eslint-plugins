import { ruleTester } from '@noctcore/eslint-test-utils';

import { noUnescapedHtmlResponseRule } from '../src/rules/no-unescaped-html-response';
import { requireSanitizedHtmlRule } from '../src/rules/require-sanitized-html';

/*
 * An element holds the markup object it is rendered with, so a write through
 * the element, or handing it to unknown code, ends the trust in safe markup.
 * Both rules that read `dangerouslySetInnerHTML` give the same verdict.
 */

const filename = 'page.tsx';
const IMPORTS = `
  import DOMPurify from 'isomorphic-dompurify';
  import React, { cloneElement, isValidElement, useCallback, useState } from 'react';
  import { createPortal } from 'react-dom';
  import { createRoot } from 'react-dom/client';
  import { renderToString } from 'react-dom/server';
  import { Card, Layout, patch } from './layout';
  function log(node) { return node; }
`;
const ELEMENT = 'const el = <div dangerouslySetInnerHTML={markup} />;';

/** A handler that runs `body` on a safe element, then sends `sent`. */
const handler = (body: string, sent = 'el', element = ELEMENT): string => `${IMPORTS}
  export async function page(req, res) {
    const raw = req.query.raw;
    const markup = { __html: DOMPurify.sanitize(raw) };
    ${element}
    ${body}
    res.send('<main>' + renderToString(${sent}) + '</main>');
  }`;

const RAW = 'dangerouslySetInnerHTML.__html = raw;';

const handedOn = [
  // A write through the element, its props or its markup object.
  handler(`el.props.${RAW}`),
  handler(`el.props.${RAW}`, '<main>{el}</main>'),
  handler('el.props.dangerouslySetInnerHTML = { __html: raw };'),
  handler("el['props']['dangerouslySetInnerHTML']['__html'] = raw;"),
  handler('el.props[key].__html = raw;'),
  handler('el.props[key] = { __html: raw };'),
  handler(`(el as any).props!.${RAW}`),
  handler('el.props.dangerouslySetInnerHTML.__html += raw;'),
  handler('delete el.props.dangerouslySetInnerHTML;'),
  handler('[el.props.dangerouslySetInnerHTML.__html] = [raw];'),
  handler('({ raw: el.props.dangerouslySetInnerHTML.__html } = req.query);'),
  handler(`el.props.${RAW}`, 'el', 'let el = (<div dangerouslySetInnerHTML={{ __html: "<b>x</b>" }} />) as any;'),
  // Through a `const` that holds one of them.
  handler(`const p = el.props; p.${RAW}`),
  handler(`const { props } = el; props.${RAW}`),
  handler(`const { props: p } = el; p.${RAW}`),
  handler(`const e2 = el; e2.props.${RAW}`),
  handler(`const e2 = el; const { props } = e2; props.${RAW}`),
  handler('const { dangerouslySetInnerHTML: m } = el.props; m.__html = raw;'),
  handler('const p = el.props; patch(p);'),
  // The functions of the language that write their first argument.
  handler('Object.assign(el.props.dangerouslySetInnerHTML, { __html: raw });'),
  handler('Object.assign(el.props, { dangerouslySetInnerHTML: { __html: raw } });'),
  handler('Object.defineProperty(el, "props", { value: { dangerouslySetInnerHTML: { __html: raw } } });'),
  handler('Reflect.set(el.props.dangerouslySetInnerHTML, "__html", raw);'),
  // Handed to code the rules cannot read.
  handler('patch(el);'),
  handler('patch(raw, el as any);'),
  handler('patch(el.props);'),
  handler('patch?.(el);'),
  handler('layout.patch(el);'),
  handler('new Layout(el);'),
  handler('const console = patch; console.log(el);'),
  handler('const React = patch; React.wrap(el);'),
  handler('const [setUp] = patch(raw); setUp(el);'),
  // A parameter, a reassigned function and a hook that returns unknown code are not functions of this file.
  handler('const run = (patch) => patch(el); run(raw);'),
  handler('const run = ({ onBuild }) => { onBuild(el); }; run(raw);'),
  handler('const run = (Layout) => new Layout(el); run(raw);'),
  handler('const done = new Promise((resolve) => { resolve(el); });'),
  handler('let run = (node) => node; run = patch; run(el);'),
  handler('const run = useCallback(patch, []); run(el);'),
  handler('const [run] = useState(() => patch); run(el);'),
  // Loaded, but not from React.
  handler('const { wrap } = await import("./layout"); wrap(el);'),
  handler('require("./layout").wrap(el);'),
  handler('var L = require("./layout"); L.wrap(el);'),
  // React, but not where its variable is declared, or declared again as something else.
  handler('let S; S ??= await import("react-dom/server"); S.renderToReadableStream(el);'),
  handler('var R = require("react"); var R = patch; R.wrap(el);'),
  handler('const [R, S] = await Promise.all([import("react"), import("react-dom/server")]); S.prerender(el);'),
  // Other declarations of the name hold imported code.
  handler('var run = patch; function run(node) { return node; } run(el);'),
  handler('var run = patch; run(el); var run = function (node) { return node; };'),
  handler('var run = (node) => node; for (var run of [patch]) { run(el); }'),
  handler('declare function run(node: object): void; run(el);'),
  handler('declare class Page { constructor(node: object); } new Page(el);'),
  // A key known only at run time may be the markup prop.
  handler('patch(el.props[key]);'),
];

const unchanged = [
  handler(''),
  // Returned, rendered, a child, a prop, or put in a list or an object.
  handler('if (raw === "x") return el;'),
  handler('', '<main>{el}</main>'),
  handler('', '<Card body={el}>{el}</Card>'),
  handler('const parts = [el]; const page = { el }; const items = []; items.push(el);'),
  // React, and calls that render.
  handler('const again = cloneElement(el, { key: "x" }); isValidElement(el);'),
  handler('createPortal(el, document.body); React.Children.only(el);'),
  handler('const { cloneElement: clone } = React; clone(el);'),
  handler('const root = createRoot(node); root.render(el); createRoot(node).render(el);'),
  handler('const [body, setBody] = useState(null); setBody(el);'),
  handler('const { prerender } = await import("react-dom/static"); prerender(el);'),
  handler('const { renderToStaticMarkup: toHtml } = await import("react-dom/server"); toHtml(el);'),
  handler('const S = (await import("react-dom/server")).default; S.renderToPipeableStream(el);'),
  handler('require("react-dom/client").hydrateRoot(node, el);'),
  `import R = require('react');${handler('R.cloneElement(el, {});')}`,
  handler('var R = require("react"); var [body, setBody] = R.useState(null); setBody(R.cloneElement(el, {})); setBody(el);'),
  handler('var { cloneElement: clone } = require("react"); clone(el);'),
  handler('var portal = require("react-dom").createPortal; portal(el, document.body);'),
  handler('let S = await import("react-dom/server"); S.renderToReadableStream(el);'),
  handler('let { renderToReadableStream } = await import("react-dom/server"); renderToReadableStream(el);'),
  handler('const onChange = React.useCallback((next) => next, []); onChange(el);'),
  // Reads.
  handler('patch(el.props.children, el.key, el.props.dangerouslySetInnerHTML.__html);'),
  handler('const { key, props: { children, ...rest } } = el; patch(key, children);'),
  handler('console.log(el, el.props); JSON.stringify(el); Object.keys(el.props);'),
  handler('const copy = Object.assign({}, el.props);'),
  handler('if (el !== null && el) { patch(raw); }'),
  // Another prop: the markup is not under it.
  handler('el.props.className = raw; el.props.style.color = raw; el.props.children.sort();'),
  // A function or class of this file is not followed.
  handler('log(el);'),
  handler('const wrap = (node) => node; wrap(el); ((node) => node)(el);'),
  handler('class Page { constructor(node) { this.node = node; } } new Page(el);'),
  handler('function wrap(node: string): string; function wrap(node: object): object; function wrap(node) { return node; } wrap(el);'),
  handler('class Page { constructor(node) {} } interface Page { title?: string } new Page(el);'),
  handler('function wrap(node) { return node; } namespace wrap { export const x = 1; } wrap(el);'),
  handler('var wrap = function (node) { return node; }; var wrap = (node) => node; wrap(el);'),
  handler('const wrap = useCallback(((node) => node) as any, []); wrap(el);'),
  // No markup on the element, or an element that is not the initial value of a variable declared once.
  handler('patch(el);', 'el', 'const el = <div title={raw} />;'),
  handler('patch(<div dangerouslySetInnerHTML={markup} />);', '<p />', ''),
  handler('patch(el);', 'el', 'let el; el = <div dangerouslySetInnerHTML={markup} />;'),
  handler('patch(el);', 'el', 'const el = raw ? <div dangerouslySetInnerHTML={markup} /> : null;'),
  handler('patch(el);', 'el', 'var el = <div dangerouslySetInnerHTML={markup} />; var el = <p />;'),
];

ruleTester.run('require-sanitized-html: an element handed on', requireSanitizedHtmlRule, {
  valid: [
    ...unchanged.map((code) => ({ code, filename })),
    {
      code: `export const f = (post) => { const el = <p dangerouslySetInnerHTML={post.html} />; return el; };`,
      filename,
      options: [{ trustedSources: ['post.html'] }],
    },
  ],
  invalid: [
    ...handedOn.map((code) => ({ code, filename, errors: [{ messageId: 'elementHandedOn' as const }] })),
    // The element of the issue, returned.
    {
      code: `function f(raw) { const el = <div dangerouslySetInnerHTML={{ __html: '<b>x</b>' }} />; el.props.${RAW} return el; }`,
      filename,
      errors: [{ messageId: 'elementHandedOn' }],
    },
    // A trusted markup object can be written through the element too.
    {
      code: `function f(post, raw) { const el = <p dangerouslySetInnerHTML={post.html} />; el.props.${RAW} return el; }`,
      filename,
      options: [{ trustedSources: ['post.html'] }],
      errors: [{ messageId: 'elementHandedOn' }],
    },
    // Unsafe markup is reported once, as before.
    {
      code: 'function f(raw) { const el = <p dangerouslySetInnerHTML={{ __html: raw }} />; patch(el); return el; }',
      filename,
      errors: [{ messageId: 'unsanitizedHtml' }],
    },
  ],
});

ruleTester.run('no-unescaped-html-response: an element handed on', noUnescapedHtmlResponseRule, {
  valid: unchanged.map((code) => ({ code, filename })),
  invalid: handedOn.map((code) => ({ code, filename, errors: [{ messageId: 'unescapedHtmlResponse' as const }] })),
});
