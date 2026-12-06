import { ruleTester, workspacePath } from '@noctcore/eslint-test-utils';

import { noRendererSettingToFsRule } from '../../src/rules/no-renderer-setting-to-fs';

const MAIN = 'src/main/avatar.ts';
const STORE = [{ sources: [{ object: 'store', method: 'get' }] }];
const LOADER = [{ sources: [{ function: 'loadSettings' }] }];
const KEYED = [{ sources: [{ object: 'store', method: 'get', keys: ['theme.*', 'customAvatarPath'] }] }];
const GETTER = [{ sources: [{ function: 'getSetting', returns: 'value' as const }] }];
const GETTER_KEYED = [{ sources: [{ function: 'getSetting', returns: 'value' as const, keys: ['paths.*'] }] }];
const ALLOWLIST = [{ sources: [{ object: 'store', method: 'get' }], sanitizers: ['includes'] }];
const GUARDED = [
  { sources: [{ object: 'store', method: 'get' }], sanitizers: ['assertInside', 'isInside'] },
];

const FS = `import fs from 'node:fs';\nimport path from 'node:path';\n`;
const ERROR = { messageId: 'settingToFs' as const };

ruleTester.run('no-renderer-setting-to-fs', noRendererSettingToFsRule, {
  valid: [
    // Without sources the rule has nothing to follow.
    { code: `${FS}fs.readFile(store.get('customAvatarPath'), cb);`, filename: MAIN },
    // The renderer side of the shape: it writes the setting through IPC.
    {
      code: `import { ipcRenderer } from 'electron';\nexport const setAvatar = (file: string) => ipcRenderer.invoke('settings:set', 'customAvatarPath', file);`,
      filename: 'src/renderer/settings.ts',
      options: STORE,
    },
    // The main-process handler that stores it touches no file.
    {
      code: `import { ipcMain } from 'electron';\nipcMain.handle('settings:set', (_event, key: string, value: unknown) => store.set(key, value));`,
      filename: 'src/main/ipc.ts',
      options: STORE,
    },
    // Contained: resolve under a base and test the result.
    {
      code: `${FS}export async function readAvatar() {\n  const file = store.get('customAvatarPath');\n  const full = path.resolve(AVATAR_DIR, file);\n  if (!full.startsWith(AVATAR_DIR + path.sep)) throw new Error('outside');\n  return fs.promises.readFile(full);\n}`,
      filename: MAIN,
      options: STORE,
    },
    // Contained: `path.relative` guard, then a normalized copy.
    {
      code: `${FS}function read() {\n  const full = path.join(BASE, store.get('theme.backgroundImage'));\n  const rel = path.relative(BASE, full);\n  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;\n  return fs.readFileSync(full);\n}`,
      filename: MAIN,
      options: STORE,
    },
    // Contained in the positive form.
    {
      code: `${FS}function read() {\n  const full = path.resolve(BASE, store.get('x'));\n  if (full.startsWith(BASE + path.sep)) fs.readFileSync(full);\n}`,
      filename: MAIN,
      options: STORE,
    },
    // `path.basename` keeps a file sink inside the base: `..` or `.` there names a directory, which a file read refuses.
    {
      code: `${FS}function read() {\n  const name = path.basename(store.get('customAvatarPath'));\n  return fs.readFileSync(path.join(AVATAR_DIR, name));\n}`,
      filename: MAIN,
      options: STORE,
    },
    {
      code: `import { readFile } from 'fs/promises';\nimport { basename, join } from 'path';\nasync function read() {\n  return readFile(join(AVATAR_DIR, basename(store.get('customAvatarPath'))));\n}`,
      filename: MAIN,
      options: STORE,
    },
    // A helper that returns a checked path ends the chain.
    {
      code: `${FS}function read() {\n  const safe = resolveInside(AVATAR_DIR, store.get('customAvatarPath'));\n  return fs.readFileSync(safe);\n}`,
      filename: MAIN,
      options: STORE,
    },
    // An assert-style sanitizer before the sink.
    {
      code: `${FS}function read() {\n  const file = store.get('customAvatarPath');\n  assertInside(AVATAR_DIR, file);\n  return fs.readFileSync(file);\n}`,
      filename: MAIN,
      options: GUARDED,
    },
    {
      code: `${FS}function read() {\n  const file = store.get('customAvatarPath');\n  if (!isInside(AVATAR_DIR, file)) return;\n  return fs.readFileSync(file);\n}`,
      filename: MAIN,
      options: GUARDED,
    },
    // A store that is not configured.
    { code: `${FS}fs.readFileSync(cache.get('lastFile'));`, filename: MAIN, options: STORE },
    { code: `${FS}fs.readFileSync(store.load('lastFile'));`, filename: MAIN, options: STORE },
    // A key that is not listed, or one the rule cannot read.
    { code: `${FS}fs.readFileSync(store.get('downloads.folder'));`, filename: MAIN, options: KEYED },
    { code: `${FS}fs.readFileSync(store.get(key));`, filename: MAIN, options: KEYED },
    {
      code: `${FS}const { exportDir } = loadSettings();\nfs.readFileSync(exportDir);`,
      filename: MAIN,
      options: [{ sources: [{ function: 'loadSettings', keys: ['customAvatarPath'] }] }],
    },
    // A `let` is not followed.
    {
      code: `${FS}function read() {\n  let file = store.get('customAvatarPath');\n  file = DEFAULT_AVATAR;\n  return fs.readFileSync(file);\n}`,
      filename: MAIN,
      options: STORE,
    },
    // Not followed across functions.
    {
      code: `${FS}const file = store.get('customAvatarPath');\nexport function read() {\n  return fs.readFileSync(file);\n}`,
      filename: MAIN,
      options: STORE,
    },
    {
      code: `${FS}export function read(file: string) {\n  return fs.readFileSync(file);\n}\nread(store.get('customAvatarPath'));`,
      filename: MAIN,
      options: STORE,
    },
    // A property written later is not followed.
    {
      code: `${FS}function read() {\n  const paths = {} as Record<string, string>;\n  paths.avatar = store.get('customAvatarPath');\n  return fs.readFileSync(paths.avatar);\n}`,
      filename: MAIN,
      options: STORE,
    },
    // The value reaches a call that is not a sink, or a non-path argument.
    { code: `${FS}log.info(store.get('customAvatarPath'));`, filename: MAIN, options: STORE },
    {
      code: `${FS}fs.writeFileSync(SETTINGS_FILE, store.get('customAvatarPath'));`,
      filename: MAIN,
      options: STORE,
    },
    { code: `${FS}fs.readFileSync(path.dirname(store.get('x')));`, filename: MAIN, options: STORE },
    // A `readFile` that is not `fs`.
    { code: `function readFile(p: string) {}\nreadFile(store.get('x'));`, filename: MAIN, options: STORE },
    // Another `shell` method, and Electron's other exports.
    {
      code: `import { shell } from 'electron';\nshell.beep();\nshell.openExternal(store.get('homepage'));`,
      filename: MAIN,
      options: STORE,
    },
    // allowIn skips the file.
    {
      code: `${FS}fs.readFileSync(store.get('x'));`,
      filename: workspacePath('apps', 'desktop', 'src', 'main', 'migrate.ts'),
      options: [{ ...STORE[0], allowIn: ['apps/desktop/src/main/migrate.ts'] }],
    },
    // A getter source only counts for the keys listed.
    { code: `${FS}fs.readFileSync(getSetting('theme'));`, filename: MAIN, options: GETTER_KEYED },
    { code: `${FS}fs.readFileSync(getSetting(key));`, filename: MAIN, options: GETTER_KEYED },
    // A loader-mode function returns an object: the call itself is not a path.
    { code: `${FS}fs.readFileSync(String(getSetting));`, filename: MAIN, options: GETTER },
    // An allowlist check through a sanitizer named `includes`.
    {
      code: `${FS}function read() {\n  const name = store.get('theme');\n  if (!THEMES.includes(name)) return;\n  return fs.readFileSync(path.join(THEME_DIR, name));\n}`,
      filename: MAIN,
      options: ALLOWLIST,
    },
    // Both tainted operands contained.
    {
      code: `${FS}function read() {\n  const a = path.join(BASE, store.get('a'));\n  const b = path.join(BASE, store.get('b'));\n  if (!a.startsWith(BASE + path.sep) || !b.startsWith(BASE + path.sep)) return;\n  fs.copyFileSync(a, b);\n}`,
      filename: MAIN,
      options: STORE,
    },
    // A containment test that decides whether the read runs, against a base that ends in a separator.
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read() {\nconst full = path.resolve(BASE, store.get('x'));\nif (full.startsWith(BASE + path.sep)) return fs.readFileSync(full);\n}",
      filename: MAIN,
      options: STORE,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read() {\nconst full = path.resolve(BASE, store.get('x'));\nreturn full.startsWith(BASE + path.sep) && fs.readFileSync(full);\n}",
      filename: MAIN,
      options: STORE,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read() {\nconst full = path.resolve(BASE, store.get('x'));\nconst rel = path.relative(BASE, full);\nif (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return;\nreturn fs.readFileSync(full);\n}",
      filename: MAIN,
      options: STORE,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read() {\nconst full = path.resolve(BASE, store.get('x'));\nconst ok = full.startsWith(BASE + path.sep);\nif (!ok) return;\nreturn fs.readFileSync(full);\n}",
      filename: MAIN,
      options: STORE,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read() {\nconst full = path.resolve('/srv/data', store.get('x'));\nif (!full.startsWith('/srv/data/')) return;\nreturn fs.readFileSync(full);\n}",
      filename: MAIN,
      options: STORE,
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read() {\nconst full = path.resolve(BASE, store.get('x'));\nif (path.relative(BASE,full) === '..' || path.relative(BASE, full).startsWith('..' + path.sep) || path.isAbsolute(path.relative(BASE, full))) return;\nreturn fs.readFileSync(full);\n}",
      filename: MAIN,
      options: STORE,
    },
  ],
  invalid: [
    // The acceptance shape: the main process reads the setting back and reads the file.
    {
      code: `import fs from 'node:fs/promises';\nimport { ipcMain } from 'electron';\nipcMain.handle('avatar:load', async () => {\n  const file = store.get('customAvatarPath');\n  return fs.readFile(file);\n});`,
      filename: MAIN,
      options: STORE,
      errors: [{ ...ERROR, line: 5 }],
    },
    // Through `path.join` and a template literal.
    {
      code: `${FS}function read() {\n  const file = store.get('theme.backgroundImage');\n  const full = path.join(THEMES_DIR, \`\${file}.png\`);\n  return fs.readFileSync(full);\n}`,
      filename: MAIN,
      options: KEYED,
      errors: [ERROR],
    },
    // A containment test on the raw value is not one on the built path.
    {
      code: `${FS}function read() {\n  const file = store.get('x');\n  if (file.startsWith('.')) return;\n  return fs.readFileSync(path.join(BASE, file));\n}`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    // A test after the sink is too late.
    {
      code: `${FS}function read() {\n  const full = path.resolve(BASE, store.get('x'));\n  const data = fs.readFileSync(full);\n  if (!full.startsWith(BASE)) throw new Error('outside');\n  return data;\n}`,
      filename: MAIN,
      options: STORE,
      errors: [{ ...ERROR, line: 5 }],
    },
    // `this.store`, `await`, `??` and string concatenation.
    {
      code: `${FS}class Avatars {\n  async read() {\n    const dir = (await this.store.get('exportDir')) ?? DEFAULT_DIR;\n    return fs.promises.readdir(dir + '/avatars');\n  }\n}`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    // A loader's settings object, read by member and by destructuring.
    {
      code: `${FS}function read() {\n  const settings = loadSettings();\n  return fs.readFileSync(settings.customAvatarPath);\n}`,
      filename: MAIN,
      options: LOADER,
      errors: [{ ...ERROR, data: { source: 'loadSettings().customAvatarPath', sink: 'a path argument of `fs.readFileSync`' } }],
    },
    {
      code: `${FS}async function read() {\n  const { customAvatarPath: file } = await this.loadSettings();\n  return fs.createReadStream(file);\n}`,
      filename: MAIN,
      options: LOADER,
      errors: [ERROR],
    },
    // Named and promise imports, `require`, and both paths of a copy.
    {
      code: `import { readFile } from 'fs/promises';\nreadFile(store.get('x'));`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: `import { promises as fsp } from 'fs';\nfsp.unlink(store.get('x'));`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: `const fs = require('original-fs');\nfs.copyFileSync(store.get('from'), store.get('to'));`,
      filename: 'src/main/avatar.js',
      options: STORE,
      errors: [ERROR, ERROR],
    },
    // Electron's `shell` path functions.
    {
      code: `import { shell } from 'electron';\nvoid shell.openPath(store.get('exportDir'));`,
      filename: MAIN,
      options: STORE,
      errors: [{ ...ERROR, data: { source: "store.get('exportDir')", sink: '`shell.openPath`' } }],
    },
    {
      code: `const { shell } = require('electron');\nshell.showItemInFolder(\`\${store.get('exportDir')}/report.pdf\`);`,
      filename: 'src/main/menu.js',
      options: STORE,
      errors: [ERROR],
    },
    // A sanitizer that does not take the value does not guard it.
    {
      code: `${FS}function read() {\n  const file = store.get('x');\n  assertInside(BASE, other);\n  return fs.readFileSync(file);\n}`,
      filename: MAIN,
      options: GUARDED,
      errors: [ERROR],
    },
    // A listed key.
    {
      code: `${FS}fs.rmSync(store.get('customAvatarPath'));`,
      filename: MAIN,
      options: KEYED,
      errors: [ERROR],
    },
    // `path.basename` does not contain a directory sink: '..' stays '..', and '' or '.' is the base itself.
    {
      code: `${FS}fs.rmSync(path.join(DIR, path.basename(store.get('a'))), { recursive: true });`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: `${FS}function list() {\n  const name = path.basename(store.get('folder'));\n  return fs.readdirSync(path.join(DIR, name));\n}`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: `import { shell } from 'electron';\nimport path from 'node:path';\nshell.openPath(path.join(DIR, path.basename(store.get('folder'))));`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: `import { shell } from 'electron';\nimport path from 'node:path';\nshell.trashItem(path.join(DIR, path.basename(store.get('folder'))));`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: `import { cp, rename, opendir, rmdir } from 'node:fs/promises';\nimport { basename, join } from 'node:path';\nasync function f() {\n  await cp(join(DIR, basename(store.get('a'))), OUT);\n  await rename(OUT, join(DIR, basename(store.get('b'))));\n  await opendir(join(DIR, basename(store.get('c'))));\n  await rmdir(join(DIR, basename(store.get('d'))));\n}`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR, ERROR, ERROR, ERROR],
    },
    // A contained first setting does not hide a second one beside it.
    {
      code: `${FS}function read() {\n  const full = path.resolve(BASE, store.get('a'));\n  if (!full.startsWith(BASE + path.sep)) throw new Error('outside');\n  return fs.readFileSync(path.join(full, store.get('b')));\n}`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: `${FS}function read() {\n  const full = path.resolve(BASE, store.get('a'));\n  if (!full.startsWith(BASE + path.sep)) throw new Error('outside');\n  return fs.readFileSync(full + store.get('b'));\n}`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: `${FS}function read() {\n  const full = path.resolve(BASE, store.get('a'));\n  if (!full.startsWith(BASE + path.sep)) throw new Error('outside');\n  return fs.readFileSync(\`\${full}/\${store.get('b')}\`);\n}`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    // A getter function whose return value is the setting.
    {
      code: `${FS}fs.readFileSync(getSetting('dir'));`,
      filename: MAIN,
      options: GETTER,
      errors: [ERROR],
    },
    {
      code: `${FS}function f() {\n  const dir = this.getSetting('paths.export');\n  return fs.writeFileSync(path.join(dir, 'out.json'), data);\n}`,
      filename: MAIN,
      options: GETTER_KEYED,
      errors: [ERROR],
    },
    // chmod and symlink act on a directory too: a basename of '..' changes or links the parent.
    {
      code: `${FS}fs.chmodSync(path.join(D, path.basename(store.get('a'))), 0o777);`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: `${FS}async function f() {\n  await fs.promises.chmod(path.join(D, path.basename(store.get('a'))), 0o755);\n  fs.symlinkSync(path.join(D, path.basename(store.get('b'))), LINK);\n  await fs.promises.symlink(TARGET, path.join(D, path.basename(store.get('c'))));\n}`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR, ERROR, ERROR],
    },
    // A computed member callee with a string key is the same source.
    {
      code: `${FS}fs.readFileSync(settings['getSetting']('dir'));`,
      filename: MAIN,
      options: GETTER,
      errors: [ERROR],
    },
    {
      code: `${FS}fs.readFileSync(this['store']['get']('dir'));`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    // A containment test counts only when its result decides whether the read runs, against a base that ends in a
    // separator, and a relative result taken against a base that is not '/' or the working directory.
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read() {\nconst full = path.resolve(BASE, store.get('x'));\nfull.startsWith(BASE + path.sep);\nreturn fs.readFileSync(full);\n}",
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read() {\nconst full = path.resolve(BASE, store.get('x'));\nif (full.startsWith(BASE + path.sep)) log('inside');\nreturn fs.readFileSync(full);\n}",
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read() {\nconst full = path.resolve(BASE, store.get('x'));\nconst check = () => {\n  if (!full.startsWith(BASE + path.sep)) throw new Error('outside');\n};\nreturn fs.readFileSync(full);\n}",
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read() {\nconst full = path.resolve(BASE, store.get('x'));\nfull.startsWith(BASE);\nreturn fs.readFileSync(full);\n}",
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read() {\nconst full = path.resolve(BASE, store.get('x'));\nconst ok = full.startsWith('/srv/data');\nif (!ok) throw new Error('outside');\nreturn fs.readFileSync(full);\n}",
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read() {\nconst full = path.resolve(BASE, store.get('x'));\nif (full.startsWith(BASE)) return fs.readFileSync(full);\n}",
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read() {\nconst full = path.resolve(BASE, store.get('x'));\nif (!full.startsWith(BASE)) throw new Error('outside');\nreturn fs.readFileSync(full);\n}",
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read() {\nconst full = path.resolve(BASE, store.get('x'));\npath.relative(BASE, full);\nreturn fs.readFileSync(full);\n}",
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read() {\nconst full = path.resolve(BASE, store.get('x'));\nconst rel = path.relative(BASE, full);\nif (rel === '') return;\nreturn fs.readFileSync(full);\n}",
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read() {\nconst full = path.resolve(BASE, store.get('x'));\nconst rel = path.relative(BASE, full);\nif (rel === '..' || rel.startsWith('..' + path.sep)) return;\nreturn fs.readFileSync(full);\n}",
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read() {\nconst full = path.resolve(BASE, store.get('x'));\nconst rel = path.relative('/', full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nreturn fs.readFileSync(full);\n}",
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read() {\nconst full = path.resolve(BASE, store.get('x'));\nconst rel = path.relative(process.cwd(), full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nreturn fs.readFileSync(full);\n}",
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    // Refusals of two different inline relative calls do not pair up.
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read() {\nconst full = path.resolve(BASE, store.get('x'));\nif (path.relative(BASE + '/sub', full) === '..' || path.relative(BASE, full).startsWith('..' + path.sep) || path.isAbsolute(path.relative(BASE, full))) return;\nreturn fs.readFileSync(full);\n}",
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    // Relative calls pair up only on the same base: not a base written in between, a member read, or other string text.
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read() {\nconst full = path.resolve(BASE, store.get('x'));\nlet b = BASE + '/sub';\nif (path.relative(b, full) === '..' || (b = BASE) === '' || path.relative(b, full).startsWith('..' + path.sep) || path.isAbsolute(path.relative(b, full))) return;\nreturn fs.readFileSync(full);\n}",
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read() {\nconst full = path.resolve(BASE, store.get('x'));\nlet b = BASE + '/sub';\nconst set = () => { b = BASE; return false; };\nif (path.relative(b, full) === '..' || set() || path.relative(b, full).startsWith('..' + path.sep) || path.isAbsolute(path.relative(b, full))) return;\nreturn fs.readFileSync(full);\n}",
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read() {\nconst full = path.resolve(BASE, store.get('x'));\nconst o = { b: BASE };\nif (path.relative(o.b, full) === '..' || path.relative(o.b, full).startsWith('..' + path.sep) || path.isAbsolute(path.relative(o.b, full))) return;\nreturn fs.readFileSync(full);\n}",
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read() {\nconst full = path.resolve(BASE, store.get('x'));\nlet n = 0;\nconst o = { get b() { n += 1; return n === 1 ? BASE + '/sub' : BASE; } };\nif (path.relative(o.b, full) === '..' || path.relative(o.b, full).startsWith('..' + path.sep) || path.isAbsolute(path.relative(o.b, full))) return;\nreturn fs.readFileSync(full);\n}",
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: "import fs from 'node:fs';\nimport path from 'node:path';\nfunction read() {\nconst full = path.resolve(BASE, store.get('x'));\nif (path.relative('/srv/data/s ub', full) === '..' || path.relative('/srv/data/sub', full).startsWith('..' + path.sep) || path.isAbsolute(path.relative('/srv/data/sub', full))) return;\nreturn fs.readFileSync(full);\n}",
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
  ],
});

// One fs table for the three plugins (`@noctcore/eslint-utils`): every fs function that takes a path.
ruleTester.run('no-renderer-setting-to-fs (shared fs table)', noRendererSettingToFsRule, {
  valid: [
    // A function that takes a file descriptor is not a path sink.
    { code: `${FS}function f() {\n  const n = store.get('x');\n  fs.fstatSync(n);\n  fs.closeSync(n);\n}`, filename: MAIN, options: STORE },
    // Not a path argument: the owner and the times.
    { code: `${FS}function f() {\n  const n = store.get('x');\n  fs.chownSync(FILE, n, n);\n  fs.utimesSync(FILE, n, n);\n}`, filename: MAIN, options: STORE },
    // `path.basename` contains a value for a new sink that acts on a file.
    {
      code: `${FS}function f() {\n  const name = path.basename(store.get('x'));\n  fs.readlinkSync(path.join(BASE, name));\n  fs.utimesSync(path.join(BASE, name), 0, 0);\n}`,
      filename: MAIN,
      options: STORE,
    },
    // `realpath` whose result is tested against a fixed base is the check itself.
    {
      code: `${FS}const BASE = '/srv/data';\nfunction f() {\n  const real = fs.realpathSync(path.resolve(BASE, store.get('x')));\n  if (!real.startsWith(BASE + path.sep)) throw new Error('outside');\n  return real;\n}`,
      filename: MAIN,
      options: STORE,
    },
    {
      code: `${FS}const BASE = '/srv/data';\nasync function f() {\n  const real = await fs.promises.realpath(path.resolve(BASE, store.get('x')));\n  const rel = path.relative(BASE, real);\n  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;\n  return real;\n}`,
      filename: MAIN,
      options: STORE,
    },
    // A contained path reaching a new sink.
    {
      code: `${FS}function f() {\n  const full = path.resolve(BASE, store.get('x'));\n  if (!full.startsWith(BASE + path.sep)) return;\n  fs.chownSync(full, 0, 0);\n  fs.watch(full);\n}`,
      filename: MAIN,
      options: STORE,
    },
  ],
  invalid: [
    {
      code: `${FS}function f() {\n  const n = store.get('x');\n  fs.chownSync(n, 0, 0);\n  fs.lchown(n, 0, 0, cb);\n  fs.lchmodSync(n, 0o600);\n  fs.utimesSync(n, 0, 0);\n  fs.lutimes(n, 0, 0, cb);\n}`,
      filename: MAIN,
      options: STORE,
      errors: [
        { messageId: 'settingToFs', data: { source: "store.get('x')", sink: 'a path argument of `fs.chownSync`' } },
        { messageId: 'settingToFs', data: { source: "store.get('x')", sink: 'a path argument of `fs.lchown`' } },
        { messageId: 'settingToFs', data: { source: "store.get('x')", sink: 'a path argument of `fs.lchmodSync`' } },
        { messageId: 'settingToFs', data: { source: "store.get('x')", sink: 'a path argument of `fs.utimesSync`' } },
        { messageId: 'settingToFs', data: { source: "store.get('x')", sink: 'a path argument of `fs.lutimes`' } },
      ],
    },
    {
      code: `${FS}async function f() {\n  const n = store.get('x');\n  fs.exists(n, cb);\n  fs.readlinkSync(n);\n  fs.statfsSync(n);\n  fs.mkdtempSync(n);\n  fs.mkdtempDisposableSync(n);\n  await fs.openAsBlob(n);\n  fs.globSync(n);\n  fs.watch(n);\n  fs.watchFile(n, cb);\n  fs.unwatchFile(n);\n}`,
      filename: MAIN,
      options: STORE,
      errors: [
        'exists',
        'readlinkSync',
        'statfsSync',
        'mkdtempSync',
        'mkdtempDisposableSync',
        'openAsBlob',
        'globSync',
        'watch',
        'watchFile',
        'unwatchFile',
      ].map((method) => ({
        messageId: 'settingToFs' as const,
        data: {
          source: "store.get('x')",
          sink: `${method.startsWith('mkdtemp') ? 'the prefix argument' : method.startsWith('glob') ? 'the pattern argument' : 'a path argument'} of \`fs.${method}\``,
        },
      })),
    },
    {
      code: `import ofs from 'original-fs';\nimport { readlink } from 'node:fs/promises';\nasync function f() {\n  const n = store.get('x');\n  ofs.statfsSync(n);\n  await readlink(n);\n}`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR, ERROR],
    },
    // Changing the owner or the mode of `..` or the base itself does damage: `path.basename` is not containment there.
    {
      code: `${FS}function f() {\n  const name = path.basename(store.get('x'));\n  fs.chownSync(path.join(BASE, name), 0, 0);\n  fs.lchownSync(path.join(BASE, name), 0, 0);\n  fs.lchmodSync(path.join(BASE, name), 0o777);\n}`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR, ERROR, ERROR],
    },
    // `realpath` whose result is not tested, tested without a separator, tested against a base the renderer wrote, or kept in a `let`.
    { code: `${FS}function f() {\n  return fs.realpathSync(store.get('x'));\n}`, filename: MAIN, options: STORE, errors: [ERROR] },
    {
      code: `${FS}function f() {\n  const real = fs.realpathSync(store.get('x'));\n  if (!real.startsWith(BASE)) throw new Error('outside');\n  return real;\n}`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: `${FS}function f() {\n  const base = store.get('base');\n  const real = fs.realpathSync(store.get('x'));\n  if (!real.startsWith(base + path.sep)) throw new Error('outside');\n  return real;\n}`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: `${FS}function f() {\n  let real = fs.realpathSync(store.get('x'));\n  if (!real.startsWith(BASE + path.sep)) throw new Error('outside');\n  return real;\n}`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: `${FS}function f() {\n  const real = fs.realpathSync(store.get('x'));\n  const check = () => { if (!real.startsWith(BASE + path.sep)) throw new Error('outside'); };\n  return real;\n}`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
  ],
});

const three = (base: string): string =>
  `if (path.relative(${base}, full) === '..' || path.relative(${base}, full).startsWith('..' + path.sep) || path.isAbsolute(path.relative(${base}, full))) return;`;
const read = (body: string): string =>
  `${FS}function read() {\nconst full = path.resolve(BASE, store.get('x'));\n${body}\nreturn fs.readFileSync(full);\n}`;

// The shared containment matcher (`@noctcore/eslint-utils`): bases that may differ between refusals, and broad bases built from parts.
ruleTester.run('no-renderer-setting-to-fs (containment bases)', noRendererSettingToFsRule, {
  valid: [
    { code: read(`const sub = '/srv/data';\n${three('`${sub}/x`')}`), filename: MAIN, options: STORE },
    // A write that can only run after the refusals does not change what they read.
    {
      code: `${FS}function read() {\nconst full = path.resolve(BASE, store.get('x'));\nlet b = '/srv/data';\n${three('b')}\nconst data = fs.readFileSync(full);\nb = 'x';\nreturn data;\n}`,
      filename: MAIN,
      options: STORE,
    },
    // A stored relative whose let base is only written after the read.
    {
      code: read(`let b = BASE + '/sub';\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nb = 'x';`),
      filename: MAIN,
      options: STORE,
    },
    // A const base built from a fixed directory, including dirname of that directory.
    {
      code: read(`const b = path.dirname(BASE + '/sub/file');\nif (!full.startsWith(b + path.sep)) return;`),
      filename: MAIN,
      options: STORE,
    },
    // The same fixed directory through a destructure, a helper, await, a tag or new.
    {
      code: read(`const [b] = [path.dirname(BASE + '/sub/file')];\nif (!full.startsWith(b + path.sep)) return;`),
      filename: MAIN,
      options: STORE,
    },
    {
      code: read(`const baseOf = () => path.dirname(BASE + '/sub/file');\nif (!full.startsWith(baseOf() + path.sep)) return;`),
      filename: MAIN,
      options: STORE,
    },
    {
      code: `${FS}async function read() {\nconst full = path.resolve(BASE, store.get('x'));\nconst b = await path.dirname(BASE + '/sub/file');\nif (!full.startsWith(b + path.sep)) return;\nreturn fs.readFileSync(full);\n}`,
      filename: MAIN,
      options: STORE,
    },
    {
      code: read('const b = String.raw`${BASE}`;\nif (!full.startsWith(b + path.sep)) return;'),
      filename: MAIN,
      options: STORE,
    },
    {
      code: read(`const b = new URL(BASE).pathname;\nif (!full.startsWith(b + path.sep)) return;`),
      filename: MAIN,
      options: STORE,
    },
    // A for-of of fixed directories is each of those directories.
    {
      code: `${FS}function read() {\nconst full = path.resolve(BASE, store.get('file'));\nfor (const root of [BASE, OTHER_FIXED]) {\nif (!full.startsWith(root + path.sep)) continue;\nreturn fs.readFileSync(full);\n}\n}`,
      filename: MAIN,
      options: STORE,
    },
  ],
  invalid: [
    // A conversion runs author code that may answer differently each time.
    {
      code: read(`let n = 0;\nconst o = { toString() { n += 1; return n === 1 ? BASE + '/sub' : BASE; } };\n${three('`${o}`')}`),
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    // A global written through the global object.
    {
      code: read(
        `if (path.relative(GB, full) === '..' || (globalThis.GB = BASE, false) || path.relative(GB, full).startsWith('..' + path.sep) || path.isAbsolute(path.relative(GB, full))) return;`,
      ),
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    // A write before the refusals still counts, and a broad initializer proves nothing.
    { code: read(`let b = BASE;\nb = other();\n${three('b')}`), filename: MAIN, options: STORE, errors: [ERROR] },
    // An earlier write, with the relative result stored: the base at the call is not the declaration.
    {
      code: read(`let b = BASE;\nb = '/';\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;`),
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: read(`let b = BASE;\nb = store.get('root');\nif (!full.startsWith(b + path.sep)) return;`),
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: read(`let a = BASE;\na = '/';\nconst b = a;\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;`),
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: read(`let a = BASE;\na = store.get('x');\nconst [b] = [a];\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;`),
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: read(`let a = BASE;\na = store.get('x');\nconst { b } = { b: a };\nif (!full.startsWith(b + path.sep)) return;`),
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: read(`const out = store.get('x');\nconst [b] = [path.dirname(out)];\nif (!full.startsWith(b + path.sep)) return;`),
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: read(`const out = store.get('x');\nconst [b] = [path.dirname(out)];\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;`),
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: read(`const out = store.get('x');\nconst { b } = { b: path.dirname(out) };\nif (!full.startsWith(b + path.sep)) return;`),
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: read(`const out = store.get('x');\nconst { b } = { b: path.dirname(out) };\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;`),
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: `${FS}async function read() {\nconst out = store.get('x');\nconst full = path.resolve(BASE, out);\nconst b = await path.dirname(out);\nif (!full.startsWith(b + path.sep)) return;\nreturn fs.readFileSync(full);\n}`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: `${FS}async function read() {\nconst out = store.get('x');\nconst full = path.resolve(BASE, out);\nconst b = await path.dirname(out);\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nreturn fs.readFileSync(full);\n}`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: read('const out = store.get(\'x\');\nconst b = String.raw`${out}`;\nif (!full.startsWith(b + path.sep)) return;'),
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: read('const out = store.get(\'x\');\nconst b = String.raw`${out}`;\nconst rel = path.relative(b, full);\nif (rel.startsWith(\'..\') || path.isAbsolute(rel)) return;'),
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: read(`const out = store.get('x');\nconst b = new URL(out).pathname;\nif (!full.startsWith(b + path.sep)) return;`),
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: read(`const out = store.get('x');\nconst b = new URL(out).pathname;\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;`),
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: read(`const out = store.get('x');\nconst baseOf = () => path.dirname(out);\nif (!full.startsWith(baseOf() + path.sep)) return;`),
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: read(`const out = store.get('x');\nconst baseOf = () => path.dirname(out);\nconst rel = path.relative(baseOf(), full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;`),
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    // A for-of variable is the collection it walks.
    {
      code: `${FS}function read() {\nconst full = path.resolve(BASE, store.get('file'));\nfor (const root of [BASE, store.get('extraDir')]) {\nif (!full.startsWith(root + path.sep)) continue;\nreturn fs.readFileSync(full);\n}\n}`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: `${FS}function read() {\nconst full = path.resolve(BASE, store.get('file'));\nfor (const root of [BASE, store.get('extraDir')]) {\nconst rel = path.relative(root, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) continue;\nreturn fs.readFileSync(full);\n}\n}`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: `${FS}function read() {\nconst out = store.get('x');\nconst full = path.resolve(BASE, out);\nfor (const b of [path.dirname(out)]) {\nif (!full.startsWith(b + path.sep)) continue;\nreturn fs.readFileSync(full);\n}\n}`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: `${FS}function read() {\nconst out = store.get('x');\nconst full = path.resolve(BASE, out);\nfor (const b of [path.dirname(out)]) {\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) continue;\nreturn fs.readFileSync(full);\n}\n}`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: `${FS}function read() {\nconst out = store.get('x');\nconst full = path.resolve(BASE, out);\nfor (const b of [out]) {\nif (!full.startsWith(b + path.sep)) continue;\nreturn fs.readFileSync(full);\n}\n}`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: `${FS}function read() {\nconst out = store.get('x');\nconst full = path.resolve(BASE, out);\nfor (const b of [out]) {\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) continue;\nreturn fs.readFileSync(full);\n}\n}`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: read(`let b = BASE;\nfunction set() { b = store.get('root'); }\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;`),
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    // A base derived from the setting is the directory the renderer picked.
    {
      code: read(`const b = path.dirname(store.get('x'));\nif (!full.startsWith(b + path.sep)) return;`),
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: read(`const b = store.get('x').slice(0, 4);\nif (!full.startsWith(b + path.sep)) return;`),
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: read(`const b = path.dirname(store.get('x'));\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;`),
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: `${FS}function read() {\nconst full = path.resolve(BASE, store.get('x'));\nlet b = '/';\n${three('b')}\nconst data = fs.readFileSync(full);\nb = 'x';\nreturn data;\n}`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    // Bases that are the working directory written another way.
    {
      code: read(`const rel = path.relative(path.join(), full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;`),
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: read(`if (!full.startsWith(\`\${process.cwd()}\` + path.sep)) return;`),
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
  ],
});

const real = (body: string): string => `${FS}const BASE = '/srv/data';\nconst DATA = path.join(__dirname, 'data');\nconst state = { root: BASE };\nconst cfg = { root: '/srv/data', other: 1 };\nfunction f(root) {\n  const file = store.get('x');\n${body}\n  return real;\n}`;

// After review: the base of a tested `realpath` result is read through its bindings, and a write that only looks later counts.
ruleTester.run('no-renderer-setting-to-fs (bases read through bindings)', noRendererSettingToFsRule, {
  valid: [
    // Fixed bases: a global, an import, a const built from fixed parts.
    { code: real(`  const real = fs.realpathSync(file);\n  if (!real.startsWith(BASE + path.sep)) throw new Error('x');`), filename: MAIN, options: STORE },
    {
      code: real(`  const base = path.join(DATA, 'avatars');\n  const real = fs.realpathSync(file);\n  if (!real.startsWith(base + path.sep)) throw new Error('x');`),
      filename: MAIN,
      options: STORE,
    },
    // A base another module exports, read as it is.
    {
      code: `import { AVATARS } from './dirs';\n${real(`  const real = fs.realpathSync(file);\n  const rel = path.relative(AVATARS, real);\n  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('x');`)}`,
      filename: MAIN,
      options: STORE,
    },
  ],
  invalid: [
    // A base the renderer picks: derived from the setting by a call, a slice, a member, another setting.
    { code: real(`  const b = path.dirname(file);\n  const real = fs.realpathSync(file);\n  if (!real.startsWith(b + path.sep)) throw new Error('x');`), filename: MAIN, options: STORE, errors: [ERROR] },
    { code: real(`  const b = file.slice(0, 4);\n  const real = fs.realpathSync(file);\n  if (!real.startsWith(b + path.sep)) throw new Error('x');`), filename: MAIN, options: STORE, errors: [ERROR] },
    { code: real(`  const real = fs.realpathSync(file);\n  if (!real.startsWith(path.dirname(file) + path.sep)) throw new Error('x');`), filename: MAIN, options: STORE, errors: [ERROR] },
    { code: real(`  const b = store.get('root');\n  const real = fs.realpathSync(file);\n  if (!real.startsWith(b + path.sep)) throw new Error('x');`), filename: MAIN, options: STORE, errors: [ERROR] },
    { code: real(`  const parts = { b: path.dirname(file) };\n  const b = parts.b;\n  const real = fs.realpathSync(file);\n  if (!real.startsWith(b + path.sep)) throw new Error('x');`), filename: MAIN, options: STORE, errors: [ERROR] },
    // A base the rule cannot read as fixed: a `let` written again, a parameter.
    { code: real(`  let b = BASE;\n  b = file;\n  const real = fs.realpathSync(file);\n  if (!real.startsWith(b + path.sep)) throw new Error('x');`), filename: MAIN, options: STORE, errors: [ERROR] },
    { code: real(`  const real = fs.realpathSync(file);\n  if (!real.startsWith(root + path.sep)) throw new Error('x');`), filename: MAIN, options: STORE, errors: [ERROR] },
    // A later `case` test runs before the body of an earlier `default`.
    {
      code: `${FS}function read() {\nconst full = path.resolve(BASE, store.get('x'));\nlet b = BASE;\nswitch (0) {\ndefault:\n${three('b')}\nreturn fs.readFileSync(full);\ncase (b = store.get('root'), 1):\n}\n}`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    {
      code: `${FS}function read() {\nconst full = path.resolve(BASE, store.get('x'));\nlet b = BASE;\ntry {\n${three('b')}\nreturn fs.readFileSync(full);\n} finally { b = '/'; }\n}`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
  ],
});

// After the second review: a fixed base is an allow-list, read through plain `const` names and holders that are only read.
ruleTester.run('no-renderer-setting-to-fs (fixed bases are an allow-list)', noRendererSettingToFsRule, {
  valid: [
    { code: real(`  const real = fs.realpathSync(file);\n  if (!real.startsWith(BASE + path.sep)) throw new Error('x');`), filename: MAIN, options: STORE },
    { code: real(`  const real = fs.realpathSync(file);\n  if (!real.startsWith(DATA + path.sep)) throw new Error('x');`), filename: MAIN, options: STORE },
    { code: real(`  const b = BASE + '/sub';\n  const real = fs.realpathSync(file);\n  if (!real.startsWith(b + path.sep)) throw new Error('x');`), filename: MAIN, options: STORE },
    { code: real(`  const b = path.join(__dirname, 'data');\n  const real = fs.realpathSync(file);\n  if (!real.startsWith(b + path.sep)) throw new Error('x');`), filename: MAIN, options: STORE },
    { code: real(`  const real = fs.realpathSync(file);\n  if (!real.startsWith(cfg.root + path.sep)) throw new Error('x');`), filename: MAIN, options: STORE },
  ],
  invalid: [
    { code: real(`  const { root: r = file } = {};\n  const real = fs.realpathSync(file);\n  if (!real.startsWith(r + path.sep)) throw new Error('x');`), filename: MAIN, options: STORE, errors: [ERROR] },
    { code: real(`  const [r = file] = [];\n  const real = fs.realpathSync(file);\n  if (!real.startsWith(r + path.sep)) throw new Error('x');`), filename: MAIN, options: STORE, errors: [ERROR] },
    { code: real(`  function pick() { return file; }\n  const b = pick();\n  const real = fs.realpathSync(file);\n  if (!real.startsWith(b + path.sep)) throw new Error('x');`), filename: MAIN, options: STORE, errors: [ERROR] },
    { code: real(`  function pick() { return file; }\n  const real = fs.realpathSync(file);\n  if (!real.startsWith(pick() + path.sep)) throw new Error('x');`), filename: MAIN, options: STORE, errors: [ERROR] },
    { code: real(`  class K { static root = file; }\n  const real = fs.realpathSync(file);\n  if (!real.startsWith(K.root + path.sep)) throw new Error('x');`), filename: MAIN, options: STORE, errors: [ERROR] },
    { code: real(`  const b = [BASE];\n  b[0] = file;\n  const real = fs.realpathSync(file);\n  if (!real.startsWith(b[0] + path.sep)) throw new Error('x');`), filename: MAIN, options: STORE, errors: [ERROR] },
    { code: real(`  const c = { root: BASE };\n  c.root = file;\n  const real = fs.realpathSync(file);\n  if (!real.startsWith(c.root + path.sep)) throw new Error('x');`), filename: MAIN, options: STORE, errors: [ERROR] },
    { code: real(`  const c = { root: BASE };\n  Object.assign(c, { root: file });\n  const real = fs.realpathSync(file);\n  if (!real.startsWith(c.root + path.sep)) throw new Error('x');`), filename: MAIN, options: STORE, errors: [ERROR] },
    { code: real(`  const b = [BASE];\n  b.push(file);\n  const real = fs.realpathSync(file);\n  if (!real.startsWith(b[0] + path.sep)) throw new Error('x');`), filename: MAIN, options: STORE, errors: [ERROR] },
    { code: real(`  state.root = file;\n  const real = fs.realpathSync(file);\n  if (!real.startsWith(state.root + path.sep)) throw new Error('x');`), filename: MAIN, options: STORE, errors: [ERROR] },
    { code: real(`  globalThis.GROOT = file;\n  const real = fs.realpathSync(file);\n  if (!real.startsWith(GROOT + path.sep)) throw new Error('x');`), filename: MAIN, options: STORE, errors: [ERROR] },
    { code: real(`  const real = fs.realpathSync(file);\n  if (!real.startsWith(this.root + path.sep)) throw new Error('x');`), filename: MAIN, options: STORE, errors: [ERROR] },
    { code: real(`  const b = loadBase();\n  const real = fs.realpathSync(file);\n  if (!real.startsWith(b + path.sep)) throw new Error('x');`), filename: MAIN, options: STORE, errors: [ERROR] },
  ],
});

// Third review: the environment, the branch of the guard, and a base another module exports.
ruleTester.run('no-renderer-setting-to-fs (environment bases, guard branches, imported bases)', noRendererSettingToFsRule, {
  valid: [
    { code: `${real(`  const real = fs.realpathSync(file);\n  if (!real.startsWith(process.env.WORKDIR + path.sep)) throw new Error('x');`)}`, filename: MAIN, options: STORE },
    { code: `import { ROOT } from './config';\nimport * as NS from './all';\n${real(`  const real = fs.realpathSync(file);\n  if (!real.startsWith(ROOT + path.sep)) throw new Error('x');`)}`, filename: MAIN, options: STORE },
    { code: `const { ROOT } = require('./config');\n${real(`  const real = fs.realpathSync(file);\n  if (!real.startsWith(ROOT + path.sep)) throw new Error('x');`)}`, filename: MAIN, options: STORE },
    { code: `${real(`  const real = fs.realpathSync(file);\n  if (!real.startsWith(BASE + path.sep)) { throw new Error('outside: ' + real); }`)}`, filename: MAIN, options: STORE },
  ],
  invalid: [
    { code: `${real(`  process.env.WORKDIR = file;\n  const real = fs.realpathSync(file);\n  if (!real.startsWith(process.env.WORKDIR + path.sep)) throw new Error('x');`)}`, filename: MAIN, options: STORE, errors: [ERROR] },
    { code: `${real(`  process.env.WORKDIR = file;\n  const b = process.env.WORKDIR;\n  const real = fs.realpathSync(file);\n  if (!real.startsWith(b + path.sep)) throw new Error('x');`)}`, filename: MAIN, options: STORE, errors: [ERROR] },
    { code: `${real(`  Object.assign(process.env, { WORKDIR: file });\n  const real = fs.realpathSync(file);\n  if (!real.startsWith(process.env.WORKDIR + path.sep)) throw new Error('x');`)}`, filename: MAIN, options: STORE, errors: [ERROR] },
    { code: `${real(`  populate(process.env, { WORKDIR: file });\n  const real = fs.realpathSync(file);\n  if (!real.startsWith(process.env.WORKDIR + path.sep)) throw new Error('x');`)}`, filename: MAIN, options: STORE, errors: [ERROR] },
    { code: `${real(`  delete process.env.OTHER;\n  const real = fs.realpathSync(file);\n  if (!real.startsWith(process.env.WORKDIR + path.sep)) throw new Error('x');`)}`, filename: MAIN, options: STORE, errors: [ERROR] },
    { code: `${real(`  const real = fs.realpathSync(file);\n  if (!real.startsWith(process.env[file] + path.sep)) throw new Error('x');`)}`, filename: MAIN, options: STORE, errors: [ERROR] },
    { code: `${real(`  const real = fs.realpathSync(file);\n  if (!real.startsWith(BASE + path.sep)) { fs.rmSync(path.dirname(real), { recursive: true }); return; }`)}`, filename: MAIN, options: STORE, errors: [ERROR] },
    { code: `${real(`  const real = fs.realpathSync(file);\n  if (!real.startsWith(BASE + path.sep)) { console.error(real); return; }`)}`, filename: MAIN, options: STORE, errors: [ERROR] },
    { code: `import { ROOT } from './config';\nimport * as NS from './all';\n${real(`  const real = fs.realpathSync(file);\n  if (!real.startsWith(ROOT.uploads + path.sep)) throw new Error('x');`)}`, filename: MAIN, options: STORE, errors: [ERROR] },
    { code: `import { ROOT } from './config';\nimport * as NS from './all';\n${real(`  const real = fs.realpathSync(file);\n  if (!real.startsWith(NS.root + path.sep)) throw new Error('x');`)}`, filename: MAIN, options: STORE, errors: [ERROR] },
    { code: `${real(`  const real = fs.realpathSync(file);\n  if (!real.startsWith(this.baseDir + path.sep)) throw new Error('x');`)}`, filename: MAIN, options: STORE, errors: [ERROR] },
    { code: `export const cfgx = { root: '/srv/data' };\n${real(`  const real = fs.realpathSync(file);\n  if (!real.startsWith(cfgx.root + path.sep)) throw new Error('x');`)}`, filename: MAIN, options: STORE, errors: [ERROR] },
  ],
});

ruleTester.run('no-renderer-setting-to-fs (member writes, destructured literals, named loop arrays #404)', noRendererSettingToFsRule, {
  valid: [
    { code: real(`  const o = { c: BASE };\n  const real = fs.realpathSync(file);\n  const rel = path.relative(o.c, real);\n  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('x');`), filename: MAIN, options: STORE },
  ],
  invalid: [
    { code: real(`  const o = { c: BASE };\n  o.c = '/';\n  const real = fs.realpathSync(file);\n  const rel = path.relative(o.c, real);\n  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('x');`), filename: MAIN, options: STORE, errors: [ERROR] },
    { code: real(`  const [b] = ['/'];\n  const real = fs.realpathSync(file);\n  const rel = path.relative(b, real);\n  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('x');`), filename: MAIN, options: STORE, errors: [ERROR] },
    { code: real(`  const ROOTS = [BASE, '/'];\n  const real = fs.realpathSync(file);\n  for (const r of ROOTS) {\n    const rel = path.relative(r, real);\n    if (rel.startsWith('..') || path.isAbsolute(rel)) continue;\n    fs.readFileSync(real);\n    break;\n  }`), filename: MAIN, options: STORE, errors: [ERROR] },
  ],
});

const holderRead = (setup: string): string =>
  `${FS}function read() {\n  const full = path.resolve(BASE, store.get('x'));\n${setup}\n  const rel = path.relative(o.c, full);\n  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;\n  return fs.readFileSync(full);\n}`;

// Only writes that can change the member a base reads unsettle it; a change through an alias or a call does too.
ruleTester.run('no-renderer-setting-to-fs (what a base holder holds by the test #404)', noRendererSettingToFsRule, {
  valid: [
    { code: holderRead('  const o = { c: BASE, n: 0 };\n  o.n = 1;'), filename: MAIN, options: STORE },
    { code: holderRead('  const o = { c: BASE, cache: {} };\n  o.cache.x = 1;'), filename: MAIN, options: STORE },
  ],
  invalid: [
    { code: holderRead("  const o = { c: BASE };\n  const p = o;\n  p.c = '/';"), filename: MAIN, options: STORE, errors: [ERROR] },
    { code: holderRead('  const o = { c: BASE };\n  mutate(o);'), filename: MAIN, options: STORE, errors: [ERROR] },
    {
      code: `${FS}function read() {\n  const full = path.resolve(BASE, store.get('x'));\n  const ROOTS = [BASE];\n  ROOTS.push('/');\n  for (const r of ROOTS) {\n    const rel = path.relative(r, full);\n    if (rel.startsWith('..') || path.isAbsolute(rel)) continue;\n    return fs.readFileSync(full);\n  }\n}`,
      filename: MAIN,
      options: STORE,
      errors: [ERROR],
    },
    // A broad entry of an object literal, read through a tested `realpath` result.
    { code: real(`  const o = { c: '/' };\n  const real = fs.realpathSync(file);\n  const rel = path.relative(o.c, real);\n  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('x');`), filename: MAIN, options: STORE, errors: [ERROR] },
  ],
});

const outerRead = (top: string, setup: string, after: string, base = 'o.c'): string =>
  `${FS}${top}\nfunction read() {\n${setup}\n  const full = path.resolve(${base}, store.get('x'));\n  const rel = path.relative(${base}, full);\n  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;\n  const data = fs.readFileSync(full);\n${after}\n  return data;\n}`;

// A module-level holder written through a local alias after the test, and a method of a local module.
ruleTester.run('no-renderer-setting-to-fs (holder aliases and module methods #404 review)', noRendererSettingToFsRule, {
  valid: [
    { code: outerRead('', '  const o = { c: BASE };\n  const p = o;', "  p.c = '/';"), filename: MAIN, options: STORE },
    { code: outerRead("import os from 'node:os';\nconst o = { c: path.join(os.tmpdir(), 'app') };", '  os.setPriority(0);', ''), filename: MAIN, options: STORE },
  ],
  invalid: [
    { code: outerRead('const o = { c: BASE };', '  const p = o;', "  p.c = '/';"), filename: MAIN, options: STORE, errors: [ERROR] },
    { code: outerRead("import cfg from './cfg';", '  cfg.reset();', '', 'cfg.root'), filename: MAIN, options: STORE, errors: [ERROR] },
  ],
});

// A method called on a held member still reads that member: `cfg.root.trim()` is refused when `cfg.root` is written.
ruleTester.run('no-renderer-setting-to-fs (a method called on a held member #404 review)', noRendererSettingToFsRule, {
  valid: [
    { code: outerRead('', '  const cfg = { root: BASE, n: 0 };\n  cfg.n = 1;', '', 'cfg.root.trim()'), filename: MAIN, options: STORE },
  ],
  invalid: [
    { code: outerRead('', "  const cfg = { root: BASE };\n  cfg.root = '/';", '', 'cfg.root.trim()'), filename: MAIN, options: STORE, errors: [ERROR] },
    { code: outerRead('const cfg = { root: BASE };', '  const r = cfg;', '  r.root = store.get(\'y\');', 'cfg.root.trim()'), filename: MAIN, options: STORE, errors: [ERROR] },
  ],
});
