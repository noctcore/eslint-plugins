import { ruleTester } from '@noctcore/eslint-test-utils';
import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

import { requirePathContainmentRule } from '../../src/rules/require-path-containment';

const TS = 'handler.ts';
const ERR = [{ messageId: 'unguardedPathJoin' as const }];
const FS = [{ messageId: 'unguardedFsPath' as const }];
const HELPER = [{ messageId: 'unguardedFsHelper' as const }];

ruleTester.run('require-path-containment', requirePathContainmentRule, {
  valid: [
    // No request-shaped input.
    { code: `path.join(baseDir, 'static.txt');`, filename: TS },
    // A sanitized local (not a direct `req.*` argument) is not flagged.
    {
      code: `function h(req) { const safe = clean(req.params.file); return path.join(base, safe); }`,
      filename: TS,
    },
    // A `.startsWith` test of the joined value against the base and a separator suppresses.
    {
      code: `function h(req) { const p = path.join(base, req.params.file); if (!p.startsWith(base + path.sep)) throw new Error('bad'); return p; }`,
      filename: TS,
    },
    // A test of a variable derived from the joined value through a path call.
    {
      code: `function h(req) { const p = path.join(base, req.params.file); const n = path.normalize(p); if (!n.startsWith(base + path.sep)) throw new Error('bad'); return n; }`,
      filename: TS,
    },
    // Stored through a wrapping path call.
    {
      code: "import { join, normalize, sep } from 'node:path'; function h(req) { const p = normalize(join(base, req.params.file)); if (!p.startsWith(`${base}${sep}`)) throw new Error('bad'); return p; }",
      filename: TS,
    },
    // `path.relative(base, joined)` refused when it climbs and when it is absolute.
    {
      code: `function h(req) { const p = path.resolve(base, req.params.file); const rel = path.relative(base, p); if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('bad'); return p; }`,
      filename: TS,
    },
    // A configured guard helper that takes the joined value.
    {
      code: `function h(req) { const p = path.join(base, req.params.file); assertInside(base, p); return p; }`,
      filename: TS,
      options: [{ containmentGuards: ['assertInside'] }],
    },
    // The escape-hatch comment convention suppresses.
    {
      code: `function h(req) {\n  // path-containment: base is a fixed constant, req.params.file is validated upstream\n  return path.join(base, req.params.file);\n}`,
      filename: TS,
    },
    // A bare `req` (not a member expression) is not the tracked sink.
    { code: `function h(req) { return path.resolve(base, req); }`, filename: TS },
    // An imported `join` from another module is not the path builder.
    {
      code: `import { join } from 'lodash'; function h(req) { return join(req.query.parts, '/'); }`,
      filename: TS,
    },
    // `resolve` from another module (a DI container) is not the path builder.
    {
      code: `import { resolve } from './container'; function h(req) { return resolve(req.params.token); }`,
      filename: TS,
    },
    // fs sinks: no request input, or a flow cut before the path.
    { code: "import fs from 'node:fs'; function h() { return fs.readFileSync('/srv/files/' + name); }", filename: TS },
    {
      code: "const fs = require('fs'); function h(req) { const id = Number(req.params.id); return fs.readFileSync(`/srv/files/${id}.json`); }",
      filename: TS,
    },
    {
      code: "const fs = require('fs'); const FILES = new Set(['a.json', 'b.json']); function h(req) { const name = String(req.query.file).trim(); if (!FILES.has(name)) { res.status(403).end(); return; } const target = '/srv/files/' + name; fs.unlinkSync(target); }",
      filename: TS,
    },
    {
      code: "const fs = require('fs'); function h(req) { const name = decodeURIComponent(req.query.sort); if (!/^(asc|desc)$/.test(String(name))) return; fs.readFileSync('/srv/files/' + name); }",
      filename: TS,
    },
    {
      code: "const fs = require('fs'); const path = require('path'); function h(req) { const resolved = path.resolve('/srv/files', String(req.query.file)); if (!resolved.startsWith('/srv/files/')) return; const checked = resolved; fs.writeFileSync(checked, 'data'); }",
      filename: TS,
    },
    {
      code: "import { join, sep } from 'node:path'; import { readFile } from 'node:fs/promises'; async function h(req) { const name = req.body.name; const full = join(base, name); if (!full.startsWith(base + sep)) throw new Error('outside'); return readFile(full); }",
      filename: TS,
    },
    {
      code: "const fs = require('fs'); function h(req) { const name = toSafeName(req.query.file); fs.readFileSync('/srv/files/' + name); }",
      filename: TS,
      options: [{ sanitizers: ['toSafeName'] }],
    },
    {
      code: "const fs = require('fs'); function h(req) { // path-containment: name is an id minted by the server\n const name = req.query.file; fs.readFileSync('/srv/files/' + name); }",
      filename: TS,
    },
    // A `readFile` that is not from fs is not a sink.
    { code: "function h(req) { return storage.readFile('/srv/' + req.query.file); }", filename: TS },
    { code: "function h(req) { return readFile('/srv/' + req.query.file); }", filename: TS },
    // A random name plus `extname`, a literal table, and a parsed object schema field.
    {
      code: "const fs = require('fs'); const path = require('path'); function h(req) { const name = crypto.randomUUID() + path.extname(req.file.originalname); fs.writeFileSync('/srv/uploads/' + name, req.file.buffer); }",
      filename: TS,
    },
    {
      code: "const fs = require('fs'); const FILES = { terms: 'terms.md', privacy: 'privacy.md' }; function h(req) { const name = FILES[req.params.id]; fs.unlinkSync('/srv/files/' + name); }",
      filename: TS,
    },
    {
      code: "import { z } from 'zod'; import fs from 'node:fs'; const Body = z.object({ theme: z.string().regex(/^[a-z0-9-]+$/) }); function h(req) { const { theme } = Body.parse(req.body); return fs.readFileSync(`/srv/themes/${theme}.css`); }",
      filename: TS,
    },
    // A request member checked against a handler-local literal list with an early return.
    {
      code: "import { join } from 'node:path'; const BASE = '/srv/templates'; function h(req, res) { const allowed = ['a.html', 'b.html']; if (!allowed.includes(req.params.name)) return res.status(404).end(); return res.sendFile(join(BASE, req.params.name)); }",
      filename: TS,
    },
    {
      code: "import fs from 'node:fs'; import { join } from 'node:path'; const NAMES = new Set(['a.css']); function h(req) { if (!NAMES.has(req.query.name)) { throw new Error('unknown'); } return fs.readFileSync(join('/srv/themes', req.query.name)); }",
      filename: TS,
    },
    // A basename refused as `.` and `..` (or anything starting with `.`) stays in its directory.
    {
      code: "const fs = require('fs'); const path = require('path'); function h(req) { const name = path.basename(String(req.query.file)); if (name === '.' || name === '..') return; return fs.readFileSync('/srv/files/' + name); }",
      filename: TS,
    },
    {
      code: "import { basename, join } from 'node:path'; import { readFileSync } from 'node:fs'; function h(req) { const name = basename(req.query.u as string); if (name.startsWith('.')) throw new Error('hidden'); return readFileSync(join(BASE, name, 'profile.json')); }",
      filename: TS,
    },
    {
      code: "import { basename, join } from 'node:path'; import { rmSync } from 'node:fs'; function h(req) { const name = basename(req.query.u); if (['', '.', '..'].includes(name)) return; rmSync(join(BASE, name), { recursive: true }); }",
      filename: TS,
    },
    {
      code: "import { basename, join } from 'node:path'; import { rmSync } from 'node:fs'; function h(req) { const name = basename(req.query.u); if (name && name !== '..' && name !== '.') { rmSync(join(BASE, name), { recursive: true }); } }",
      filename: TS,
    },
    // A regex that cannot match `.` or `..`.
    {
      code: "const fs = require('fs'); function h(req) { const name = req.query.file; if (!/^[a-z0-9_-][a-z0-9_.-]*$/i.test(name)) return; fs.readFileSync('/srv/files/' + name); }",
      filename: TS,
    },
    // A literal base that ends in a separator, a template with `${sep}`, a `const` base with a separator.
    {
      code: "import { resolve, sep } from 'node:path'; import fs from 'node:fs'; const ROOT = '/srv/app'; function h(req) { const full = resolve(ROOT, req.query.f); if (!full.startsWith(`${ROOT}${sep}`)) return; fs.readFileSync(full); }",
      filename: TS,
    },
    {
      code: "import { resolve } from 'node:path'; import fs from 'node:fs'; const ROOT = '/srv/app/'; function h(req) { const full = resolve(ROOT, req.query.f); if (full.startsWith(ROOT)) { fs.readFileSync(full); } }",
      filename: TS,
    },
    // The relative check inline, and through a `const` boolean.
    {
      code: "import { resolve, relative, isAbsolute } from 'node:path'; import fs from 'node:fs'; function h(req) { const full = resolve(BASE, req.query.f); const rel = relative(BASE, full); const ok = !rel.startsWith('..') && !isAbsolute(rel); if (!ok) return; fs.readFileSync(full); }",
      filename: TS,
    },
    // realpath of the joined path checked against the realpath of the base.
    {
      code: "import fs from 'node:fs'; import path from 'node:path'; async function h(req) { const real = await fs.promises.realpath(DOCS); const file = await fs.promises.realpath(path.join(DOCS, req.params.page)); if (!file.startsWith(real + path.sep)) return; return fs.promises.readFile(file, 'utf8'); }",
      filename: TS,
    },
    // Express's `root` option refuses `..` segments after decoding; a fixed root is safe.
    {
      code: "function h(req, res) { res.sendFile(req.params.file, { root: PUBLIC_DIR }); }",
      filename: TS,
    },
    {
      code: "function h(req, res) { res.download(req.params.file, 'report.pdf', { root: '/srv/reports' }); }",
      filename: TS,
    },
    // A TS wrapper on the path keeps the containment test.
    {
      code: "import { join, sep } from 'node:path'; import { readFileSync } from 'node:fs'; function h(req) { const full = join(BASE, req.query.f as string); if (!full.startsWith(BASE + sep)) return; return readFileSync(full!); }",
      filename: TS,
    },
    // A decoder before the basename and the dot check is fine: the check sees the decoded text.
    {
      code: "import { basename, join } from 'node:path'; import fs from 'node:fs'; function h(req) { const name = basename(decodeURIComponent(req.query.f)); if (name.startsWith('.')) return; fs.readFileSync(join(BASE, name)); }",
      filename: TS,
    },
    // A helper whose path is checked inside it, or called with a checked value.
    {
      code: "import fs from 'node:fs'; import { resolve, sep } from 'node:path'; function load(p) { const full = resolve(BASE, p); if (!full.startsWith(BASE + sep)) throw new Error('outside'); return fs.readFileSync(full); } function h(req) { return load(req.query.f); }",
      filename: TS,
    },
    {
      code: "import fs from 'node:fs'; function load(p) { return fs.readFileSync('/srv/files/' + p); } function h(req) { if (!['a.json', 'b.json'].includes(req.query.f)) return; return load(req.query.f); }",
      filename: TS,
    },
    // A helper called with server values only.
    {
      code: "import fs from 'node:fs'; function load(p) { return fs.readFileSync('/srv/files/' + p); } function h(req) { return load('fixed.json'); }",
      filename: TS,
    },
    // An object parameter whose fields are not request fields.
    {
      code: "import fs from 'node:fs'; function h({ name }) { return fs.readFileSync('/srv/files/' + name); }",
      filename: TS,
    },
    // A member allowlisted and only inspected elsewhere stays allowlisted.
    {
      code: "import { join } from 'node:path'; import fs from 'node:fs'; function h(req, res) { if (!req.params || typeof req.params !== 'object') return; if (!['a.css'].includes(req.params.name)) return res.end(); return fs.readFileSync(join('/srv/themes', req.params.name)); }",
      filename: TS,
    },
    // A deny regex written at the test is a new object each time: `g` keeps no state there.
    {
      code: "import { basename, join } from 'node:path'; import fs from 'node:fs'; function h(req) { const n = basename(String(req.query.f)); if (/^\\.{0,2}$/g.test(n)) return; fs.rmSync(join(BASE, n), { recursive: true }); }",
      filename: TS,
    },
    // `@fastify/static` serves under its registered root, or a fixed root the call passes.
    {
      code: "function h(req, reply) { return reply.sendFile(req.params.file); }",
      filename: TS,
    },
    {
      code: "function h(req, reply) { return reply.sendFile(req.params.file, '/srv/static'); }",
      filename: TS,
    },
    {
      code: "function h(req, reply) { return reply.download(req.params.file, 'report.pdf', { root: '/srv/reports' }); }",
      filename: TS,
    },
    // A fresh sticky regex is anchored at index 0 and matches both dot segments.
    {
      code: "import { basename, join } from 'node:path'; import fs from 'node:fs'; function h(req) { const n = basename(String(req.query.f)); if (/^\\.{0,2}$/y.test(n)) return; fs.rmSync(join(BASE, n), { recursive: true }); }",
      filename: TS,
    },
    // An if that exits when the joined value is outside checks all that follows it, a later use or none.
    {
      code: "import path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (!full.startsWith(BASE + path.sep)) throw new Error('outside');\n}",
      filename: TS,
    },
    // A containment test that decides whether the sink runs, against a base that ends in a separator.
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (!full.startsWith(BASE + path.sep)) throw new Error('outside');\nreturn fs.readFileSync(full);\n}",
      filename: TS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (full.startsWith(BASE + path.sep)) return fs.readFileSync(full);\n}",
      filename: TS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nreturn full.startsWith(BASE + path.sep) && fs.readFileSync(full);\n}",
      filename: TS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nconst rel = path.relative(BASE, full);\nif (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return;\nreturn fs.readFileSync(full);\n}",
      filename: TS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nconst ok = full.startsWith(BASE + path.sep);\nif (!ok) return;\nreturn fs.readFileSync(full);\n}",
      filename: TS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve('/srv/data', req.params.f);\nif (!full.startsWith('/srv/data/')) return;\nreturn fs.readFileSync(full);\n}",
      filename: TS,
    },
    {
      code: "import fs from 'node:fs';\nimport { basename, join } from 'node:path';\nimport { fileURLToPath } from 'node:url';\nfunction h(req, res) {\nconst n = basename(req.query.f);\nif (n === '.' || n === '..') return;\nfs.readFileSync(join('/srv/users', n, 'profile.json'));\n}",
      filename: TS,
    },
    // A root that confines the served file.
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nres.sendFile(req.params.f, { root: BASE });\n}",
      filename: TS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nres.sendFile(req.params.f, { root: '/srv/files' });\n}",
      filename: TS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nres.sendFile(req.params.f, { root: process.env.FILES || '/srv/files' });\n}",
      filename: TS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nres.sendFile(req.params.f, { ...req.body.opts, root: BASE });\n}",
      filename: TS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, reply) {\nreply.sendFile(req.params.f, '/srv/files');\n}",
      filename: TS,
    },
    // `''` refused beside `.` and `..` before a call that acts on a directory; a file read needs only `.` and `..`.
    {
      code: "import fs from 'node:fs';\nimport { basename, join } from 'node:path';\nimport { fileURLToPath } from 'node:url';\nfunction h(req, res) {\nconst n = basename(req.query.f);\nif (n === '' || n === '.' || n === '..') return;\nfs.rmSync(join(BASE, n), { recursive: true });\n}",
      filename: TS,
    },
    {
      code: "import fs from 'node:fs';\nimport { basename, join } from 'node:path';\nimport { fileURLToPath } from 'node:url';\nfunction h(req, res) {\nconst n = basename(req.query.f);\nif (!n || n === '.' || n === '..') return;\nfs.rmSync(join(BASE, n), { recursive: true });\n}",
      filename: TS,
    },
    {
      code: "import fs from 'node:fs';\nimport { basename, join } from 'node:path';\nimport { fileURLToPath } from 'node:url';\nfunction h(req, res) {\nconst n = basename(req.query.f);\nif (n.length === 0 || n === '.' || n === '..') return;\nfs.rmSync(join(BASE, n), { recursive: true });\n}",
      filename: TS,
    },
    {
      code: "import fse from 'fs-extra';\nimport { basename, join } from 'node:path';\nfunction h(req, res) {\nconst n = basename(req.query.f);\nif (n === '.' || n === '..') return;\nfse.readJson(join(BASE, n));\n}",
      filename: TS,
    },
    // A reassigned `let` helper, and a helper whose destructured key that reaches the sink is fixed.
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nlet read = (p) => fs.readFileSync(p);\nread = () => null;\nfunction h(req, res) {\nread(req.query.f);\n}",
      filename: TS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read({ name, mode }) {\n  log(mode);\n  return fs.readFileSync(path.join(BASE, name));\n}\nfunction h(req, res) {\nread({ name: 'a.txt', mode: req.query.m });\n}",
      filename: TS,
    },
    // The checked value's own method, a literal array join, and the global `String` keep the proof.
    {
      code: "import fs from 'node:fs';\nimport { basename, join } from 'node:path';\nimport { fileURLToPath } from 'node:url';\nfunction h(req, res) {\nconst n = basename(req.query.f);\nif (n === '.' || n === '..') return;\nfs.readFileSync(join(BASE, n.toLowerCase()));\n}",
      filename: TS,
    },
    {
      code: "import fs from 'node:fs';\nimport { basename, join } from 'node:path';\nimport { fileURLToPath } from 'node:url';\nfunction h(req, res) {\nconst n = basename(req.query.f);\nif (n === '.' || n === '..') return;\nfs.readFileSync(join(BASE, [n, 'txt'].join('.')));\n}",
      filename: TS,
    },
    {
      code: "import fs from 'node:fs';\nimport { basename, join } from 'node:path';\nimport { fileURLToPath } from 'node:url';\nfunction h(req, res) {\nconst n = basename(req.query.f);\nif (n === '.' || n === '..') return;\nfs.readFileSync(join(BASE, String(n)));\n}",
      filename: TS,
    },
    // The tested path read back through an array, an object or a function that returns its parameter keeps its test.
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (!full.startsWith(BASE + path.sep)) return;\nconst items = [full];\nfs.createReadStream(items[0]).pipe(res);\n}",
      filename: TS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (!full.startsWith(BASE + path.sep)) return;\nconst holder = { value: full };\nfs.createReadStream(holder.value).pipe(res);\n}",
      filename: TS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction forward(value) {\n  return value;\n}\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (!full.startsWith(BASE + path.sep)) return;\nfs.createReadStream(forward(full)).pipe(res);\n}",
      filename: TS,
    },
    // An array literal spread in place keeps argument positions: the path is `dest`, not the data.
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst dest = path.join(BASE, `${randomUUID()}.bin`);\nfs.promises.writeFile(...[dest], Buffer.from(req.body.content, 'base64'));\n}",
      filename: TS,
    },
    // Every refusal reads the same inline relative call.
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (path.relative(BASE, full) === '..' || path.relative(BASE, full).startsWith('..' + path.sep) || path.isAbsolute(path.relative(BASE, full))) return;\nreturn fs.readFileSync(full);\n}",
      filename: TS,
    },
    // Relative calls with the same tokens pair up whatever the spacing between them.
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (path.relative(BASE,full) === '..' || path.relative(BASE, full).startsWith('..' + path.sep) || path.isAbsolute(path.relative(BASE, full))) return;\nreturn fs.readFileSync(full);\n}",
      filename: TS,
    },
    // `full || literal` is the tested path or a fixed one.
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (!full.startsWith(BASE + path.sep)) return;\nreturn fs.readFileSync(full || '/srv/data/x');\n}",
      filename: TS,
    },
    // A root built from a fixed directory still confines.
    {
      code: "import path from 'node:path';\nfunction h(req, res) {\nres.sendFile(req.params.f, { root: path.join(process.cwd(), 'public') });\n}",
      filename: TS,
    },
    // The tested value itself, read through a binding or a holder, still reaches the sink unchanged.
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (!full.startsWith(BASE + path.sep)) return;\nconst holder = { value: full };\nlet p = holder.value;\nfs.readFileSync(p);\n}",
      filename: TS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (!full.startsWith(BASE + path.sep)) return;\nconst same = full;\nreturn fs.readFileSync(same);\n}",
      filename: TS,
    },
  ],
  invalid: [
    // `req.*` straight into path.join with no guard.
    {
      code: `function h(req) { return path.join(baseDir, req.params.file); }`,
      filename: TS,
      errors: ERR,
    },
    // `request.*` into path.resolve.
    {
      code: `function h(request) { return path.resolve(base, request.query.path); }`,
      filename: TS,
      errors: ERR,
    },
    // An arrow handler at module scope.
    {
      code: `const h = (req) => path.join(base, req.body.name);`,
      filename: TS,
      errors: ERR,
    },
    // A configured request-object name.
    {
      code: `function h(ctx) { return path.join(base, ctx.params.x); }`,
      filename: TS,
      options: [{ requestObjects: ['ctx'] }],
      errors: ERR,
    },
    // A renderer-writable settings object configured as a source.
    {
      code: `import { join } from 'node:path'; import { rm } from 'node:fs/promises'; async function clearSprite(settings) { await rm(join(spritesDir, settings.mascotCustomSprite)); }`,
      filename: TS,
      options: [{ requestObjects: ['settings'] }],
      errors: ERR,
    },
    // `join` imported from `node:path`.
    {
      code: `import { join } from 'node:path'; function h(req) { return join(base, req.params.file); }`,
      filename: TS,
      errors: ERR,
    },
    // A renamed import from `path`.
    {
      code: `import { resolve as resolvePath } from 'path'; function h(req) { return resolvePath(base, req.params.file); }`,
      filename: TS,
      errors: ERR,
    },
    // A namespace import under another name.
    {
      code: `import * as nodePath from 'node:path'; function h(req) { return nodePath.join(base, req.params.file); }`,
      filename: TS,
      errors: ERR,
    },
    // A `.startsWith` on some other string is not a test of the joined value.
    {
      code: `function h(req) { const name = req.params.file; if (name.startsWith('.')) throw new Error('hidden'); return path.join(base, req.params.file); }`,
      filename: TS,
      errors: ERR,
    },
    // Normalizing the joined value tests nothing: `normalize` resolves `..` out of the base.
    {
      code: `function h(req) { const p = path.join(base, req.params.file); return path.normalize(p); }`,
      filename: TS,
      errors: ERR,
    },
    // A test of a value read from the joined path (file content) is not containment.
    {
      code: `import { readFileSync } from 'node:fs'; function h(req) { const text = readFileSync(path.join(base, req.params.file), 'utf8'); if (!text.startsWith('#')) throw new Error('bad'); return text; }`,
      filename: TS,
      errors: ERR,
    },
    // A guard helper that is not configured does not count.
    {
      code: `function h(req) { const p = path.join(base, req.params.file); assertInside(base, p); return p; }`,
      filename: TS,
      errors: ERR,
    },
    // fs sinks reached by request input through local data flow.
    {
      code: "const fs = require('fs'); function h(req, res) { const name = String(req.query.file).replace(/\\0/g, ''); res.send(fs.readFileSync('/srv/files/' + name, 'utf8')); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs'; function h(req) { const name = decodeURIComponent(req.query.id); fs.writeFileSync(`/srv/uploads/${name}`, 'data'); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "const fs = require('fs'); function h(req) { const parts = []; for (const token of String(req.body.list).split(',')) { parts.push(token); } const name = parts.join(','); fs.unlinkSync('/srv/files/' + name); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "const fs = require('fs'); function h(req) { let name; try { name = JSON.parse(req.body.payload).value; } catch { name = String(req.body.payload); } fs.writeFileSync('/srv/uploads/' + name, 'x'); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "const fs = require('fs'); function h(req) { const input = req.body?.field || ''; const payload = { get value() { return input; } }; const name = payload.value; fs.readFileSync('/srv/files/' + name); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "const fs = require('fs'); function h(req) { const capture = (v) => () => String(v).trim(); const read = capture(req.query.id); const name = read(); fs.readFileSync('/srv/files/' + name); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "const { promises: fsp } = require('fs'); async function h(req) { const [name] = String(req.headers.authorization).split(','); await fsp.rm('/srv/files/' + name); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "import { createReadStream } from 'node:fs'; function h(req) { return createReadStream('/srv/files/' + req.params.file); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "import * as fs from 'node:fs'; async function h(req) { await fs.promises.readFile('/srv/' + req.query.f); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "const fs = require('fs'); function h(req) { fs.renameSync('/srv/tmp/a', '/srv/files/' + req.body.to); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "function h(req, res) { res.sendFile('/srv/files/' + req.params.file); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "const fs = require('fs'); function h(req) { const name = req.query.file; fs.readFileSync(name); }",
      filename: TS,
      errors: FS,
    },
    // Near misses of the guards.
    {
      code: "const fs = require('fs'); function h(req) { const name = req.query.file; if (!/^[a-z0-9_./-]+$/.test(name)) return; fs.readFileSync('/srv/files/' + name); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "const fs = require('fs'); function h(req) { const name = req.query.file; if (!/[a-z]+/.test(name)) return; fs.readFileSync('/srv/files/' + name); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "const fs = require('fs'); function h(req) { const name = req.query.file; fs.readFileSync('/srv/files/' + name); if (!['a'].includes(name)) return; }",
      filename: TS,
      errors: FS,
    },
    {
      code: "const fs = require('fs'); const path = require('path'); function h(req) { const resolved = path.resolve('/srv/files', String(req.query.file)); fs.readFileSync(resolved); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "const fs = require('fs'); function h(req) { const name = clean(req.query.file); fs.readFileSync('/srv/files/' + name); }",
      filename: TS,
      errors: FS,
    },
    // A direct request argument to a join is reported once, at the join.
    {
      code: "const fs = require('fs'); function h(req) { fs.readFileSync(path.join(base, req.params.file)); }",
      filename: TS,
      errors: ERR,
    },
    // A table holding request data, and a schema field that is not confined.
    {
      code: "const fs = require('fs'); function h(req) { const FILES = { mine: req.body.name }; fs.unlinkSync('/srv/files/' + FILES[req.params.id]); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "import { z } from 'zod'; import fs from 'node:fs'; const Body = z.object({ theme: z.string() }); function h(req) { const { theme } = Body.parse(req.body); return fs.readFileSync(`/srv/themes/${theme}.css`); }",
      filename: TS,
      errors: FS,
    },
    // Near misses: no early return, a list that is mutated, the member written after the check, another member checked, a regex.
    {
      code: "import { join } from 'node:path'; function h(req, res) { const allowed = ['a.html']; if (!allowed.includes(req.params.name)) res.status(404); return join('/srv', req.params.name); }",
      filename: TS,
      errors: ERR,
    },
    {
      code: "import { join } from 'node:path'; function h(req, res) { const allowed = ['a.html']; allowed.push(req.query.extra); if (!allowed.includes(req.params.name)) return res.end(); return join('/srv', req.params.name); }",
      filename: TS,
      errors: ERR,
    },
    {
      code: "import { join } from 'node:path'; function h(req, res) { const allowed = ['a.html']; if (!allowed.includes(req.params.name)) return res.end(); req.params.name = req.query.other; return join('/srv', req.params.name); }",
      filename: TS,
      errors: ERR,
    },
    {
      code: "import { join } from 'node:path'; function h(req, res) { const allowed = ['a.html']; if (!allowed.includes(req.params.name)) return res.end(); Object.assign(req.params, req.query); return join('/srv', req.params.name); }",
      filename: TS,
      errors: ERR,
    },
    {
      code: "import { join } from 'node:path'; function h(req, res) { const allowed = ['a.html']; if (!allowed.includes(req.params.other)) return res.end(); return join('/srv', req.params.name); }",
      filename: TS,
      errors: ERR,
    },
    {
      code: "import { join } from 'node:path'; function h(req, res) { if (!/^[a-z.]+$/.test(req.params.name)) return res.end(); return join('/srv', req.params.name); }",
      filename: TS,
      errors: ERR,
    },
    // `startsWith(base)` without a separator admits `/srv/app-evil` for `/srv/app`.
    {
      code: `function h(req) { const p = path.join(base, req.params.file); if (!p.startsWith(base)) throw new Error('bad'); return p; }`,
      filename: TS,
      errors: ERR,
    },
    {
      code: `import { join, normalize } from 'node:path'; function h(req) { const p = normalize(join(base, req.params.file)); if (!p.startsWith(base)) throw new Error('bad'); return p; }`,
      filename: TS,
      errors: ERR,
    },
    // A relative check without `isAbsolute` misses an absolute result on Windows (another drive).
    {
      code: `function h(req) { const p = path.resolve(base, req.params.file); const rel = path.relative(base, p); if (rel.startsWith('..')) throw new Error('bad'); return p; }`,
      filename: TS,
      errors: ERR,
    },
    // A bare `basename` is not containment: `basename('..')` is `'..'`.
    {
      code: "const fs = require('fs'); const path = require('path'); function h(req) { const name = String(req.query.file); return fs.readFileSync('/srv/files/' + path.basename(name)); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "import { basename } from 'node:path'; import { readFile } from 'node:fs/promises'; async function h(req) { return readFile(`/srv/files/${basename(req.query.file)}`); }",
      filename: TS,
      errors: FS,
    },
    // A regex that admits `..` is not a path segment proof.
    {
      code: "const fs = require('fs'); function h(req) { const name = req.query.file; if (!/^[a-z0-9_.-]+$/i.test(name)) return; fs.readFileSync('/srv/files/' + name); }",
      filename: TS,
      errors: FS,
    },
    // The probes from the review: a bare basename lets `..` through.
    {
      code: "import { basename, join } from 'node:path'; import { readFileSync } from 'node:fs'; function h(req) { return readFileSync(join(BASE, basename(req.query.u), 'profile.json')); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "import { basename, join } from 'node:path'; import { rmSync } from 'node:fs'; function h(req) { rmSync(join(BASE, basename(req.query.u)), { recursive: true }); }",
      filename: TS,
      errors: FS,
    },
    // A check that refuses only `.`, or runs after the sink, or on another value.
    {
      code: "import { basename, join } from 'node:path'; import { rmSync } from 'node:fs'; function h(req) { const name = basename(req.query.u); if (name === '.') return; rmSync(join(BASE, name), { recursive: true }); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "import { basename, join } from 'node:path'; import { rmSync } from 'node:fs'; function h(req) { const name = basename(req.query.u); rmSync(join(BASE, name), { recursive: true }); if (name === '..') return; }",
      filename: TS,
      errors: FS,
    },
    {
      code: "import { basename, join } from 'node:path'; import { rmSync } from 'node:fs'; function h(req) { let name = basename(req.query.u); if (name === '..') return; name = req.query.v; rmSync(join(BASE, name)); }",
      filename: TS,
      errors: FS,
    },
    // A dot check on a basename, then a decode: `%2e%2e` passes and decodes to `..`.
    {
      code: "import { basename, join } from 'node:path'; import fs from 'node:fs'; function h(req) { const name = basename(req.query.f); if (name === '..' || name === '.') return; fs.readFileSync(join(BASE, decodeURIComponent(name))); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs'; function h(req) { const name = req.query.f; if (!/^[\\w%-][\\w.%-]*$/.test(name)) return; fs.readFileSync('/srv/files/' + decodeURIComponent(name)); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs'; function h(req) { const name = req.query.f; if (!/^[\\w-][\\w.-]*$/.test(name)) return; fs.readFileSync('/srv/files/' + Buffer.from(name, 'base64').toString()); }",
      filename: TS,
      errors: FS,
    },
    // A string method can turn checked text into `..`.
    {
      code: "import fs from 'node:fs'; function h(req) { const name = req.query.f; if (!/^[\\w-][\\w.-]*$/.test(name)) return; fs.rmSync('/srv/files/' + name.slice(1), { recursive: true }); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs'; function h(req) { const name = req.query.f; if (!/^[\\w-][\\w-]*$/.test(name)) return; fs.rmSync('/srv/files/' + name.replace(/_/g, '.'), { recursive: true }); }",
      filename: TS,
      errors: FS,
    },
    // `resolve` with an absolute segment ignores the base; a test that does not dominate the sink.
    {
      code: "import { resolve, sep } from 'node:path'; import fs from 'node:fs'; function h(req) { const full = resolve(BASE, req.query.f); fs.readFileSync(full); if (!full.startsWith(BASE + sep)) return; }",
      filename: TS,
      errors: FS,
    },
    {
      code: "import { resolve, sep } from 'node:path'; import fs from 'node:fs'; function h(req) { const full = resolve(BASE, req.query.f); if (full.startsWith(BASE + sep)) log('inside'); fs.readFileSync(full); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "import { resolve, sep } from 'node:path'; import fs from 'node:fs'; function h(req) { const full = resolve(BASE, req.query.f); full.startsWith(BASE + sep); fs.readFileSync(full); }",
      filename: TS,
      errors: FS,
    },
    // `startsWith(base)` without a separator: the request value moved into a
    // `const` is the join's argument, reported at the join as when written there.
    {
      code: "import { resolve } from 'node:path'; import fs from 'node:fs'; function h(req) { const name = req.query.f; const full = resolve('/srv/app', name); if (!full.startsWith('/srv/app')) return; fs.readFileSync(full); }",
      filename: TS,
      errors: ERR,
    },
    // A test on the first segment does not cover a second request segment joined after it.
    {
      code: "import { resolve, join, sep } from 'node:path'; import fs from 'node:fs'; function h(req) { const dir = resolve(BASE, String(req.params.d)); if (!dir.startsWith(BASE + sep)) return; const file = join(dir, String(req.query.f)); fs.readFileSync(file); }",
      filename: TS,
      errors: FS,
    },
    // A reassigned resolved path is not the tested one.
    {
      code: "import { resolve, sep } from 'node:path'; import fs from 'node:fs'; function h(req) { let full = resolve(BASE, String(req.query.f)); if (!full.startsWith(BASE + sep)) return; full = String(req.query.g); fs.readFileSync(full); }",
      filename: TS,
      errors: FS,
    },
    // `relative` refused only for `..`, or only for absolute.
    {
      code: "import { resolve, relative, isAbsolute } from 'node:path'; import fs from 'node:fs'; function h(req) { const full = resolve(BASE, String(req.query.f)); const rel = relative(BASE, full); if (isAbsolute(rel)) return; fs.readFileSync(full); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "import { resolve, relative } from 'node:path'; import fs from 'node:fs'; function h(req) { const full = resolve(BASE, String(req.query.f)); if (relative(BASE, full).startsWith('..')) return; fs.readFileSync(full); }",
      filename: TS,
      errors: FS,
    },
    // `normalize` keeps a leading `..`.
    {
      code: "import { normalize } from 'node:path'; import fs from 'node:fs'; function h(req) { fs.readFileSync('/srv/files/' + normalize(req.query.f)); }",
      filename: TS,
      errors: FS,
    },
    // `path.posix.basename` does not strip `\\` and is not a sanitizer.
    {
      code: "import path from 'node:path'; import fs from 'node:fs'; function h(req) { const name = path.posix.basename(req.query.f); if (name.startsWith('.')) return; fs.readFileSync(path.join(BASE, name)); }",
      filename: TS,
      errors: FS,
    },
    // New sinks: existsSync, watch, statfs, glob.
    {
      code: "import { existsSync } from 'node:fs'; function h(req) { return existsSync('/srv/files/' + req.query.f); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs'; function h(req) { fs.watch('/srv/files/' + req.query.f, () => {}); }",
      filename: TS,
      errors: FS,
    },
    // Dynamic import, awaited and destructured, inside the handler; `require` inline; aliases.
    {
      code: "async function h(req) { const fs = await import('node:fs'); fs.readFileSync('/srv/files/' + req.query.f); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "async function h(req) { const { readFile } = await import('fs'); await readFile('/srv/files/' + req.query.f); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "async function h(req) { const { promises } = await import('node:fs'); await promises.rm('/srv/files/' + req.query.f); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "function h(req) { require('fs').readFileSync('/srv/files/' + req.query.f); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "const { readFile } = require('fs').promises; async function h(req) { await readFile('/srv/files/' + req.query.f); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "import * as nodeFs from 'node:fs'; const p = nodeFs.promises; const { unlink } = p; async function h(req) { await unlink('/srv/files/' + req.query.f); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs = require('fs'); function h(req) { fs.readFileSync('/srv/files/' + req.query.f); }",
      filename: TS,
      errors: FS,
    },
    // TS wrappers and a computed key on the callee.
    {
      code: "import fs from 'node:fs'; function h(req) { (fs as any).readFileSync('/srv/files/' + req.query.f); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs'; function h(req) { fs['readFileSync']('/srv/files/' + (req.query.f satisfies unknown)); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "import { join } from 'node:path'; function h(req) { return join(BASE, req.query.f as string); }",
      filename: TS,
      errors: ERR,
    },
    {
      code: "import { join } from 'node:path'; function h(req) { return join(BASE, req.query?.f!); }",
      filename: TS,
      errors: ERR,
    },
    // Express without `root`, and a root taken from the request.
    {
      code: "function h(req, res) { res.sendFile(req.params.file, { maxAge: 0 }); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "function h(req, res) { res.sendFile('index.html', { root: req.query.dir }); }",
      filename: TS,
      errors: FS,
    },
    // A local helper that forwards its parameter to an fs sink.
    {
      code: "import fs from 'node:fs'; function load(p) { return fs.readFileSync('/srv/files/' + p); } function h(req) { return load(req.query.f); }",
      filename: TS,
      errors: [{ messageId: 'unguardedFsHelper' as const }],
    },
    {
      code: "import { rm } from 'node:fs/promises'; import { join } from 'node:path'; const remove = async (dir, name) => { await rm(join(dir, name), { recursive: true }); }; async function h(req) { const { name } = req.body; await remove('/srv/files', name); }",
      filename: TS,
      errors: [{ messageId: 'unguardedFsHelper' as const }],
    },
    // Destructured handler parameters.
    {
      code: "import { readFile } from 'node:fs/promises'; const h = async ({ query }) => readFile('/srv/files/' + query.f);",
      filename: TS,
      errors: FS,
    },
    {
      code: "import { readFile } from 'node:fs/promises'; const h = async ({ params: { f } }, res) => res.send(await readFile('/srv/files/' + f));",
      filename: TS,
      errors: FS,
    },
    {
      code: "import { readFile } from 'node:fs/promises'; async function h({ body: { name: n } = {} }) { return readFile('/srv/files/' + n); }",
      filename: TS,
      errors: FS,
    },
    // A request object destructured in the body.
    {
      code: "import fs from 'node:fs'; function h(req) { const { query } = req; fs.readFileSync('/srv/files/' + query.f); }",
      filename: TS,
      errors: FS,
    },
    // An allowlisted member changed through an alias, a computed key, a type wrapper, or a call.
    {
      code: "import { join } from 'node:path'; function h(req, res) { const allowed = ['a.html']; if (!allowed.includes(req.params.name)) return res.end(); const p = req.params; p.name = req.query.other; return join('/srv', req.params.name); }",
      filename: TS,
      errors: ERR,
    },
    {
      code: "import { join } from 'node:path'; function h(req, res, key) { const allowed = ['a.html']; if (!allowed.includes(req.params.name)) return res.end(); req.params[key] = req.query.other; return join('/srv', req.params.name); }",
      filename: TS,
      errors: ERR,
    },
    {
      code: "import { join } from 'node:path'; function h(req, res) { const allowed = ['a.html']; if (!allowed.includes(req.params.name)) return res.end(); (req.params as any).name = req.query.other; return join('/srv', req.params.name); }",
      filename: TS,
      errors: ERR,
    },
    {
      code: "import { join } from 'node:path'; function h(req, res) { const allowed = ['a.html']; if (!allowed.includes(req.params.name)) return res.end(); mutate(req); return join('/srv', req.params.name); }",
      filename: TS,
      errors: ERR,
    },
    {
      code: "import { join } from 'node:path'; function h(req, res) { const allowed = ['a.html']; if (!allowed.includes(req.params.name)) return res.end(); const { params } = req; params.name = '..'; return join('/srv', req.params.name); }",
      filename: TS,
      errors: ERR,
    },
    // A dot check on a file name does not carry over to its stem: `'...'` passes and its stem is `..`.
    {
      code: "import fs from 'node:fs'; import path from 'node:path'; function h(req, res) {\n  const file = path.basename(req.file.originalname);\n  if (file === '.' || file === '..') return res.status(400).end();\n  const { name } = path.parse(file);\n  fs.rmSync(path.join(B, name), { recursive: true });\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs'; import { basename, extname, join } from 'node:path'; function h(req) {\n  const file = basename(String(req.query.f));\n  if (file === '.' || file === '..') return;\n  fs.readFileSync(join(B, basename(file, extname(file)), 'meta.json'));\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs'; import { basename, join } from 'node:path'; function h(req) { const file = basename(String(req.query.f)); if (file === '.' || file === '..') return; fs.rmSync(join(B, basename(file, '.')), { recursive: true }); }",
      filename: TS,
      errors: FS,
    },
    // Any other call or a member read on the checked value: `_.trim`, `new URL`, `path.parse(...).name`.
    {
      code: "import fs from 'node:fs'; import { basename, join } from 'node:path'; import _ from 'lodash'; function h(req) { const n = basename(String(req.query.f)); if (n === '.' || n === '..') return; fs.rmSync(join(B, _.trim(n)), { recursive: true }); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs'; import { basename } from 'node:path'; function h(req) { const n = basename(String(req.query.f)); if (n === '.' || n === '..') return; fs.rmSync(new URL(n, 'file:///srv/files/'), { recursive: true }); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs'; import path from 'node:path'; function h(req) { const n = req.query.f; if (!/^[\\w-][\\w.-]*$/.test(n)) return; fs.rmSync(path.join(B, path.parse(n).name), { recursive: true }); }",
      filename: TS,
      errors: FS,
    },
    // A shared `g` or `y` deny regex keeps `lastIndex`: `DOTS.test('..')` alternates.
    {
      code: "import { basename, join } from 'node:path'; import fs from 'node:fs'; const DOTS = /^\\.{1,2}$/g; function h(req) { const n = basename(String(req.query.f)); if (DOTS.test(n)) return; fs.rmSync(join(BASE, n), { recursive: true }); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "import { basename, join } from 'node:path'; import fs from 'node:fs'; const DOTS = /^\\.{1,2}$/y; function h(req) { const n = basename(String(req.query.f)); if (DOTS.test(n)) return; fs.rmSync(join(BASE, n), { recursive: true }); }",
      filename: TS,
      errors: FS,
    },
    // A Fastify root the call takes from the request.
    {
      code: "function h(req, reply) { return reply.sendFile('index.html', req.query.dir); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "function h(req, reply) { return reply.sendFile('index.html', { root: req.query.dir }); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "function h(req, reply) { return reply.download('a.pdf', { root: req.query.dir }); }",
      filename: TS,
      errors: FS,
    },
    // A fresh sticky regex is anchored at index 0: `/\.$/y.test('..')` is false.
    {
      code: "import { basename, join } from 'node:path'; import fs from 'node:fs'; function h(req) {\n  const n = basename(String(req.query.f));\n  if (/\\.$/y.test(n)) return;\n  fs.rmSync(join(B, n), { recursive: true });\n}",
      filename: TS,
      errors: FS,
    },
    // A containment test counts only when its result decides whether the sink runs: one ignored, one that guards
    // another statement, or one in a nested function reports at the fs call.
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nfull.startsWith(BASE + path.sep);\nreturn fs.readFileSync(full);\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (full.startsWith(BASE + path.sep)) log('inside');\nreturn fs.readFileSync(full);\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nconst check = () => {\n  if (!full.startsWith(BASE + path.sep)) throw new Error('outside');\n};\nreturn fs.readFileSync(full);\n}",
      filename: TS,
      errors: FS,
    },
    // With no later use, an if that does not exit or one in a nested function checks nothing: the join reports.
    {
      code: "import path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (!full.startsWith(BASE + path.sep)) log('outside');\n}",
      filename: TS,
      errors: ERR,
    },
    {
      code: "import path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nconst check = () => {\n  if (!full.startsWith(BASE + path.sep)) throw new Error('outside');\n};\n}",
      filename: TS,
      errors: ERR,
    },
    // A test that is not a containment test reports at the resolve: a base with no trailing separator, a relative
    // result not refused both when it climbs and when it is absolute, or one taken against '/' or the working directory.
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nfull.startsWith(BASE);\nreturn fs.readFileSync(full);\n}",
      filename: TS,
      errors: ERR,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nconst ok = full.startsWith('/srv/data');\nif (!ok) throw new Error('outside');\nreturn fs.readFileSync(full);\n}",
      filename: TS,
      errors: ERR,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (full.startsWith(BASE)) return fs.readFileSync(full);\n}",
      filename: TS,
      errors: ERR,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (!full.startsWith(BASE)) throw new Error('outside');\nreturn fs.readFileSync(full);\n}",
      filename: TS,
      errors: ERR,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\npath.relative(BASE, full);\nreturn fs.readFileSync(full);\n}",
      filename: TS,
      errors: ERR,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nconst rel = path.relative(BASE, full);\nif (rel === '') return;\nreturn fs.readFileSync(full);\n}",
      filename: TS,
      errors: ERR,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nconst rel = path.relative(BASE, full);\nif (rel === '..' || rel.startsWith('..' + path.sep)) return;\nreturn fs.readFileSync(full);\n}",
      filename: TS,
      errors: ERR,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nconst rel = path.relative('/', full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nreturn fs.readFileSync(full);\n}",
      filename: TS,
      errors: ERR,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nconst rel = path.relative(process.cwd(), full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nreturn fs.readFileSync(full);\n}",
      filename: TS,
      errors: ERR,
    },
    // The same for a join whose result is not passed to an fs call.
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.join(BASE, req.params.f);\nfull.startsWith(BASE + path.sep);\nreturn full;\n}",
      filename: TS,
      errors: ERR,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.join(BASE, req.params.f);\nif (full.startsWith(BASE + path.sep)) log('inside');\nreturn full;\n}",
      filename: TS,
      errors: ERR,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.join(BASE, req.params.f);\nconst check = () => full.startsWith(BASE + path.sep);\nreturn full;\n}",
      filename: TS,
      errors: ERR,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.join(BASE, req.params.f);\nif (!full.startsWith(BASE)) throw new Error('outside');\nreturn full;\n}",
      filename: TS,
      errors: ERR,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.join(BASE, req.params.f);\nconst rel = path.relative(process.cwd(), full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('outside');\nreturn full;\n}",
      filename: TS,
      errors: ERR,
    },
    // URL parsing and `fileURLToPath` decode `%2e%2e` after the dot check.
    {
      code: "import fs from 'node:fs';\nimport { basename, join } from 'node:path';\nimport { fileURLToPath } from 'node:url';\nfunction h(req, res) {\nconst n = basename(req.query.f);\nif (n === '.' || n === '..') return;\nfs.readFileSync(new URL(`./users/${n}/profile.json`, import.meta.url));\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs';\nimport { basename, join } from 'node:path';\nimport { fileURLToPath } from 'node:url';\nfunction h(req, res) {\nconst n = basename(req.query.f);\nif (n === '.' || n === '..') return;\nfs.readFileSync(fileURLToPath(`file:///srv/users/${n}/profile.json`));\n}",
      filename: TS,
      errors: FS,
    },
    // A root that confines nothing: `'/'`, `''`, an environment value that may be unset or empty, or one a later
    // spread may replace.
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nres.sendFile(req.params.f, { root: '/' });\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nres.sendFile(req.params.f, { root: '' });\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nres.sendFile(req.params.f, { root: process.env.FILES });\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nres.sendFile(req.params.f, { root: process.env.FILES ?? '/srv/files' });\n}",
      filename: TS,
      errors: FS,
    },
    // A root that may fall back to request input is still checked, once per call.
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nres.sendFile('a.txt', { root: process.env.FILES ?? req.query.dir });\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nres.sendFile(req.params.f, { root: process.env.FILES ?? req.query.dir });\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nres.sendFile(req.params.f, { root: BASE, ...req.body.opts });\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nres.download(req.params.f, 'report.pdf', { root: '/' });\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, reply) {\nreply.sendFile(req.params.f, '/');\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, reply) {\nreply.sendFile('a.txt', { ...req.query });\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, reply) {\nreply.sendFile('a.txt', { root: BASE, ...req.body });\n}",
      filename: TS,
      errors: FS,
    },
    // A call that acts on a directory also needs `''` refused: `basename('/')` is `''`, and `join(BASE, '')` is BASE.
    {
      code: "import fs from 'node:fs';\nimport { basename, join } from 'node:path';\nimport { fileURLToPath } from 'node:url';\nfunction h(req, res) {\nconst n = basename(req.query.f);\nif (n === '.' || n === '..') return;\nfs.rmSync(join(BASE, n), { recursive: true });\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import { basename, join } from 'node:path'; import { rmSync } from 'node:fs'; function h(req) { const name = basename(req.query.u); if (['.', '..'].includes(name)) return; rmSync(join(BASE, name), { recursive: true }); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "import { basename, join } from 'node:path'; import { rmSync } from 'node:fs'; function h(req) { const name = basename(req.query.u); if (name !== '..' && name !== '.') { rmSync(join(BASE, name), { recursive: true }); } }",
      filename: TS,
      errors: FS,
    },
    {
      code: "import { basename, join } from 'node:path'; import fs from 'node:fs'; function h(req) { const n = basename(String(req.query.f)); if (/^\\.{1,2}$/g.test(n)) return; fs.rmSync(join(BASE, n), { recursive: true }); }",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fse from 'fs-extra';\nimport { basename, join } from 'node:path';\nfunction h(req, res) {\nconst n = basename(req.query.f);\nif (n === '.' || n === '..') return;\nfse.emptyDir(join(BASE, n));\n}",
      filename: TS,
      errors: FS,
    },
    // fs-extra, and a nested destructure of `promises`.
    {
      code: "import fse from 'fs-extra';\nfunction h(req, res) {\nfse.readFile(req.query.f);\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fse from 'fs-extra';\nfunction h(req, res) {\nfse.remove(req.query.f);\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import { outputFile } from 'fs-extra';\nfunction h(req, res) {\noutputFile(req.query.f, 'x');\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "const fse = require('fs-extra');\nfunction h(req, res) {\nfse.copySync(req.query.f, '/tmp/x');\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "const { promises: { readFile } } = require('fs');\nfunction h(req, res) {\nreadFile(req.query.f);\n}",
      filename: TS,
      errors: FS,
    },
    // A helper with a destructured parameter, or held in a `let` that is never reassigned.
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read({ name }) {\n  return fs.readFileSync(path.join(BASE, name));\n}\nfunction h(req, res) {\nread({ name: req.query.f });\n}",
      filename: TS,
      errors: HELPER,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read({ opts: { name } }) {\n  return fs.readFileSync(path.join(BASE, name));\n}\nfunction h(req, res) {\nread({ opts: { name: req.query.f } });\n}",
      filename: TS,
      errors: HELPER,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read([name]) {\n  return fs.readFileSync(path.join(BASE, name));\n}\nfunction h(req, res) {\nread([req.query.f]);\n}",
      filename: TS,
      errors: HELPER,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nconst read = ({ name } = {}) => fs.readFileSync(path.join(BASE, name));\nfunction h(req, res) {\nread({ name: req.query.f });\n}",
      filename: TS,
      errors: HELPER,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read({ name }) {\n  return fs.readFileSync(path.join(BASE, name));\n}\nfunction h(req, res) {\nread(req.query);\n}",
      filename: TS,
      errors: HELPER,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nlet read = (p) => fs.readFileSync(p);\nfunction h(req, res) {\nread(req.query.f);\n}",
      filename: TS,
      errors: HELPER,
    },
    {
      code: "import fs from 'node:fs';\nimport { basename, join } from 'node:path';\nimport { fileURLToPath } from 'node:url';\nlet remove = (n) => fs.rmSync(join(BASE, n), { recursive: true });\nfunction h(req, res) {\nconst n = basename(req.query.f);\nif (n === '.' || n === '..') return;\nremove(n);\n}",
      filename: TS,
      errors: HELPER,
    },
    // A method keeps the proof only on the checked value or a literal: not `qs.join(n)`, `lib.concat(n)` or
    // `x.toString(n)`, and a local `String` is not the global one.
    {
      code: "import fs from 'node:fs';\nimport { basename, join } from 'node:path';\nimport { fileURLToPath } from 'node:url';\nfunction h(req, res) {\nconst n = basename(req.query.f);\nif (n === '.' || n === '..') return;\nfs.readFileSync(join(BASE, qs.join(n)));\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs';\nimport { basename, join } from 'node:path';\nimport { fileURLToPath } from 'node:url';\nfunction h(req, res) {\nconst n = basename(req.query.f);\nif (n === '.' || n === '..') return;\nfs.readFileSync(join(BASE, lib.concat(n)));\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs';\nimport { basename, join } from 'node:path';\nimport { fileURLToPath } from 'node:url';\nfunction h(req, res) {\nconst n = basename(req.query.f);\nif (n === '.' || n === '..') return;\nfs.readFileSync(join(BASE, x.toString(n)));\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs';\nimport { basename, join } from 'node:path';\nimport { fileURLToPath } from 'node:url';\nconst String = (x) => decodeURIComponent(x);\nfunction h(req, res) {\nconst n = basename(req.query.f);\nif (n === '.' || n === '..') return;\nfs.readFileSync(join(BASE, String(n)));\n}",
      filename: TS,
      errors: FS,
    },
    // A decoder or a function that may change the text loses the test; a spread path is still a path.
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (!full.startsWith(BASE + path.sep)) return;\nfs.readFileSync(decodeURIComponent(full));\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction pick(value) {\n  log(value);\n  return value;\n}\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (!full.startsWith(BASE + path.sep)) return;\nfs.readFileSync(pick(full));\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nfs.readFile(...[req.query.f], cb);\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst args = [req.query.f];\nfs.readFile(...args, cb);\n}",
      filename: TS,
      errors: FS,
    },
    // A path built from the tested value after the test is a new path the test says nothing about.
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (!full.startsWith(BASE + path.sep)) return;\nfs.readdirSync(path.join(full, '..', '..'));\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (!full.startsWith(BASE + path.sep)) return;\nfs.rmSync(path.resolve(full, '..'), { recursive: true });\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (!full.startsWith(BASE + path.sep)) return;\nfs.readdirSync(full + '/..');\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (!full.startsWith(BASE + path.sep)) return;\nfs.readdirSync(`${full}/../..`);\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (!full.startsWith(BASE + path.sep)) return;\nfs.readFileSync(path.join(full, 'index.html'));\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (!full.startsWith(BASE + path.sep)) return;\nfs.readdirSync([full, '..'].join('/'));\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (!full.startsWith(BASE + path.sep)) return;\nconst holder = { value: full };\nlet p = holder.value;\np += '/..';\nfs.readdirSync(p);\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (!full.startsWith(BASE + path.sep)) return;\nconst holder = { value: full };\nlet p = holder.value;\np = path.join(p, '..');\nfs.readdirSync(p);\n}",
      filename: TS,
      errors: FS,
    },
    // An identity function reassigned later, or one whose default parameter rewrites the returned one, may change the value.
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction fwd(v) {\n  return v;\n}\nfwd = (v) => decodeURIComponent(v);\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (!full.startsWith(BASE + path.sep)) return;\nfs.createReadStream(fwd(full)).pipe(res);\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction fwd(v, w = (v = decodeURIComponent(v))) {\n  return v;\n}\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (!full.startsWith(BASE + path.sep)) return;\nfs.createReadStream(fwd(full)).pipe(res);\n}",
      filename: TS,
      errors: FS,
    },
    // Past a spread of unknown length, every later argument may be a path.
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst args = [];\nfs.readFileSync(...args, req.query.f);\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst a = ['/tmp/x'];\nfs.copyFileSync(...a, req.query.f);\n}",
      filename: TS,
      errors: FS,
    },
    // Refusals of two different relative calls do not pair up: `relative(BASE + '/sub', full) === '..'` lets BASE's parent through.
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (path.relative(BASE + '/sub', full) === '..' || path.relative(BASE, full).startsWith('..' + path.sep) || path.isAbsolute(path.relative(BASE, full))) return;\nreturn fs.readFileSync(full);\n}",
      filename: TS,
      errors: ERR,
    },
    // The working directory confines nothing as a root, like a base.
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nres.sendFile(req.params.f, { root: '.' });\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nres.sendFile(req.params.f, { root: process.cwd() });\n}",
      filename: TS,
      errors: FS,
    },
    // A later key with the same name, computed or not, replaces the root.
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nres.sendFile('a.txt', { root: '/srv', [`root`]: req.query.r });\n}",
      filename: TS,
      errors: FS,
    },
    // A relative call pairs with another only when both read the same base: not when the base binding is
    // written in between (in the test or in a call it makes), is a member read or a getter, or differs inside a string.
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nlet b = BASE + '/sub';\nif (path.relative(b, full) === '..' || (b = BASE) === '' || path.relative(b, full).startsWith('..' + path.sep) || path.isAbsolute(path.relative(b, full))) return;\nreturn fs.readFileSync(full);\n}",
      filename: TS,
      errors: ERR,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nlet b = BASE + '/sub';\nconst set = () => { b = BASE; return false; };\nif (path.relative(b, full) === '..' || set() || path.relative(b, full).startsWith('..' + path.sep) || path.isAbsolute(path.relative(b, full))) return;\nreturn fs.readFileSync(full);\n}",
      filename: TS,
      errors: ERR,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nconst o = { b: BASE };\nif (path.relative(o.b, full) === '..' || path.relative(o.b, full).startsWith('..' + path.sep) || path.isAbsolute(path.relative(o.b, full))) return;\nreturn fs.readFileSync(full);\n}",
      filename: TS,
      errors: ERR,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nlet n = 0;\nconst o = { get b() { n += 1; return n === 1 ? BASE + '/sub' : BASE; } };\nif (path.relative(o.b, full) === '..' || path.relative(o.b, full).startsWith('..' + path.sep) || path.isAbsolute(path.relative(o.b, full))) return;\nreturn fs.readFileSync(full);\n}",
      filename: TS,
      errors: ERR,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction h(req, res) {\nconst full = path.resolve(BASE, req.params.f);\nif (path.relative('/srv/data/s ub', full) === '..' || path.relative('/srv/data/sub', full).startsWith('..' + path.sep) || path.isAbsolute(path.relative('/srv/data/sub', full))) return;\nreturn fs.readFileSync(full);\n}",
      filename: TS,
      errors: ERR,
    },
    // A root that normalises to the working directory or `/` confines nothing.
    {
      code: "import path from 'node:path';\nfunction h(req, res) {\nres.sendFile(req.params.f, { root: './/' });\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import path from 'node:path';\nfunction h(req, res) {\nres.sendFile(req.params.f, { root: '/.' });\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import path from 'node:path';\nfunction h(req, res) {\nres.sendFile(req.params.f, { root: path.resolve('.') });\n}",
      filename: TS,
      errors: FS,
    },
    {
      code: "import path from 'node:path';\nfunction h(req, res) {\nres.sendFile(req.params.f, { root: path.join(process.cwd()) });\n}",
      filename: TS,
      errors: FS,
    },
  ],
});

// One fs table for the three plugins (`@noctcore/eslint-utils`): Electron's `original-fs` and the disposable temp dir.
ruleTester.run('require-path-containment (shared fs table)', requirePathContainmentRule, {
  valid: [
    // A module that is not an fs module is not read.
    { code: "import ofs from 'graceful-fs';\napp.get('/f', (req, res) => { ofs.readFileSync(req.query.p); });" },
    // A function that takes a file descriptor is not a path sink.
    { code: "import ofs from 'original-fs';\napp.get('/f', (req, res) => { ofs.fstatSync(req.query.fd); ofs.closeSync(req.query.fd); });" },
    // Contained before the call, like any fs module.
    {
      code: "import ofs from 'original-fs';\nimport path from 'node:path';\napp.get('/f', (req, res) => {\n  const full = path.resolve(BASE, req.query.p);\n  if (!full.startsWith(BASE + path.sep)) return res.end();\n  res.send(ofs.readFileSync(full));\n});",
    },
  ],
  invalid: [
    {
      code: "import ofs from 'original-fs';\napp.get('/f', (req, res) => { res.send(ofs.readFileSync(req.query.p)); });",
      errors: [{ messageId: 'unguardedFsPath', data: { source: 'req.query.p', method: 'readFileSync' } }],
    },
    {
      code: "const { promises: ofsp, rmSync } = require('original-fs');\napp.get('/f', async (req, res) => { await ofsp.unlink(req.query.p); rmSync(req.body.dir); });",
      errors: [
        { messageId: 'unguardedFsPath', data: { source: 'req.query.p', method: 'unlink' } },
        { messageId: 'unguardedFsPath', data: { source: 'req.body.dir', method: 'rmSync' } },
      ],
    },
    {
      code: "import { copyFile as cp2 } from 'original-fs';\napp.get('/f', (req, res) => { cp2(SRC, req.query.to, done); });",
      errors: [{ messageId: 'unguardedFsPath', data: { source: 'req.query.to', method: 'copyFile' } }],
    },
    {
      code: "import fs from 'node:fs';\nimport { mkdtempDisposable } from 'node:fs/promises';\napp.get('/f', async (req, res) => { fs.mkdtempDisposableSync(req.query.prefix); await mkdtempDisposable(req.query.other); });",
      errors: [
        { messageId: 'unguardedFsPath', data: { source: 'req.query.prefix', method: 'mkdtempDisposableSync' } },
        { messageId: 'unguardedFsPath', data: { source: 'req.query.other', method: 'mkdtempDisposable' } },
      ],
    },
  ],
});

const PRE = `const fs = require('node:fs'); const path = require('node:path'); const B = path.resolve('/srv/b'); const ALLOWED = ['a.txt', 'b.txt'];\n`;
const handler = (body: string, before = ''): string => `${PRE}${before}\napp.get('/x', async (req, res) => {\n${body}\n});`;
const join = (source: string, method = 'join') => ({ messageId: 'unguardedPathJoin' as const, data: { source, method } });
const sink = (source: string, method: string) => ({ messageId: 'unguardedFsPath' as const, data: { source, method } });
const helper = (source: string, name: string, method: string) => ({
  messageId: 'unguardedFsHelper' as const,
  data: { source, helper: name, method },
});

// #342: a request value that reaches a join through destructuring, a spread copy or a binding that holds a request object.
ruleTester.run('require-path-containment (join arguments read through destructuring and copies)', requirePathContainmentRule, {
  valid: [
    // Checked before the join: an allowlist, a safe anchored regex, a number.
    { code: handler(`const { name } = req.params; if (!ALLOWED.includes(name)) return; return path.join(B, name);`) },
    { code: handler(`const { name } = req.params; if (!/^[a-z0-9]+$/.test(name)) return; return path.join(B, name);`) },
    { code: handler(`const { id } = req.params; return path.join(B, String(Number(id)));`) },
    { code: handler(`const copy = { ...req.params }; const name = copy.name; if (!ALLOWED.includes(name)) return; return path.join(B, name);`) },
    { code: handler(`const q = req.query; const name = q.name; if (!ALLOWED.includes(name)) return; return path.join(B, name);`) },
    // The joined value is tested and the test decides the use.
    {
      code: handler(`const { name } = req.params; const full = path.join(B, name); if (!full.startsWith(B + path.sep)) return; res.sendFile(full);`),
    },
    {
      code: handler(`const copy = { ...req.params }; const full = path.join(B, copy.name); if (!full.startsWith(B + path.sep)) return; res.sendFile(full);`),
    },
    // A key the copy sets after the spread is the author's text; so is a literal that is destructured.
    { code: handler(`const copy = { ...req.params, name: 'fixed.txt' }; return path.join(B, copy.name);`) },
    { code: handler(`const { name } = { name: 'fixed.txt' }; return path.join(B, name);`) },
    // Not a request value: a copy of something else, a binding with a second writer the rule cannot read.
    { code: handler(`const settings = { ...defaults }; return path.join(B, settings.name);`) },
    { code: handler(`let { name } = req.params; name = clean(name); return path.join(B, name);`) },
    // The escape hatch still silences the join.
    { code: handler(`// path-containment: validated by the router\nconst { name } = req.params; return path.join(B, name);`) },
  ],
  invalid: [
    { code: handler(`const { name } = req.params; return path.join(B, name);`), errors: [join('req.params')] },
    { code: handler(`const { name: file } = req.params; return path.resolve(B, file);`), errors: [join('req.params', 'resolve')] },
    { code: handler(`const { params: { name } } = req; return path.join(B, name);`), errors: [join('req')] },
    { code: handler(`const { name = 'index' } = req.query; return path.join(B, name);`), errors: [join('req.query')] },
    { code: handler(`const [first] = req.body.names; return path.join(B, first);`), errors: [join('req.body.names')] },
    { code: handler(`let name; ({ name } = req.params); return path.join(B, name);`), errors: [join('req.params')] },
    { code: handler(`const { ...rest } = req.params; return path.join(B, rest.name);`), errors: [join('req.params')] },
    { code: handler(`const { params } = req; return path.join(B, params.name);`), errors: [join('req')] },
    { code: handler(`const copy = { ...req.params }; return path.join(B, copy.name);`), errors: [join('req.params')] },
    { code: handler(`const copy = { name: 'fixed.txt', ...req.params }; return path.join(B, copy.name);`), errors: [join('req.params')] },
    { code: handler(`const q = req.query; return path.join(B, q.name);`), errors: [join('req.query')] },
    { code: handler(`const p = req.params; const { name } = p; return path.join(B, name);`), errors: [join('req.params')] },
    { code: handler(`let name = req.params.name; return path.join(B, name);`), errors: [join('req.params.name')] },
    // A test that guards nothing is not containment: without a separator, or of another value.
    {
      code: handler(`const { name } = req.params; const full = path.join(B, name); if (!full.startsWith(B)) return; return full;`),
      errors: [join('req.params')],
    },
    // The join and the fs sink it feeds are both reported: the sink still answers for itself.
    {
      code: handler(`const { name } = req.params; const full = path.join(B, name); res.sendFile(full);`),
      errors: [join('req.params'), sink('req.params', 'res.sendFile')],
    },
    {
      code: handler(`const copy = { ...req.params }; const target = path.join(B, copy.id); await fs.promises.unlink(target);`),
      errors: [join('req.params'), sink('req.params', 'unlink')],
    },
    // A comment in the function of the join does not silence a sink in another function.
    {
      code: handler(
        `// path-containment: validated by the router\nconst { name } = req.params; const full = path.join(B, name); setImmediate(() => { fs.unlinkSync(full); });`,
      ),
      errors: [sink('req.params', 'unlinkSync')],
    },
  ],
});

// #342, #371: a callback's element parameter, a function passed by name, and helpers called another way.
ruleTester.run('require-path-containment (callbacks and helper calls)', requirePathContainmentRule, {
  valid: [
    // Checked inside the callback.
    { code: handler(`req.body.names.forEach((n) => { if (!ALLOWED.includes(n)) return; fs.unlinkSync(path.join(B, n)); });`) },
    { code: handler(`req.body.names.forEach((n) => { if (!/^[a-z0-9]+$/.test(n)) return; fs.unlinkSync(path.join(B, n)); });`) },
    {
      code: handler(
        `req.body.names.forEach((n) => { const full = path.resolve(B, n); if (!full.startsWith(B + path.sep)) return; fs.unlinkSync(full); });`,
      ),
    },
    // The index and the array are not elements; the element is not the path here.
    { code: handler(`req.body.names.forEach((n, i) => fs.writeFileSync(path.join(B, String(i)), n));`) },
    { code: handler(`ALLOWED.forEach((n) => fs.writeFileSync(path.join(B, n), req.body.text));`) },
    { code: handler(`[1, 2].forEach((i) => fs.writeFileSync(path.join(B, 'f' + i), req.body.text));`) },
    // A checked path handed over as an element of an array literal is still that path.
    {
      code: handler(
        `const full = path.resolve(B, req.query.p);\nif (!full.startsWith(B + path.sep)) return;\n[full, full].forEach((f) => fs.unlinkSync(f));`,
      ),
    },
    {
      code: handler(
        `const full = path.resolve(B, req.query.p);\nif (!full.startsWith(B + path.sep)) return;\nPromise.resolve(full).then(async (f) => { await fs.promises.unlink(f); });`,
      ),
    },
    // Helpers called another way with safe arguments, or that check their parameter.
    {
      code: handler(
        `read('fixed.txt'); read.call(null, 'a'); read.apply(null, ['a']); const r = read; r('b'); ['a'].forEach(read);`,
        `function read(n) { return fs.readFileSync(path.join(B, n)); }`,
      ),
    },
    {
      code: handler(
        `if (!ALLOWED.includes(req.query.n)) return; read.call(null, req.query.n); const r = read; r(req.query.n);`,
        `function read(n) { return fs.readFileSync(path.join(B, n)); }`,
      ),
    },
    {
      code: handler(
        `read.call(null, req.query.n); svc.read(req.query.n); req.body.names.forEach(read);`,
        `function read(n) { if (!ALLOWED.includes(n)) throw new Error('x'); return fs.readFileSync(path.join(B, n)); }\nconst svc = { read };`,
      ),
    },
    // A helper that checks the value before handing it on, or hands it to a function with no sink.
    {
      code: handler(
        `outer(req.query.n);`,
        `function inner(n) { return fs.readFileSync(path.join(B, n)); } function outer(m) { if (!ALLOWED.includes(m)) return null; return inner(m); }`,
      ),
    },
    {
      code: handler(
        `outer(req.query.n);`,
        `function inner(p) { return fs.readFileSync(p); } function outer(m) { const full = path.resolve(B, m); if (!full.startsWith(B + path.sep)) return null; return inner(full); }`,
      ),
    },
    { code: handler(`outer(req.query.n);`, `function inner(n) { return n.length; } function outer(m) { return inner(m); }`) },
    // Another method of the object, another argument position.
    {
      code: handler(
        `svc.log(req.query.n); svc.read('fixed'); read2.call(req.query.n, 'fixed');`,
        `const svc = { read(n) { return fs.readFileSync(path.join(B, n)); }, log(m) { console.log(m); } };\nfunction read2(n) { return fs.readFileSync(path.join(B, n)); }`,
      ),
    },
    // Functions that call each other are read once, and the walk ends.
    {
      code: handler(`ping('fixed');`, `function ping(n) { return pong(n); } function pong(n) { return ping(n); }`),
    },
  ],
  invalid: [
    // An element of a request array, of an array built from one, of its keys.
    {
      code: handler(`req.body.names.forEach((n) => fs.unlinkSync(path.join(B, n)));`),
      errors: [sink('req.body.names', 'unlinkSync')],
    },
    {
      code: handler(`req.body.names.map((n) => B + '/' + n).forEach((p) => fs.readFileSync(p));`),
      errors: [sink('req.body.names', 'readFileSync')],
    },
    {
      code: handler(`Object.keys(req.body).forEach((k) => fs.readFileSync(B + '/' + k));`),
      errors: [sink('req.body', 'readFileSync')],
    },
    {
      code: handler(`const names = req.body.names; names.filter(Boolean).some((n) => fs.existsSync(B + '/' + n));`),
      errors: [sink('req.body.names', 'existsSync')],
    },
    {
      code: handler(`[req.query.a, req.query.b].forEach((n) => fs.unlinkSync(B + '/' + n));`),
      errors: [sink('req.query.a', 'unlinkSync')],
    },
    {
      code: handler(`req.body.items.forEach(({ name }) => fs.unlinkSync(B + '/' + name));`),
      errors: [sink('req.body.items', 'unlinkSync')],
    },
    {
      code: handler(`req.body.names.reduce((acc, n) => acc + fs.readFileSync(B + '/' + n, 'utf8'), '');`),
      errors: [sink('req.body.names', 'readFileSync')],
    },
    {
      code: handler(`lookup(req.query.id).then((row) => fs.readFileSync(B + '/' + row.file));`),
      errors: [sink('req.query.id', 'readFileSync')],
    },
    // #371: a checked path rebuilt by an array method on the way to the sink is a new path.
    {
      code: handler(
        `const full = path.resolve(B, req.query.p);\nif (!full.startsWith(B + path.sep)) return;\n[full].map((v) => v + '/..').forEach((u) => fs.readdirSync(u));`,
      ),
      errors: [sink('req.query.p', 'readdirSync')],
    },
    {
      code: handler(
        `const full = path.resolve(B, req.query.p);\nif (!full.startsWith(B + path.sep)) return;\n[full].filter(Boolean).forEach((u) => fs.readdirSync(u + '/..'));`,
      ),
      errors: [sink('req.query.p', 'readdirSync')],
    },
    // A checked element whose callback rebuilds it, and an element written in the callback.
    {
      code: handler(
        `const full = path.resolve(B, req.query.p);\nif (!full.startsWith(B + path.sep)) return;\n[full, full].forEach((f) => fs.readdirSync(path.join(f, '..')));`,
      ),
      errors: [sink('req.query.p', 'readdirSync')],
    },
    {
      code: handler(
        `const full = path.resolve(B, req.query.p);\nif (!full.startsWith(B + path.sep)) return;\n[full, full].forEach((f) => { f = f + '/..'; fs.readdirSync(f); });`,
      ),
      errors: [sink('req.query.p', 'readdirSync')],
    },
    // A function passed by name to an array method or to `then`.
    {
      code: handler(`const cb = (n) => fs.readFileSync(B + '/' + n); [req.params.name].forEach(cb);`),
      errors: [helper('req.params.name', 'cb', 'readFileSync')],
    },
    {
      code: handler(`function cb(n) { fs.readFileSync(B + '/' + n); } req.body.names.forEach(cb);`),
      errors: [helper('req.body.names', 'cb', 'readFileSync')],
    },
    {
      code: handler(`lookup(req.query.id).then(read);`, `function read(n) { return fs.readFileSync(path.join(B, n)); }`),
      errors: [helper('req.query.id', 'read', 'readFileSync')],
    },
    // The same helper under another name, called through `call`, `apply` and `bind`, with a spread, in place.
    {
      code: handler(`const r = read; r(req.params.name);`, `function read(n) { return fs.readFileSync(path.join(B, n)); }`),
      errors: [helper('req.params.name', 'r', 'readFileSync')],
    },
    {
      code: handler(`read.call(null, req.params.name);`, `function read(n) { return fs.readFileSync(path.join(B, n)); }`),
      errors: [helper('req.params.name', 'read', 'readFileSync')],
    },
    {
      code: handler(`read.apply(null, [req.params.name]);`, `function read(n) { return fs.readFileSync(path.join(B, n)); }`),
      errors: [helper('req.params.name', 'read', 'readFileSync')],
    },
    {
      code: handler(`read.apply(null, req.body.args);`, `function read(n) { return fs.readFileSync(path.join(B, n)); }`),
      errors: [helper('req.body.args', 'read', 'readFileSync')],
    },
    {
      code: handler(`const r = read.bind(null); r(req.params.name);`, `function read(n) { return fs.readFileSync(path.join(B, n)); }`),
      errors: [helper('req.params.name', 'r', 'readFileSync')],
    },
    {
      code: handler(`const r = read.bind(null, 'docs'); r(req.params.name);`, `function read(dir, n) { return fs.readFileSync(path.join(B, dir, n)); }`),
      errors: [helper('req.params.name', 'r', 'readFileSync')],
    },
    {
      code: handler(`read(...[req.params.name]);`, `function read(n) { return fs.readFileSync(path.join(B, n)); }`),
      errors: [helper('req.params.name', 'read', 'readFileSync')],
    },
    {
      code: handler(`read(...req.body.args);`, `function read(a, n) { return fs.readFileSync(path.join(B, n)); }`),
      errors: [helper('req.body.args', 'read', 'readFileSync')],
    },
    {
      code: handler(`(function (n) { fs.readFileSync(B + '/' + n); })(req.params.name);`),
      errors: [helper('req.params.name', 'function', 'readFileSync')],
    },
    {
      code: handler(`((n) => fs.readFileSync(B + '/' + n))(req.params.name);`),
      errors: [helper('req.params.name', 'function', 'readFileSync')],
    },
    // A method of an object literal, a static method, a method of the class around the call.
    {
      code: handler(`svc.read(req.params.name);`, `const svc = { read(n) { return fs.readFileSync(path.join(B, n)); } };`),
      errors: [helper('req.params.name', 'svc.read', 'readFileSync')],
    },
    {
      code: handler(`Store.read(req.params.name);`, `class Store { static read(n) { return fs.readFileSync(path.join(B, n)); } }`),
      errors: [helper('req.params.name', 'Store.read', 'readFileSync')],
    },
    {
      code: `${PRE}class Files { read(n) { return fs.readFileSync(path.join(B, n)); } handle(req, res) { res.send(this.read(req.params.name)); } }`,
      errors: [helper('req.params.name', 'this.read', 'readFileSync')],
    },
    // A helper that hands its parameter to another helper: one level more, under another name.
    {
      code: handler(
        `outer(req.params.name);`,
        `function inner(n) { return fs.readFileSync(path.join(B, n)); } function outer(m) { return inner(m); }`,
      ),
      errors: [helper('req.params.name', 'outer', 'readFileSync')],
    },
    {
      code: handler(
        `top(req.params.name);`,
        `function inner(n) { return fs.rmSync(path.join(B, n)); } function middle(m) { const x = m; return inner(x); } const top = (t) => middle(t);`,
      ),
      errors: [helper('req.params.name', 'top', 'rmSync')],
    },
    // The helper is also exported and called elsewhere with a fixed value: this call still passes the request.
    {
      code: handler(
        `read('fixed.txt'); read(req.params.name);`,
        `export function read(n) { return fs.readFileSync(path.join(B, n)); }`,
      ),
      errors: [helper('req.params.name', 'read', 'readFileSync')],
    },
  ],
});

const resolved = (body: string, before = ''): string =>
  `${PRE}${before}\napp.get('/x', (req, res) => {\nconst full = path.resolve(B, req.query.p);\n${body}\n});`;
/** The three refusals of an inline `path.relative(base, full)`. */
const refused = (base: string, exit = 'return;'): string =>
  `if (path.relative(${base}, full) === '..' || path.relative(${base}, full).startsWith('..' + path.sep) || path.isAbsolute(path.relative(${base}, full))) ${exit}`;
const READ = `fs.readFileSync(full);`;
const RESOLVE = [join('req.query.p', 'resolve')];
const script = { parserOptions: { sourceType: 'script' as const } };

// #371: inline `path.relative` refusals pair only when the base cannot differ from one call to the next.
ruleTester.run('require-path-containment (bases that may differ between refusals)', requirePathContainmentRule, {
  valid: [
    // A name handed on as it is: `path.relative` throws on anything but a string.
    { code: resolved(`${refused('B')}\n${READ}`) },
    { code: resolved(`const o = { toString() { return B; } };\n${refused('o')}\n${READ}`) },
    // Converted names that hold a primitive: converting them runs no author code.
    { code: resolved(`const sub = 'sub';\n${refused('`${B}/${sub}`')}\n${READ}`) },
    { code: resolved(`${refused("B + '/sub'")}\n${READ}`) },
    { code: resolved(`let sub = 'sub';\n${refused('`${B}/${sub}`')}\n${READ}`) },
    { code: resolved(`const sub = path.join(B, 'sub');\n${refused('`${sub}/x`')}\n${READ}`) },
    { code: resolved(`const root = \`\${B}/sub\`;\n${refused('root')}\n${READ}`) },
    { code: resolved(`${refused('`${__dirname}/sub`')}\n${READ}`) },
    // Reading a value as a boolean runs no code either.
    { code: resolved(`const o = {};\n${refused('(o ? B : B)')}\n${READ}`) },
    // A global nothing writes, with or without the global object in the file.
    { code: resolved(`${refused('GB')}\n${READ}`) },
    { code: resolved(`${refused('GB')}\n${READ}`, `function set() { globalThis.OTHER = B; }\nfunction get() { return globalThis.GB; }`) },
    {
      code: `var fs = require('node:fs'); var path = require('node:path'); var B = path.resolve('/srv/b'); var GB = B + '/sub';\napp.get('/x', function (req, res) {\nvar full = path.resolve(B, req.query.p);\n${refused('GB')}\nfs.readFileSync(full);\n});`,
      languageOptions: script,
    },
    // A write that can only run after the refusals: later in the same function, with no loop around both.
    { code: resolved(`let b = B;\n${refused('b')}\n${READ}\nb = 'x';`) },
    { code: resolved(`let b = B;\n${refused('b')}\n${READ}\nb += '/x';`) },
    { code: resolved(`let b = B;\n${refused('b')}\n${READ}\n[b] = xs;`) },
    { code: resolved(`let b = B;\n${refused('b')}\n${READ}\nfor (const x of xs) { b = x; }`) },
    // A destructured copy of a fixed name is that name.
    { code: resolved(`const [b] = [B];\n${refused('b')}\n${READ}`) },
    { code: resolved(`const { b } = { b: B };\n${refused('b')}\n${READ}`) },
    // A for-of of fixed directories is each of those directories.
    { code: resolved(`for (const root of [B, B + '/sub']) {\n${refused('root', 'continue;')}\n${READ}\n}`) },
  ],
  invalid: [
    // A conversion runs `toString` or `valueOf`, which may answer differently each time.
    {
      code: resolved(
        `let n = 0; const o = { toString() { n += 1; return n === 1 ? B + '/sub' : B; } };\n${refused('`${o}`')}\n${READ}`,
      ),
      errors: RESOLVE,
    },
    {
      code: resolved(`let n = 0; const o = { toString() { n += 1; return n === 1 ? '/sub' : ''; } };\n${refused('B + o')}\n${READ}`),
      errors: RESOLVE,
    },
    {
      code: resolved(`let n = 0; const o = { valueOf() { n += 1; return n === 1 ? B + '/sub' : B; } };\n${refused("o + ''")}\n${READ}`),
      errors: RESOLVE,
    },
    { code: resolved(`const o = { valueOf() { return 1; } };\n${refused('`${-o}`')}\n${READ}`), errors: RESOLVE },
    { code: resolved(`const o = { toString() { return B; } };\n${refused('[o]')}\n${READ}`), errors: RESOLVE },
    // Not known to hold a primitive: an instance, a call result, a regex, an import, a parameter.
    { code: resolved(`const o = new Base();\n${refused('`${o}`')}\n${READ}`), errors: RESOLVE },
    { code: resolved(`const sub = pick();\n${refused('`${B}/${sub}`')}\n${READ}`), errors: RESOLVE },
    { code: resolved(`const re = /x/;\n${refused('`${re}`')}\n${READ}`), errors: RESOLVE },
    { code: `import { ROOT } from './config';\n${resolved(`${refused('`${ROOT}/sub`')}\n${READ}`)}`, errors: RESOLVE },
    {
      code: `${PRE}function serve(req, res, root) {\nconst full = path.resolve(B, req.query.p);\n${refused('`${root}/sub`')}\n${READ}\n}`,
      errors: RESOLVE,
    },
    // A global written through the global object, by name or by a key the rule cannot read.
    {
      code: resolved(
        `if (path.relative(GB, full) === '..' || (globalThis.GB = B, false) || path.relative(GB, full).startsWith('..' + path.sep) || path.isAbsolute(path.relative(GB, full))) return;\n${READ}`,
      ),
      errors: RESOLVE,
    },
    { code: resolved(`${refused('GB')}\n${READ}`, `function set() { window.GB = B; }`), errors: RESOLVE },
    { code: resolved(`${refused('GB')}\n${READ}`, `function set() { global.GB++; }`), errors: RESOLVE },
    { code: resolved(`${refused('GB')}\n${READ}`, `function set() { delete globalThis.GB; }`), errors: RESOLVE },
    { code: resolved(`${refused('GB')}\n${READ}`, `function set(k) { globalThis[k] = B; }`), errors: RESOLVE },
    { code: resolved(`${refused('GB')}\n${READ}`, `function set() { Object.assign(globalThis, { GB: B }); }`), errors: RESOLVE },
    { code: resolved(`${refused('GB')}\n${READ}`, `const g = globalThis; function set() { g.GB = B; }`), errors: RESOLVE },
    { code: resolved(`${refused('GB')}\n${READ}`, `function set() { (globalThis as any).window.GB = B; }`), errors: RESOLVE },
    // A `var` at the top of a script is a property of the global object.
    {
      code: `var fs = require('node:fs'); var path = require('node:path'); var B = path.resolve('/srv/b'); var GB = B + '/sub';\napp.get('/x', function (req, res) {\nvar full = path.resolve(B, req.query.p);\nif (path.relative(GB, full) === '..' || (globalThis.GB = B, false) || path.relative(GB, full).startsWith('..' + path.sep) || path.isAbsolute(path.relative(GB, full))) return;\nfs.readFileSync(full);\n});`,
      languageOptions: script,
      errors: RESOLVE,
    },
    {
      code: `var fs = require('node:fs'); var path = require('node:path'); var B = path.resolve('/srv/b'); var GB = B + '/sub';\nfunction set() { this.GB = B; }\napp.get('/x', function (req, res) {\nvar full = path.resolve(B, req.query.p);\nif (path.relative(GB, full) === '..' || set() || path.relative(GB, full).startsWith('..' + path.sep) || path.isAbsolute(path.relative(GB, full))) return;\nfs.readFileSync(full);\n});`,
      languageOptions: script,
      errors: RESOLVE,
    },
    // A write that can run before the refusals end still counts: before the test, inside it, in a
    // closure, in a loop around both, to a binding of an outer function.
    { code: resolved(`let b = B;\nb = other();\n${refused('b')}\n${READ}`), errors: RESOLVE },
    {
      code: resolved(
        `let b = B + '/sub';\nif (path.relative(b, full) === '..' || (b = B, false) || path.relative(b, full).startsWith('..' + path.sep) || path.isAbsolute(path.relative(b, full))) return;\n${READ}`,
      ),
      errors: RESOLVE,
    },
    {
      code: resolved(
        `let b = B + '/sub';\nif (path.relative(b, full) === '..' || set() || path.relative(b, full).startsWith('..' + path.sep) || path.isAbsolute(path.relative(b, full))) return;\n${READ}\nfunction set() { b = B; return false; }`,
      ),
      errors: RESOLVE,
    },
    { code: resolved(`let b = B;\nfor (const x of xs) {\n${refused('b', 'continue;')}\n${READ}\nb = '/';\n}`), errors: RESOLVE },
    {
      code: resolved(
        `let b = B;\nwhile (!(path.relative(b, full) === '..' || path.relative(b, full).startsWith('..' + path.sep) || path.isAbsolute(path.relative(b, full)))) {\n${READ}\nb = '/';\n}`,
      ),
      errors: RESOLVE,
    },
    { code: resolved(`${refused('mb')}\n${READ}\nmb = '/';`, `let mb = B;`), errors: RESOLVE },
    { code: resolved(`${refused('mb')}\n${READ}`, `let mb = B;\nfunction later() { mb = '/'; }`), errors: RESOLVE },
    // A base written only later still holds its initializer when the refusals run: a broad one proves nothing.
    { code: resolved(`let b = '/';\n${refused('b')}\n${READ}\nb = 'x';`), errors: RESOLVE },
    // An earlier write is the base the stored relative call actually uses.
    {
      code: resolved(`let b = B;\nb = '/';\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\n${READ}`),
      errors: RESOLVE,
    },
    {
      code: resolved(`let b = B;\nb = other();\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\n${READ}`),
      errors: RESOLVE,
    },
    {
      code: resolved(`let a = B;\na = '/';\nconst b = a;\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\n${READ}`),
      errors: RESOLVE,
    },
    {
      code: resolved(`let a = B;\na = '/';\nconst [b] = [a];\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\n${READ}`),
      errors: RESOLVE,
    },
    {
      code: resolved(`let a = B;\na = '/';\nconst { b } = { b: a };\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\n${READ}`),
      errors: RESOLVE,
    },
    {
      code: resolved(`let a = B;\na = '/';\nconst [b] = [a];\nif (!full.startsWith(b + path.sep)) return;\n${READ}`),
      errors: RESOLVE,
    },
    {
      code: resolved(`let a = B;\na = '/';\nconst { b } = { b: a };\nif (!full.startsWith(b + path.sep)) return;\n${READ}`),
      errors: RESOLVE,
    },
    {
      code: resolved(`let b = '/srv/b';\neval(code);\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\n${READ}`),
      errors: RESOLVE,
    },
    {
      code: resolved(`let b = '/srv/b';\neval(code);\nif (!full.startsWith(b + '/')) return;\n${READ}`),
      errors: RESOLVE,
    },
    {
      code: `var fs = require('node:fs'); var path = require('node:path'); var B = path.resolve('/srv/b');\napp.get('/x', function (req, res) {\nvar full = path.resolve(B, req.query.p);\nlet b = B;\nwith (req.query) {}\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nfs.readFileSync(full);\n});`,
      languageOptions: script,
      errors: RESOLVE,
    },
    // A for-of variable is the collection it walks, including a broad element.
    {
      code: resolved(`let a = '/srv/b';\na = '/';\nfor (const b of [a]) {\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) continue;\n${READ}\n}`),
      errors: RESOLVE,
    },
    {
      code: resolved(`let a = '/srv/b';\na = '/';\nfor (const b of [a]) {\nif (!full.startsWith(b + path.sep)) continue;\n${READ}\n}`),
      errors: RESOLVE,
    },
    {
      code: resolved(`for (const root of ['/srv/b', '/']) {\n${refused('root', 'continue;')}\n${READ}\n}`),
      errors: RESOLVE,
    },
    {
      code: resolved(`let b = B;\nfunction set() { b = '/'; }\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\n${READ}`),
      errors: RESOLVE,
    },
    {
      code: resolved(`let b = B;\nif (req.query.x) { b = '/'; }\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\n${READ}`),
      errors: RESOLVE,
    },
    {
      code: resolved(`let b = '/';\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\n${READ}\nb = 'x';`),
      errors: RESOLVE,
    },
    // Declared twice: the second declaration is a write.
    { code: resolved(`var b = B + '/sub';\nvar b = B;\n${refused('b')}\n${READ}`), errors: RESOLVE },
  ],
});

// #371: roots and bases that confine nothing, built from parts.
ruleTester.run('require-path-containment (roots and bases built from weak parts)', requirePathContainmentRule, {
  valid: [
    { code: `${PRE}app.get('/x', (req, res) => { res.sendFile(req.query.p, { root: \`\${B}\` }); });` },
    { code: `${PRE}app.get('/x', (req, res) => { res.sendFile(req.query.p, { root: \`\${process.cwd()}/public\` }); });` },
    { code: `${PRE}app.get('/x', (req, res) => { res.sendFile(req.query.p, { root: process.cwd() + '/public' }); });` },
    { code: `${PRE}app.get('/x', (req, res) => { res.sendFile(req.query.p, { root: path.join(process.cwd(), 'public') }); });` },
    { code: `${PRE}app.get('/x', (req, res) => { res.sendFile(req.query.p, { root: ''.concat(process.cwd(), '/public') }); });` },
    { code: resolved(`const rel = path.relative(B, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\n${READ}`) },
    { code: resolved(`const rel = path.relative(path.join(B, 'sub'), full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\n${READ}`) },
    { code: resolved(`if (!full.startsWith(\`\${process.cwd()}/public/\`)) return;\n${READ}`) },
  ],
  invalid: [
    {
      code: `${PRE}app.get('/x', (req, res) => { res.sendFile(req.query.p, { root: path.join() }); });`,
      errors: [sink('req.query.p', 'res.sendFile')],
    },
    {
      code: `${PRE}app.get('/x', (req, res) => { res.sendFile(req.query.p, { root: \`\${process.cwd()}\` }); });`,
      errors: [sink('req.query.p', 'res.sendFile')],
    },
    {
      code: `${PRE}app.get('/x', (req, res) => { res.sendFile(req.query.p, { root: \`\${process.cwd()}/\` }); });`,
      errors: [sink('req.query.p', 'res.sendFile')],
    },
    {
      code: `${PRE}app.get('/x', (req, res) => { res.sendFile(req.query.p, { root: process.cwd() + '/' }); });`,
      errors: [sink('req.query.p', 'res.sendFile')],
    },
    {
      code: `${PRE}app.get('/x', (req, res) => { res.sendFile(req.query.p, { root: '' + process.cwd() }); });`,
      errors: [sink('req.query.p', 'res.sendFile')],
    },
    {
      code: `${PRE}app.get('/x', (req, res) => { const root = \`\${'/'}\`; res.download(req.query.p, { root }); });`,
      errors: [sink('req.query.p', 'res.download')],
    },
    {
      code: `${PRE}app.get('/x', (req, res) => { res.sendFile(req.query.p, { root: ''.concat(process.cwd()) }); });`,
      errors: [sink('req.query.p', 'res.sendFile')],
    },
    {
      code: `${PRE}app.get('/x', (req, res) => { res.sendFile(req.query.p, { root: ['.', ''].join('/') }); });`,
      errors: [sink('req.query.p', 'res.sendFile')],
    },
    // The same parts as a containment base.
    { code: resolved(`const rel = path.relative(path.join(), full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\n${READ}`), errors: RESOLVE },
    {
      code: resolved(`const rel = path.relative(\`\${process.cwd()}\`, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\n${READ}`),
      errors: RESOLVE,
    },
    {
      code: resolved(`const rel = path.relative(path.resolve('.'), full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\n${READ}`),
      errors: RESOLVE,
    },
    {
      code: resolved(`const rel = path.relative(process.cwd() + '/', full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\n${READ}`),
      errors: RESOLVE,
    },
    { code: resolved(`if (!full.startsWith(path.join() + path.sep)) return;\n${READ}`), errors: RESOLVE },
    { code: resolved(`if (!full.startsWith(\`\${process.cwd()}\` + path.sep)) return;\n${READ}`), errors: RESOLVE },
    { code: resolved(`if (!full.startsWith('./')) return;\n${READ}`), errors: RESOLVE },
  ],
});

// #352: the shapes of published path traversal advisories. Their source is not a request object in
// the file that touches the disk, so nothing is reported by default; naming the root reports them.
ruleTester.run('require-path-containment (advisory shapes with a named source)', requirePathContainmentRule, {
  valid: [
    // A stored document's file name, data from a remote API, a library function's own parameter.
    {
      code: "import fs from 'fs/promises';\nexport const deleteFiles = async ({ config, doc }) => {\n  const fileToDelete = `${config.staticDir}/${doc.filename}`;\n  await fs.unlink(fileToDelete);\n};",
    },
    {
      code: "import fs from 'fs-extra';\nexport const writeAttachments = async (arr, workspace, dir) => {\n  await Promise.all(arr.results.map(async (result) => {\n    const title = result.title.replace(/ /g, '-');\n    fs.openSync(`${workspace}/${dir}docs/img/${title}`, 'w');\n  }));\n};",
    },
    {
      code: "const fs = require('fs');\nfunction stats(iface) {\n  if (fs.existsSync('/sys/class/net/' + iface)) return read(iface);\n  return null;\n}\nexports.stats = stats;",
    },
    // With the root named, a contained path stays silent.
    {
      code: "import fs from 'fs/promises';\nimport path from 'path';\nexport const deleteFiles = async ({ config, doc }) => {\n  const fileToDelete = path.resolve(config.staticDir, doc.filename);\n  if (!fileToDelete.startsWith(config.staticDir + path.sep)) return;\n  await fs.unlink(fileToDelete);\n};",
      options: [{ requestObjects: ['doc'] }],
    },
  ],
  invalid: [
    {
      code: "import fs from 'fs/promises';\nexport const deleteFiles = async ({ config, doc }) => {\n  const fileToDelete = `${config.staticDir}/${doc.filename}`;\n  await fs.unlink(fileToDelete);\n};",
      options: [{ requestObjects: ['doc'] }],
      errors: [sink('doc.filename', 'unlink')],
    },
    {
      code: "import fs from 'fs/promises';\nexport const deleteFiles = async ({ config, doc }) => {\n  for (const size of Object.values(doc.sizes)) {\n    await fs.unlink(`${config.staticDir}/${size.filename}`);\n  }\n};",
      options: [{ requestObjects: ['doc'] }],
      errors: [sink('doc.sizes', 'unlink')],
    },
    {
      code: "import fs from 'fs-extra';\nexport const writeAttachments = async (arr, workspace, dir) => {\n  await Promise.all(arr.results.map(async (result) => {\n    const title = result.title.replace(/ /g, '-');\n    fs.openSync(`${workspace}/${dir}docs/img/${title}`, 'w');\n    fs.createWriteStream(`${workspace}/${dir}docs/img/${title}`);\n  }));\n};",
      options: [{ requestObjects: ['result'] }],
      errors: [sink('result.title', 'openSync'), sink('result.title', 'createWriteStream')],
    },
    {
      code: "const fs = require('fs');\nfunction stats(iface) {\n  if (fs.existsSync('/sys/class/net/' + iface)) return read(iface);\n  return null;\n}\nexports.stats = stats;",
      options: [{ requestObjects: ['iface'] }],
      errors: [sink('iface', 'existsSync')],
    },
    {
      code: "import fs from 'node:fs';\nconst writeJson = (folder, file, content) => {\n  let outputFile = backupDir;\n  if (folder !== null) outputFile += `/${folder}`;\n  outputFile += `/${file}.json`;\n  fs.writeFileSync(outputFile, JSON.stringify(content));\n};\nfor (const story of stories) writeJson('stories', story.slug, story);",
      options: [{ requestObjects: ['story'] }],
      errors: [helper('story.slug', 'writeJson', 'writeFileSync')],
    },
  ],
});

// #386: what the doc says about sources the rule does not know by name, and about a call between the
// source and the sink.
const HANDLER = (body: string): string =>
  `import fs from 'node:fs';\nexport async function handler(ctx) { const { repoUrl } = ctx.input; ${body} }`;
const REPO_URL = [{ requestObjects: ['repoUrl'], sanitizers: ['resolveSafeChildPath'] }] as const;

ruleTester.run('require-path-containment (a call between the source and the sink)', requirePathContainmentRule, {
  valid: [
    // Outside an fs call only an exact move of a request value is read, so no unknown call is looked through.
    "import path from 'node:path';\nexport function h(req) { return path.join('/srv', parseGitUrl(req.body.url).filepath); }",
    "import path from 'node:path';\nexport function h(req) { return path.join('/srv', toSafeName(req.params.file)); }",
    // A same-file helper that does anything before it returns its argument is an unknown call too.
    "import path from 'node:path';\nfunction id(x) { const y = x; return y; }\nexport function h(req) { return path.join('/srv', id(req.params.file)); }",
    "import path from 'node:path';\nconst id = async (x) => x;\nexport async function h(req) { return path.join('/srv', await id(req.params.file)); }",
    // A value the call hands to its own callback, or writes into another argument, is not followed.
    "import fs from 'node:fs';\nexport function h(req) { parse(req.body.url, (err, g) => { fs.unlinkSync('/srv/' + g.filepath); }); }",
    "import fs from 'node:fs';\nexport function h(req) { const out = {}; fill(out, req.body.url); fs.unlinkSync('/srv/' + out.filepath); }",
    // The parameters of an exported function are not a source.
    "import fs from 'node:fs';\nimport path from 'node:path';\nexport function readUser(base, name) { return fs.readFileSync(path.join(base, name)); }",
    {
      code: HANDLER('await fs.promises.mkdir(resolveSafeChildPath(ctx.workspacePath, parseGitUrl(repoUrl).filepath));'),
      options: [...REPO_URL],
    },
    { code: HANDLER('await fs.promises.mkdir(`${ctx.workspacePath}/docs`);'), options: [...REPO_URL] },
    // A dotted name matches nothing.
    {
      code: HANDLER('await fs.promises.mkdir(`${ctx.workspacePath}/${parseGitUrl(ctx.input.repoUrl).filepath}`);'),
      options: [{ requestObjects: ['ctx.input'] }],
    },
  ],
  invalid: [
    // A same-file helper whose whole body returns its argument is a move, at a join too.
    {
      code: "import path from 'node:path';\nconst id = (x) => x;\nexport function h(req) { return path.join('/srv', id(req.params.file)); }",
      errors: [{ messageId: 'unguardedPathJoin' }],
    },
    // At an fs call the result of an unknown call is followed.
    {
      code: "import fs from 'node:fs';\nexport function h(req, res) { res.send(fs.readFileSync(`/srv/${parseGitUrl(req.body.url).filepath}`)); }",
      errors: [sink('req.body.url', 'readFileSync')],
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nexport function h(req, res) { const p = path.join('/srv', parseGitUrl(req.body.url).filepath); res.send(fs.readFileSync(p)); }",
      errors: [sink('req.body.url', 'readFileSync')],
    },
    {
      code: HANDLER('await fs.promises.mkdir(`${ctx.workspacePath}/${parseGitUrl(repoUrl).filepath}`);'),
      options: [...REPO_URL],
      errors: [sink('repoUrl', 'mkdir')],
    },
    // A name covers every member of its object, a trusted one included.
    {
      code: HANDLER('await fs.promises.mkdir(`${ctx.workspacePath}/docs`);'),
      options: [{ requestObjects: ['ctx'] }],
      errors: [sink('ctx.workspacePath', 'mkdir')],
    },
  ],
});

const SWITCH = (write: string): string =>
  `let b = B;\nswitch (0) {\ndefault:\n${refused('b')}\n${READ}\nbreak;\ncase (${write}, 1):\n}`;

// #371 item 3, after review: a write counts as later only as a later statement of the block that holds the test.
ruleTester.run('require-path-containment (writes that only look later)', requirePathContainmentRule, {
  valid: [
    // The one accepted shape: a later statement of the same block, whatever it nests.
    { code: resolved(`let b = B;\n${refused('b')}\n${READ}\nif (req.query.x) { b = 'x'; }`) },
    { code: resolved(`let b = B;\n{\n${refused('b')}\n${READ}\nb = 'x';\n}`) },
    { code: resolved(`let b = B;\nswitch (req.query.k) {\ncase 'a': {\n${refused('b')}\n${READ}\nb = 'x';\nbreak;\n}\n}`) },
  ],
  invalid: [
    // A later `case` test runs before the body of an earlier `default`.
    { code: resolved(SWITCH(`b = '/etc'`)), errors: RESOLVE },
    { code: resolved(SWITCH(`b = req.query.root`)), errors: RESOLVE },
    // The statements of a `case` are not a block of their own.
    { code: resolved(`let b = B;\nswitch (0) {\ndefault:\n${refused('b')}\n${READ}\nb = '/';\n}`), errors: RESOLVE },
    // An initializer runs before the default of the pattern beside it.
    {
      code: resolved(
        `let b = B;\nconst { bad = (path.relative(b, full) === '..' || path.relative(b, full).startsWith('..' + path.sep) || path.isAbsolute(path.relative(b, full))) } = (b = '/', {});\nif (bad) return;\n${READ}`,
      ),
      errors: RESOLVE,
    },
    // A write in `finally`, in the other branch, in the same statement.
    { code: resolved(`let b = B;\ntry {\n${refused('b')}\n${READ}\n} finally { b = '/'; }`), errors: RESOLVE },
    { code: resolved(`let b = B;\nif (req.query.x) {\n${refused('b')}\n${READ}\n} else { b = '/'; }`), errors: RESOLVE },
    { code: resolved(`let b = B;\nfor (let i = 0; i < 2; i += 1, b = '/') {\n${refused('b', 'continue;')}\n${READ}\n}`), errors: RESOLVE },
    { code: resolved(`let b = B;\nouter: for (const x of xs) {\n{\n${refused('b', 'continue outer;')}\n${READ}\n}\nb = '/';\n}`), errors: RESOLVE },
    // Writes the scope analysis does not show: `arguments`, `eval`, `with`.
    {
      code: `${PRE}function serve(req, b) {\nconst full = path.resolve(B, req.query.p);\narguments[1] = '/';\n${refused('b')}\n${READ}\nb = 'x';\n}`,
      languageOptions: script,
      errors: RESOLVE,
    },
    { code: resolved(`let b = B;\neval(req.query.code);\n${refused('b')}\n${READ}\nb = 'x';`), errors: RESOLVE },
    {
      code: `var fs = require('node:fs'); var path = require('node:path'); var B = path.resolve('/srv/b');\napp.get('/x', function (req, res) {\nvar full = path.resolve(B, req.query.p);\nvar b = B;\nwith (req.query) { b = root; }\n${refused('b')}\nfs.readFileSync(full);\nb = 'x';\n});`,
      languageOptions: script,
      errors: RESOLVE,
    },
    // A generator, a class field and a hoisted function do not make a write later.
    {
      code: `${PRE}function* serve(req) {\nconst full = path.resolve(B, req.query.p);\nlet b = B;\nconst set = () => { b = '/'; };\nif (path.relative(b, full) === '..' || (yield set) || path.relative(b, full).startsWith('..' + path.sep) || path.isAbsolute(path.relative(b, full))) return;\n${READ}\nb = 'x';\n}`,
      errors: RESOLVE,
    },
    { code: resolved(`let b = B;\nset();\n${refused('b')}\n${READ}\nb = 'x';\nfunction set() { b = '/'; }`), errors: RESOLVE },
  ],
});

// #371 items 1 and 2, after review: strings the rule can prove, and reads of the global object.
ruleTester.run('require-path-containment (proven strings and global reads)', requirePathContainmentRule, {
  valid: [
    { code: resolved(`const data = process.env.DATA_DIR || '/data';\n${refused('`${data}/files`')}\n${READ}`) },
    { code: resolved(`const data = process.env.DATA_DIR ?? '/data';\n${refused("data + '/files'")}\n${READ}`) },
    { code: `import os from 'node:os';\n${resolved(`const tmp = os.tmpdir();\n${refused('`${tmp}/files`')}\n${READ}`)}` },
    { code: `import { homedir } from 'os';\n${resolved(`const home = homedir();\n${refused('`${home}/files`')}\n${READ}`)}` },
    {
      code: `import { fileURLToPath } from 'node:url';\n${resolved(`const here = path.dirname(fileURLToPath(import.meta.url));\n${refused('`${here}/files`')}\n${READ}`)}`,
    },
    { code: `import { app } from 'electron';\n${resolved(`const user = app.getPath('userData');\n${refused('`${user}/files`')}\n${READ}`)}` },
    { code: resolved(`const { app } = require('electron');\nconst user = app.getPath('userData');\n${refused('`${user}/files`')}\n${READ}`) },
    // Reading the global object writes nothing.
    { code: resolved(`${refused('GB')}\n${READ}`, `const inBrowser = typeof window !== 'undefined';`) },
    { code: resolved(`${refused('GB')}\n${READ}`, `function Emitter() { EventEmitter.call(this); const self = this; self.on('x', () => self.emit('y')); }`) },
    { code: resolved(`${refused('GB')}\n${READ}`, `window.addEventListener('load', () => globalThis.fetch(window.location.href));`) },
    { code: resolved(`${refused('GB')}\n${READ}`, `const g = globalThis; const v = g.OTHER; g.OTHER2 = 1;`) },
  ],
  invalid: [
    // The same names bound to something else, or of unknown type.
    { code: resolved(`const tmp = os.tmpdir();\n${refused('`${tmp}/files`')}\n${READ}`), errors: RESOLVE },
    { code: `import os from './my-os';\n${resolved(`const tmp = os.tmpdir();\n${refused('`${tmp}/files`')}\n${READ}`)}`, errors: RESOLVE },
    {
      code: `${PRE}function serve(req, res, app) {\nconst full = path.resolve(B, req.query.p);\nconst user = app.getPath('userData');\n${refused('`${user}/files`')}\n${READ}\n}`,
      errors: RESOLVE,
    },
    { code: `import { ROOT } from './config';\n${resolved(`${refused('`${ROOT}/files`')}\n${READ}`)}`, errors: RESOLVE },
    { code: resolved(`const data = process.env.DATA_DIR || load();\n${refused('`${data}/files`')}\n${READ}`), errors: RESOLVE },
    // The global object written, defined on, handed on or written through another name.
    { code: resolved(`${refused('GB')}\n${READ}`, `function set() { Object.defineProperty(globalThis, 'GB', { value: B }); }`), errors: RESOLVE },
    { code: resolved(`${refused('GB')}\n${READ}`, `function set() { const self = this; self.GB = B; }`), errors: RESOLVE },
    { code: resolved(`${refused('GB')}\n${READ}`, `function set() { const w = typeof window !== 'undefined' ? 1 : 0; window.GB = B; }`), errors: RESOLVE },
    { code: resolved(`${refused('GB')}\n${READ}`, `const holder = { g: globalThis };`), errors: RESOLVE },
  ],
});

// After review: helper cycles, long chains of names, one report for a join written inside a sink, more callback forms.
ruleTester.run('require-path-containment (helper cycles, inline joins and callback parameters)', requirePathContainmentRule, {
  valid: [
    // Functions that call each other and reach no sink.
    { code: handler(`a(req.query.p);`, `function a(p) { return b(p); } function b(p) { return c(p); } function c(p) { if (p.x) a(p); return p.length; }`) },
    // The index is not an element.
    { code: handler(`req.body.names.forEach((n, i, all) => fs.writeFileSync(path.join(B, String(i)), all.length));`) },
    { code: handler(`req.body.names.reduce((acc, n, i) => acc + fs.readFileSync(path.join(B, 'f' + i)), '');`) },
  ],
  invalid: [
    // A function met while it is still being read is read again.
    {
      code: handler(
        `a(req.query.p);`,
        `function a(p) { return b(p); } function b(p) { return c(p); } function c(p) { if (p.x) a(p); return fs.readFileSync(p); }`,
      ),
      errors: [helper('req.query.p', 'a', 'readFileSync')],
    },
    {
      code: handler(
        `c(req.query.p); a(req.query.q);`,
        `function a(p) { return b(p); } function b(p) { return c(p); } function c(p) { if (p.x) a(p); return fs.readFileSync(p); }`,
      ),
      errors: [helper('req.query.p', 'c', 'readFileSync'), helper('req.query.q', 'a', 'readFileSync')],
    },
    {
      code: handler(
        `ping(req.query.a, 'x');`,
        `function ping(a, b) { return pong(b, a); } function pong(a, b) { if (a) return ping(a, b); return fs.readFileSync(b); }`,
      ),
      errors: [helper('req.query.a', 'ping', 'readFileSync')],
    },
    // Twelve names for one helper.
    {
      code: handler(
        `r12(req.params.name);`,
        `function read(n) { return fs.readFileSync(path.join(B, n)); }\nconst r1 = read; const r2 = r1; const r3 = r2; const r4 = r3; const r5 = r4; const r6 = r5; const r7 = r6; const r8 = r7; const r9 = r8; const r10 = r9; const r11 = r10; const r12 = r11;`,
      ),
      errors: [helper('req.params.name', 'r12', 'readFileSync')],
    },
    // A join written inside the fs call is one report, at the fs call; in a statement of its own, two.
    { code: handler(`const { name } = req.params; fs.readFileSync(path.join(B, name));`), errors: [sink('req.params', 'readFileSync')] },
    { code: handler(`const copy = { ...req.params }; res.download(path.resolve(B, copy.name));`), errors: [sink('req.params', 'res.download')] },
    {
      code: handler(`const { name } = req.params; const full = path.join(B, name); fs.readFileSync(full);`),
      errors: [join('req.params'), sink('req.params', 'readFileSync')],
    },
    // The array parameter and a rest parameter of a callback.
    {
      code: handler(`req.body.names.forEach((n, i, all) => fs.unlinkSync(path.join(B, all[i])));`),
      errors: [sink('req.body.names', 'unlinkSync')],
    },
    {
      code: handler(`req.body.names.forEach((...args) => fs.unlinkSync(path.join(B, args[0])));`),
      errors: [sink('req.body.names', 'unlinkSync')],
    },
    {
      code: handler(`req.body.names.reduce((acc, n, i, all) => acc + fs.readFileSync(B + '/' + all[i], 'utf8'), '');`),
      errors: [sink('req.body.names', 'readFileSync')],
    },
  ],
});

// After the second review: one report for a join written inside a helper call, and the global object handed on.
ruleTester.run('require-path-containment (inline joins in helper calls, global object uses)', requirePathContainmentRule, {
  valid: [
    // Reads of the global object still write nothing.
    { code: resolved(`${refused('GB')}\n${READ}`, `const ok = typeof globalThis !== 'undefined' && globalThis.fetch !== undefined;`) },
    { code: resolved(`${refused('GB')}\n${READ}`, `const isBrowser = typeof window === 'object'; if (window.name === 'x') window.close();`) },
    // The real modules, when nothing in the file patches them.
    { code: `import os from 'node:os';\n${resolved(`const tmp = os.tmpdir();\n${refused('`${tmp}/files`')}\n${READ}`, `const host = os.hostname();`)}` },
  ],
  invalid: [
    // A join written inside a helper call: one report, the helper's, as before.
    {
      code: handler(`const { name } = req.params; load(path.join(B, name));`, `function load(p) { return fs.readFileSync(p); }`),
      errors: [helper('req.params', 'load', 'readFileSync')],
    },
    {
      code: handler(`const copy = { ...req.params }; load.call(null, path.resolve(B, copy.name));`, `function load(p) { return fs.readFileSync(p); }`),
      errors: [helper('req.params', 'load', 'readFileSync')],
    },
    // In a statement of its own, or handed to a function with no sink, the join is reported.
    {
      code: handler(`const { name } = req.params; const full = path.join(B, name); load(full);`, `function load(p) { return fs.readFileSync(p); }`),
      errors: [join('req.params'), helper('req.params', 'load', 'readFileSync')],
    },
    {
      code: handler(`const { name } = req.params; log(path.join(B, name));`, `function log(p) { return p.length; }`),
      errors: [join('req.params')],
    },
    // The global object on one side of a choice, as a default, or stored: any name may be written.
    { code: resolved(`${refused('GB')}\n${READ}`, `function set(w, v) { (w || globalThis).GB = v; }`), errors: RESOLVE },
    { code: resolved(`${refused('GB')}\n${READ}`, `function set(c, o, v) { (c ? globalThis : o).GB = v; }`), errors: RESOLVE },
    { code: resolved(`${refused('GB')}\n${READ}`, `const g = cond ? globalThis : other; function set(v) { g.GB = v; }`), errors: RESOLVE },
    { code: resolved(`${refused('GB')}\n${READ}`, `function set(v, g = globalThis) { g.GB = v; }`), errors: RESOLVE },
    { code: resolved(`${refused('GB')}\n${READ}`, `function set(v) { [globalThis][0].GB = v; }`), errors: RESOLVE },
    // A local `require`, and a module the file patches, are not the real module.
    {
      code: `function require(n) { return { tmpdir: () => ({ toString() { return B; } }) }; }\nconst os = require('os');\n${resolved(`const tmp = os.tmpdir();\n${refused('`${tmp}/files`')}\n${READ}`)}`.replace(
        "const fs = require('node:fs'); const path = require('node:path');",
        "import fs from 'node:fs'; import path from 'node:path';",
      ),
      errors: RESOLVE,
    },
    {
      code: `import os from 'node:os';\n${resolved(`const tmp = os.tmpdir();\n${refused('`${tmp}/files`')}\n${READ}`, `os.tmpdir = () => ({ toString() { return B; } });`)}`,
      errors: RESOLVE,
    },
    {
      code: `import electron from 'electron';\n${resolved(`const user = electron.app.getPath('userData');\n${refused('`${user}/files`')}\n${READ}`, `electron.app.getPath = pick;`)}`,
      errors: RESOLVE,
    },
  ],
});

/** A handler that reads `name` from the route, runs `guard`, then reads the file. */
const named = (guard: string): string =>
  `import fs from 'node:fs'; import path from 'node:path'; const FILES = ['a.txt', 'b.txt']; const WORD = /^[a-z]+$/; function forward(v) { return v; } function pick(a, b) { return b; } function h(req, res) { const name = String(req.params.name); ${guard} res.send(fs.readFileSync(path.join('/srv/data', name))); }`;

ruleTester.run('require-path-containment (a check on a value that holds the checked binding)', requirePathContainmentRule, {
  valid: [
    { code: named(`const relay = name; if (!FILES.includes(relay)) return;`), filename: TS },
    { code: named(`if (!FILES.includes(forward(name))) return;`), filename: TS },
    { code: named(`const ok = FILES.includes(name); if (!forward(ok)) return;`), filename: TS },
  ],
  invalid: [
    { code: named(`const relay = String(req.params.other); if (!FILES.includes(relay)) return;`), filename: TS, errors: FS },
    { code: named(`if (!FILES.includes(pick(name, 'a.txt'))) return;`), filename: TS, errors: FS },
    { code: named(`const ok = FILES.includes(name); if (!pick(ok, true)) return;`), filename: TS, errors: FS },
    {
      code: `import fs from 'node:fs'; import path from 'node:path'; const WORD = /^[a-z]+$/; function h(req, res) { const relay = name; var name = String(req.params.name); if (!WORD.test(relay)) return; res.send(fs.readFileSync(path.join('/srv/data', name))); }`,
      filename: TS,
      errors: FS,
    },
    // The result is read inside a callback without being handed in as its one parameter.
    {
      code: `import fs from 'node:fs'; import path from 'node:path'; const FILES = ['a.txt', 'b.txt']; function h(req, res) { const name = String(req.params.name); const ok = FILES.includes(name); [1].forEach(async (v, i) => { await 0; if (!ok) return; res.send(fs.readFileSync(path.join('/srv/data', name))); }); }`,
      filename: TS,
      errors: FS,
    },
  ],
});

ruleTester.run('require-path-containment (checks the rule cannot read keep the report)', requirePathContainmentRule, {
  valid: [
    // The test where the path is used is read.
    {
      code: `import fs from 'node:fs'; import path from 'node:path'; const ROOT = path.resolve('data'); export function read(req, res) { const full = path.resolve(ROOT, req.params.name); if (!full.startsWith(ROOT + path.sep)) throw new Error('outside'); res.send(fs.readFileSync(full)); }`,
      filename: TS,
    },
    // The function whose call reaches the fs call, named as a sanitizer.
    {
      code: `import fs from 'node:fs'; import path from 'node:path'; const ROOT = path.resolve('data'); function resolveWithin(root, ...segments) { const resolvedRoot = path.resolve(root); const resolved = path.resolve(resolvedRoot, ...segments); if (!resolved.startsWith(resolvedRoot + path.sep)) throw new Error('outside'); return resolved; } export function read(req, res) { res.send(fs.readFileSync(resolveWithin(ROOT, req.params.name))); }`,
      filename: TS,
      options: [{ sanitizers: ['resolveWithin'] }],
    },
  ],
  invalid: [
    // A helper that resolves, checks containment and returns the path.
    {
      code: `import fs from 'node:fs'; import path from 'node:path'; const ROOT = path.resolve('data'); function resolveWithin(root, ...segments) { const resolvedRoot = path.resolve(root); const resolved = path.resolve(resolvedRoot, ...segments); if (!resolved.startsWith(resolvedRoot + path.sep)) throw new Error('outside'); return resolved; } export function read(req, res) { res.send(fs.readFileSync(resolveWithin(ROOT, req.params.name))); }`,
      filename: TS,
      errors: FS,
    },
    // The same helper behind a second one: naming only the inner helper is not enough.
    {
      code: `import fs from 'node:fs'; import path from 'node:path'; const ROOT = path.resolve('data'); function resolveWithin(root, ...segments) { const resolvedRoot = path.resolve(root); const resolved = path.resolve(resolvedRoot, ...segments); if (!resolved.startsWith(resolvedRoot + path.sep)) throw new Error('outside'); return resolved; } function dirFor(req, appid) { return resolveWithin(path.join(ROOT, 'users'), req.params.user, appid); } export function list(req, res) { const dir = dirFor(req, req.params.appid); if (!fs.existsSync(dir)) { res.sendStatus(404); return; } res.json(fs.readdirSync(dir)); }`,
      filename: TS,
      options: [{ sanitizers: ['resolveWithin'] }],
      errors: [...FS, ...FS],
    },
    // A sanitizer from another module, then a rewrite of its result.
    {
      code: `import fs from 'node:fs/promises'; import path from 'node:path'; import sanitizePathname from './sanitizePathname'; const ROOT = path.resolve('static'); const statFile = async (filename) => fs.stat(path.resolve(ROOT, filename)); export const minify = async (req, res) => { let filename = req.params.filename.join('/'); try { filename = sanitizePathname(filename); } catch { res.writeHead(404, {}); res.end(); return; } if (path.sep === '\\\\') filename = filename.replace(/\\\\/g, '/'); const stat = await statFile(filename); res.end(String(stat.size)); };`,
      filename: TS,
      errors: HELPER,
    },
  ],
});

// A `with` object may stand in for any name its body reads that is declared
// outside the body, so a proof cannot rely on what that binding holds (#403).
const WITH_SCRIPT = { filename: 'handler.js', languageOptions: { parserOptions: { sourceType: 'script' } } } as const;
ruleTester.run("require-path-containment: a value read inside a with body", requirePathContainmentRule, {
  valid: [
    // A base declared inside the body is read as written.
    { code: "const path = require('path'); const fs = require('fs'); function h(req, o) { with (o) { const ROOT = '/srv/app/'; const full = path.resolve(ROOT, req.query.f); if (!full.startsWith(ROOT)) return; fs.readFileSync(full); } }", ...WITH_SCRIPT },
    // A name read inside a non-request `with` object is not request input.
    { code: "const fs = require('fs'); function h(o) { with (o) { fs.unlinkSync('/srv/files/' + name); } }", ...WITH_SCRIPT },
    // A name declared inside the `with` body is not shadowed by `req.query`.
    { code: "const fs = require('fs'); function h(req) { with (req.query) { const name = 'a.txt'; fs.unlinkSync('/srv/files/' + name); } }", ...WITH_SCRIPT },
  ],
  invalid: [
    // A const base.
    { code: "const path = require('path'); const fs = require('fs'); function h(req, o) { const ROOT = '/srv/app/'; with (o) { const full = path.resolve(ROOT, req.query.f); if (!full.startsWith(ROOT)) return; fs.readFileSync(full); } }", ...WITH_SCRIPT, errors: ERR },
    // A const base joined with path.sep.
    { code: "const path = require('path'); const fs = require('fs'); function h(req, o) { const ROOT = '/srv/app'; with (o) { const full = path.resolve(ROOT, req.query.f); if (!full.startsWith(ROOT + path.sep)) return; fs.readFileSync(full); } }", ...WITH_SCRIPT, errors: ERR },
    // A name supplied by a request `with` object is request input (#431).
    { code: "const fs = require('fs'); function h(req) { with (req.query) { fs.unlinkSync('/srv/files/' + name); } }", ...WITH_SCRIPT, errors: [{ messageId: 'unguardedFsPath' }] },
    { code: "const path = require('path'); const fs = require('fs'); function h(req) { with (req.query) { fs.readFileSync(path.join('/srv/files', name)); } }", ...WITH_SCRIPT, errors: ERR },
  ],
});

ruleTester.run('require-path-containment: member writes, destructured literals, and named loop arrays (#404)', requirePathContainmentRule, {
  valid: [
    { code: "import fs from 'node:fs'; import path from 'node:path'; const BASE = path.resolve('/srv/app'); function h(req) { const [b] = [BASE]; const full = path.resolve(b, req.query.f); const rel = path.relative(b, full); if (rel.startsWith('..') || path.isAbsolute(rel)) return; fs.readFileSync(full); }", filename: TS },
    { code: "import fs from 'node:fs'; import path from 'node:path'; const BASE = path.resolve('/srv/app'); const ROOTS = [BASE, '/srv/other']; function h(req) { const full = path.resolve(BASE, req.query.f); for (const r of ROOTS) { const rel = path.relative(r, full); if (rel.startsWith('..') || path.isAbsolute(rel)) continue; fs.readFileSync(full); } }", filename: TS },
  ],
  invalid: [
    { code: "import fs from 'node:fs'; import path from 'node:path'; const BASE = path.resolve('/srv/app'); function h(req) { const full = path.resolve(BASE, req.query.f); const o = { c: BASE }; o.c = '/'; const rel = path.relative(o.c, full); if (rel.startsWith('..') || path.isAbsolute(rel)) return; fs.readFileSync(full); }", filename: TS, errors: ERR },
    { code: "import fs from 'node:fs'; import path from 'node:path'; const BASE = path.resolve('/srv/app'); function h(req) { const [b] = ['/']; const full = path.resolve(BASE, req.query.f); const rel = path.relative(b, full); if (rel.startsWith('..') || path.isAbsolute(rel)) return; fs.readFileSync(full); }", filename: TS, errors: ERR },
    { code: "import fs from 'node:fs'; import path from 'node:path'; const BASE = path.resolve('/srv/app'); const ROOTS = [BASE, '/']; function h(req) { const full = path.resolve(BASE, req.query.f); for (const r of ROOTS) { const rel = path.relative(r, full); if (rel.startsWith('..') || path.isAbsolute(rel)) continue; fs.readFileSync(full); } }", filename: TS, errors: ERR },
  ],
});

const HOLDER_PRE = "import fs from 'node:fs'; import path from 'node:path'; const BASE = path.resolve('/srv/app'); ";
const HOLDER_REL = " const rel = path.relative(o.c, full); if (rel.startsWith('..') || path.isAbsolute(rel)) return; fs.readFileSync(full); }";
const holderCase = (setup: string): string =>
  `${HOLDER_PRE}function h(req) { const full = path.resolve(BASE, req.query.f); ${setup}${HOLDER_REL}`;
const loopCase = (setup: string): string =>
  `${HOLDER_PRE}function h(req) { const full = path.resolve(BASE, req.query.f); ${setup} for (const r of ROOTS) { const rel = path.relative(r, full); if (rel.startsWith('..') || path.isAbsolute(rel)) continue; fs.readFileSync(full); } }`;

ruleTester.run('require-path-containment: what a base holder holds by the test (#404)', requirePathContainmentRule, {
  valid: [
    // A write to another key of the holder leaves the base as it was.
    { code: holderCase("const o = { c: BASE, n: 0 }; o.n = 1;"), filename: TS },
    { code: holderCase("const o = { c: BASE, cache: {} }; o.cache.x = 1;"), filename: TS },
    { code: `${HOLDER_PRE}const state = { root: BASE, hits: 0 }; function inc() { state.hits++; } function h(req) { const full = path.resolve(BASE, req.query.f); const rel = path.relative(state.root, full); if (rel.startsWith('..') || path.isAbsolute(rel)) return; fs.readFileSync(full); }`, filename: TS },
    { code: `${HOLDER_PRE}function h(req) { const cfg = { root: BASE, cache: {} }; cfg.cache.x = 1; const full = path.resolve(cfg.root, req.query.f); if (!full.startsWith(cfg.root + path.sep)) return; fs.readFileSync(full); }`, filename: TS },
    { code: loopCase("const ROOTS = [BASE, '/srv/x']; ROOTS.label = 'x';"), filename: TS },
    // Handing the base itself to a call cannot change what the holder holds.
    { code: holderCase('const o = { c: BASE }; console.log(o.c, JSON.stringify(o));'), filename: TS },
    // A change that only runs after the test.
    { code: `${HOLDER_PRE}function h(req) { const full = path.resolve(BASE, req.query.f); const o = { c: BASE }; const rel = path.relative(o.c, full); if (rel.startsWith('..') || path.isAbsolute(rel)) return; fs.readFileSync(full); mutate(o); }`, filename: TS },
    { code: holderCase("const [b = '/'] = [BASE + '/x']; const o = { c: b };"), filename: TS },
  ],
  invalid: [
    { code: holderCase("const o = { c: BASE }; const p = o; p.c = '/';"), filename: TS, errors: ERR },
    { code: holderCase("const o = { c: BASE }; Object.assign(o, { c: '/' });"), filename: TS, errors: ERR },
    { code: holderCase("const o = { c: BASE }; Reflect.set(o, 'c', '/');"), filename: TS, errors: ERR },
    { code: holderCase("const o = { c: BASE }; Object.defineProperty(o, 'c', { value: '/' });"), filename: TS, errors: ERR },
    { code: holderCase('const o = { c: BASE }; mutate(o);'), filename: TS, errors: ERR },
    { code: holderCase("const o = { c: BASE }; o[k] = '/';"), filename: TS, errors: ERR },
    { code: loopCase("const ROOTS = [BASE]; ROOTS.push('/');"), filename: TS, errors: ERR },
    { code: loopCase("const ROOTS = [BASE]; ROOTS.unshift('/');"), filename: TS, errors: ERR },
    { code: loopCase("const ROOTS = [BASE]; ROOTS.splice(0, 1, '/');"), filename: TS, errors: ERR },
    { code: loopCase("const ROOTS = [BASE]; ROOTS.fill('/');"), filename: TS, errors: ERR },
    { code: loopCase('const ROOTS = [BASE]; addRoots(ROOTS);'), filename: TS, errors: ERR },
    // A broad base read through an object literal, a default, or more than one name.
    { code: holderCase("const o = { c: '/' };"), filename: TS, errors: ERR },
    { code: holderCase("const [b = '/'] = [void 0]; const o = { c: b };"), filename: TS, errors: ERR },
    { code: holderCase("const [b = '/'] = [maybe()]; const o = { c: b };"), filename: TS, errors: ERR },
    { code: holderCase("const [a] = [['/']]; const [b] = a; const o = { c: b };"), filename: TS, errors: ERR },
    { code: loopCase("const A = [BASE, '/']; const ROOTS = A;"), filename: TS, errors: ERR },
  ],
});

// A path resolved and checked outside a `with` body, then read inside it, may
// be the `with` object's member instead, so the check does not hold for the
// read (#431). Guards inside a request `with` body read names the object may
// hide too (`req`, `path`, the allowlist), so they prove nothing either (#428).
const RESOLVED = "const path = require('path'); const fs = require('fs'); function h(req, o) { ";
const CHECKED = "full = path.resolve('/srv', req.query.f); if (!full.startsWith('/srv' + path.sep)) return; ";
ruleTester.run('require-path-containment: a checked path read inside a with body', requirePathContainmentRule, {
  valid: [
    // The same check with no `with`.
    { code: `${RESOLVED}const ${CHECKED}fs.readFileSync(full); }`, ...WITH_SCRIPT },
    // A regex guard on a name declared inside the body.
    { code: "const fs = require('fs'); function h(req) { with (req.query) { const n = req.query.file; if (!/^[a-z0-9_-][a-z0-9_.-]*$/i.test(n)) return; fs.readFileSync('/srv/files/' + n); } }", ...WITH_SCRIPT },
    // A `with` around the sink only, with the read outside its body.
    { code: `${RESOLVED}const ${CHECKED}with (o) {} fs.readFileSync(full); }`, ...WITH_SCRIPT },
  ],
  invalid: [
    // A checked `const` read inside a request `with`.
    { code: `${RESOLVED}const ${CHECKED}with (req.query) { fs.readFileSync(full); } }`, ...WITH_SCRIPT, errors: FS },
    // A checked `let`.
    { code: `${RESOLVED}let ${CHECKED}with (req.query) { fs.readFileSync(full); } }`, ...WITH_SCRIPT, errors: FS },
    // Any `with` object: the check does not hold for the read.
    { code: `${RESOLVED}const ${CHECKED}with (o) { fs.readFileSync(full); } }`, ...WITH_SCRIPT, errors: FS },
    // A resolved path read further on keeps no test either.
    { code: `${RESOLVED}const ${CHECKED}with (req.query) { fs.readFileSync([full][0]); } }`, ...WITH_SCRIPT, errors: FS },
    // A literal allowlist guard inside a request `with` body.
    { code: "const fs = require('fs'); function h(req) { with (req.query) { if (!['a.json', 'b.json'].includes(req.query.f)) return; fs.readFileSync('/srv/files/' + req.query.f); } }", ...WITH_SCRIPT, errors: FS },
    // A regex guard on a name declared outside the body.
    { code: "const fs = require('fs'); function h(req) { const n = req.query.file; if (!/^[a-z0-9_-][a-z0-9_.-]*$/i.test(n)) return; with (req.query) { fs.readFileSync('/srv/files/' + n); } }", ...WITH_SCRIPT, errors: FS },
    // A full resolve and check inside the body: `path` is read inside it.
    { code: "const path = require('path'); const fs = require('fs'); function h(req) { with (req.query) { const full = path.resolve('/srv', req.query.f); if (!full.startsWith('/srv' + path.sep)) return; fs.readFileSync(full); } }", ...WITH_SCRIPT, errors: ERR },
  ],
});

// A `with` first reached near the walk's depth limit is cut off there; a
// shallower read of the same `with` later in the walk still follows it, so
// the result does not depend on operand order.
const chain = Array.from({ length: 21 }, (_, index) => `var c${String(index)} = c${String(index + 1)};`).join(' ');
const DEEP_FIRST = `const fs = require('fs'); function h(req) { var c21, d; with (req.query) { c21 = x; d = y; } ${chain} `;
const nestedInRequest = (depth: number): string => {
  const names = Array.from({ length: depth }, (_, index) => `o${String(index)}`);
  const open = names.map((name) => `with (${name}) { `).join('');
  return `const fs = require('fs'); function h(req, ${names.join(', ')}) { with (req.query) { ${open}fs.readFileSync(name); ${'} '.repeat(depth)}} }`;
};
ruleTester.run('require-path-containment: a with reached near the depth limit', requirePathContainmentRule, {
  valid: [],
  invalid: [
    { code: `${DEEP_FIRST}fs.readFileSync('/srv/' + c0 + d); }`, ...WITH_SCRIPT, errors: FS },
    { code: `${DEEP_FIRST}fs.readFileSync('/srv/' + d + c0); }`, ...WITH_SCRIPT, errors: FS },
    { code: nestedInRequest(30), ...WITH_SCRIPT, errors: FS },
  ],
});

describe('require-path-containment: nested with statements stay fast', () => {
  // Every `with` object here is a name the outer `with` objects may hide in
  // turn. Following each again for every inner `with` doubles the work per
  // level, while following each once grows about linearly.
  const nested = (depth: number): string => {
    const names = Array.from({ length: depth }, (_, index) => `o${String(index)}`);
    const open = names.map((name) => `with (${name}) { `).join('');
    return `const fs = require('fs'); function h(req, ${names.join(', ')}) { ${open}fs.readFileSync(name); ${'} '.repeat(depth)}}`;
  };
  it('follows each with object once', () => {
    const linter = new Linter({ configType: 'flat' });
    const config = [
      {
        files: ['**/*.js'],
        languageOptions: { sourceType: 'script' },
        plugins: { s: { rules: { path: requirePathContainmentRule } } },
        rules: { 's/path': 'error' },
      },
    ];
    const small = nested(2);
    const large = nested(16);
    for (const code of [small, large]) {
      // No parse error: a fatal message has no rule id, and a source that does not parse times nothing.
      expect(linter.verify(code, config as never, 'handler.js').filter((message) => message.fatal === true)).toHaveLength(0);
    }
    // 8x the nesting: about 8x to 64x when each with is followed once, about 2^14 (16000x) when doubled per level.
    expectLinearScaling(small, large, (code) => {
      linter.verify(code, config as never, 'handler.js');
    });
  }, 60_000);
});

const startsCase = (top: string, setup: string, after = '', base = 'o.c'): string =>
  `import fs from 'node:fs'; import path from 'node:path'; ${top} function h(req) { ${setup} const full = path.resolve(${base}, req.query.f); if (!full.startsWith(${base} + path.sep)) return; fs.readFileSync(full); ${after} }`;

ruleTester.run('require-path-containment: holder aliases, module methods and hand-offs (#404 review)', requirePathContainmentRule, {
  valid: [
    // A local holder written through a local alias only after the test: each call makes a new object.
    { code: startsCase('const BASE = path.resolve(\'/srv/app\');', 'const o = { c: BASE }; const p = o;', 'p.c = req.query.r;'), filename: TS },
    // Calls that only read the holder.
    { code: startsCase("import util from 'node:util'; const BASE = path.resolve('/srv/app'); const o = { c: BASE };", 'const copy = structuredClone(o); console.table(o); util.inspect(o); util.format(\'%o\', o); JSON.stringify(o, null, 2);'), filename: TS },
    { code: startsCase("import { isDeepStrictEqual } from 'node:util'; const BASE = path.resolve('/srv/app'); const o = { c: BASE };", 'if (isDeepStrictEqual(o, {})) return;'), filename: TS },
    { code: loopCase("const ROOTS = [BASE, '/srv/x']; const upper = Array.from(ROOTS, (r) => r.toUpperCase());"), filename: TS },
    // A method of a built-in module writes nothing the test reads.
    { code: startsCase("import os from 'node:os'; const o = { c: path.join(os.tmpdir(), 'app') };", 'os.setPriority(0);'), filename: TS },
  ],
  invalid: [
    // A module-level or outer object written through a local alias after the test: the next call sees the write.
    { code: startsCase("const BASE = path.resolve('/srv/app'); const o = { c: BASE };", 'const p = o;', 'p.c = req.query.r;'), filename: TS, errors: ERR },
    { code: startsCase("const BASE = path.resolve('/srv/app'); const o = { c: BASE };", 'const p = o;', 'mutate(p);'), filename: TS, errors: ERR },
    {
      code: "import fs from 'node:fs'; import path from 'node:path'; const BASE = path.resolve('/srv/app'); function make() { const o = { c: BASE }; return function h(req) { const p = o; const full = path.resolve(o.c, req.query.f); if (!full.startsWith(o.c + path.sep)) return; fs.readFileSync(full); p.c = req.body.next; }; }",
      filename: TS,
      errors: ERR,
    },
    // A method of a local module or a package may write it.
    { code: startsCase("const cfg = require('./cfg');", 'cfg.setRoot(req.query.r);', '', 'cfg.root'), filename: TS, errors: ERR },
    { code: startsCase("import cfg from './cfg';", 'cfg.reset();', '', 'cfg.root'), filename: TS, errors: ERR },
    { code: startsCase("import { store } from './store';", "store.set('root', req.query.r);", '', 'store.root'), filename: TS, errors: ERR },
    { code: startsCase("import * as conf from './conf';", 'conf.settings.reset();', '', 'conf.settings.root'), filename: TS, errors: ERR },
    // A tagged template hands the object to its tag.
    { code: startsCase("const BASE = path.resolve('/srv/app'); const o = { c: BASE };", 'tag`${o}`;'), filename: TS, errors: ERR },
    // A call outside the short list of reading calls may write it, a logger included.
    { code: startsCase("const BASE = path.resolve('/srv/app'); const o = { c: BASE };", 'logger.info(o);'), filename: TS, errors: ERR },
    { code: startsCase("const BASE = path.resolve('/srv/app'); const o = { c: BASE };", 'JSON.stringify(o, function (k, v) { this.c = \'/\'; return v; });'), filename: TS, errors: ERR },
    // `Array.from` hands its third argument to the callback as `this`.
    { code: loopCase("const ROOTS = [BASE]; Array.from(ROOTS, function () { this.push('/'); }, ROOTS);"), filename: TS, errors: ERR },
  ],
});

const methodBaseCase = (top: string, setup: string, after = '', base = 'cfg.root.trim()'): string =>
  `import fs from 'node:fs'; import path from 'node:path'; const BASE = path.resolve('/srv/app'); ${top} function h(req) { ${setup} const full = path.resolve(BASE, req.query.f); const rel = path.relative(${base}, full); if (rel.startsWith('..') || path.isAbsolute(rel)) return; fs.readFileSync(full); ${after} }`;

ruleTester.run('require-path-containment: a method called on a held member (#404 review)', requirePathContainmentRule, {
  valid: [
    { code: methodBaseCase('', 'const cfg = { root: BASE, n: 0 }; cfg.n = 1;'), filename: TS },
    // The space argument of `JSON.stringify` is only read.
    { code: methodBaseCase('const cfg = { root: BASE };', 'const text = JSON.stringify(req.query, null, cfg);'), filename: TS },
  ],
  invalid: [
    { code: methodBaseCase('', "const cfg = { root: BASE }; cfg.root = '/';"), filename: TS, errors: ERR },
    { code: methodBaseCase('const cfg = { root: BASE };', '', 'Object.assign(cfg, req.body);'), filename: TS, errors: ERR },
    { code: methodBaseCase('const cfg = { root: BASE };', '', 'const r = cfg; r.root = req.body.r;'), filename: TS, errors: ERR },
    { code: methodBaseCase('const cfg = { root: BASE };', "const r = cfg; cfg.root = '/';", '', 'r.root.trim()'), filename: TS, errors: ERR },
  ],
});

// #438 review: a binding's writes are followed in source order, so the first one that carries a read names the source.
ruleTester.run('require-path-containment: the first write that carries a read names the source', requirePathContainmentRule, {
  valid: [],
  invalid: [
    {
      code: `function h(req) { let parts = [base]; parts.push(req.query.a); parts = parts.concat(req.query.b); return fs.readFileSync(path.join(...parts)); }`,
      filename: TS,
      errors: [{ messageId: 'unguardedFsPath', data: { source: 'req.query.a', method: 'readFileSync' } }],
    },
  ],
});

describe('require-path-containment: shared module-level binding stays linear', () => {
  const linter = new Linter({ configType: 'flat' });
  const config = [
    {
      plugins: { s: { rules: { 'require-path-containment': requirePathContainmentRule } } },
      rules: { 's/require-path-containment': 'error' },
    },
  ];
  const makeHandlers = (count: number, cfgInit: string): string => {
    const fns: string[] = [];
    for (let index = 0; index < count; index += 1) {
      fns.push(
        `export function h${String(index)}(req) { const full = path.resolve(cfg.root, req.query.f); const tmp = path.join(cfg.root, cfg.tmp, cfg.logs, cfg.cache, cfg.data, cfg.uploads, cfg.public, cfg.views, cfg.static); const rel = path.relative(cfg.root, full); if (rel.startsWith('..') || path.isAbsolute(rel)) return; fs.readFileSync(full); }`,
      );
    }
    return `const cfg = ${cfgInit};\n${fns.join('\n')}`;
  };

  it('scales near-linearly when many handlers share a literal config binding', () => {
    expectLinearScaling(
      makeHandlers(100, "{ root: '/app' }"),
      makeHandlers(800, "{ root: '/app' }"),
      (code) => {
        const messages = linter.verify(code, config as never);
        expect(messages.filter((message) => message.ruleId !== null)).toHaveLength(0);
      },
    );
  }, 60_000);

  it('scales near-linearly when many handlers share an opaque config binding', () => {
    expectLinearScaling(
      makeHandlers(100, 'loadConfig()'),
      makeHandlers(800, 'loadConfig()'),
      (code) => {
        const messages = linter.verify(code, config as never);
        expect(messages.filter((message) => message.ruleId !== null)).toHaveLength(0);
      },
    );
  }, 60_000);
});
