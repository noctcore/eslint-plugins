import * as fs from 'node:fs';
import * as fsPromises from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import { FS_MODULE_SPECIFIERS, FS_PATH_SINKS, fsArgumentLabel, fsPathSink, type FsForm } from '../src/fsPathSinks';

/**
 * Functions of `node:fs` and `node:fs/promises` that take no path: they work
 * on a file descriptor, or are classes and internals. A function Node adds
 * later is in neither list, and the test below fails until someone decides
 * which one it belongs to.
 */
const NOT_A_PATH_SINK: ReadonlySet<string> = new Set([
  'Dir',
  'Dirent',
  'FileReadStream',
  'FileWriteStream',
  'ReadStream',
  'Stats',
  'Utf8Stream',
  'WriteStream',
  '_toUnixTimestamp',
  'close',
  'closeSync',
  'fchmod',
  'fchmodSync',
  'fchown',
  'fchownSync',
  'fdatasync',
  'fdatasyncSync',
  'fstat',
  'fstatSync',
  'fsync',
  'fsyncSync',
  'ftruncate',
  'ftruncateSync',
  'futimes',
  'futimesSync',
  'read',
  'readSync',
  'readv',
  'readvSync',
  'write',
  'writeSync',
  'writev',
  'writevSync',
]);

/**
 * Operations that are not on every Node or platform the suite runs on:
 * `lchmod` exists on macOS alone, `glob` came with Node 22 and
 * `mkdtempDisposable` with Node 24. Where they exist they are classified like
 * any other; where they do not, the table still names them.
 */
const NOT_EVERYWHERE: ReadonlySet<string> = new Set(['lchmod', 'glob', 'mkdtempDisposable']);

/** True when every Node on every platform is expected to have the operation. */
function expectedHere(operation: string): boolean {
  return !NOT_EVERYWHERE.has(operation);
}

function functionNames(module: object): string[] {
  return Object.entries(module)
    .filter(([name, value]) => name !== 'default' && typeof value === 'function')
    .map(([name]) => name);
}

function namesWithForm(form: FsForm): string[] {
  return [...FS_PATH_SINKS.values()].filter((sink) => sink.forms.includes(form)).map((sink) => sink.name);
}

describe('FS_PATH_SINKS', () => {
  it('classifies every function of node:fs as a path sink or not one', () => {
    const undecided = functionNames(fs).filter((name) => !FS_PATH_SINKS.has(name) && !NOT_A_PATH_SINK.has(name));
    expect(undecided).toEqual([]);
  });

  it('classifies every function of node:fs/promises as a path sink or not one', () => {
    const undecided = functionNames(fsPromises).filter(
      (name) => !FS_PATH_SINKS.has(name) && !NOT_A_PATH_SINK.has(name),
    );
    expect(undecided).toEqual([]);
  });

  it('never lists a function as both a path sink and not one', () => {
    expect([...FS_PATH_SINKS.keys()].filter((name) => NOT_A_PATH_SINK.has(name))).toEqual([]);
  });

  it('names only callback and Sync functions that node:fs has', () => {
    const real = new Set(functionNames(fs));
    const missing = [...namesWithForm('callback'), ...namesWithForm('sync')].filter(
      (name) => !real.has(name) && expectedHere(fsPathSink(name)?.operation ?? ''),
    );
    expect(missing).toEqual([]);
  });

  it('names only promise functions that node:fs/promises has, and all of its path functions', () => {
    const real = new Set(functionNames(fsPromises));
    const listed = namesWithForm('promises');
    expect(listed.filter((name) => !real.has(name) && expectedHere(name))).toEqual([]);
    expect([...real].filter((name) => !NOT_A_PATH_SINK.has(name) && !listed.includes(name))).toEqual([]);
  });

  it('gives each form its own name', () => {
    expect(fsPathSink('readFile')).toMatchObject({ operation: 'readFile', forms: ['callback', 'promises'] });
    expect(fsPathSink('readFileSync')).toMatchObject({ operation: 'readFile', forms: ['sync'] });
    expect(fsPathSink('createReadStream')?.forms).toEqual(['callback']);
    expect(fsPathSink('createReadStreamSync')).toBeNull();
    expect(fsPathSink('existsSync')?.forms).toEqual(['sync']);
    expect(fsPathSink('watch')?.forms).toEqual(['callback', 'promises']);
    expect(fsPathSink('watchSync')).toBeNull();
    expect(fsPathSink('mkdtempDisposable')?.forms).toEqual(['promises']);
    expect(fsPathSink('mkdtempDisposableSync')?.forms).toEqual(['sync']);
  });

  it('marks the functions with two path arguments', () => {
    const two = [...FS_PATH_SINKS.values()].filter((sink) => sink.paths.length === 2).map((sink) => sink.operation);
    expect([...new Set(two)].sort()).toEqual(['copyFile', 'cp', 'link', 'rename', 'symlink']);
    expect(fsPathSink('renameSync')?.paths).toEqual([0, 1]);
    expect(fsPathSink('unlink')?.paths).toEqual([0]);
  });

  it('marks the functions that act on a directory', () => {
    const directory = [...FS_PATH_SINKS.values()].filter((sink) => sink.directory).map((sink) => sink.operation);
    expect([...new Set(directory)].sort()).toEqual([
      'chmod',
      'chown',
      'cp',
      'lchmod',
      'lchown',
      'opendir',
      'readdir',
      'rename',
      'rm',
      'rmdir',
      'symlink',
    ]);
    expect(fsPathSink('rmSync')?.directory).toBe(true);
    expect(fsPathSink('readFile')?.directory).toBe(false);
  });

  it('names an argument that is a prefix or a pattern, not a path', () => {
    const other = [...FS_PATH_SINKS.values()].filter((sink) => sink.takes !== 'path').map((sink) => `${sink.name}:${sink.takes}`);
    expect(other.sort()).toEqual([
      'glob:pattern',
      'globSync:pattern',
      'mkdtemp:prefix',
      'mkdtempDisposable:prefix',
      'mkdtempDisposableSync:prefix',
      'mkdtempSync:prefix',
    ]);
    expect(fsArgumentLabel(fsPathSink('readFile') as never)).toBe('a path argument');
    expect(fsArgumentLabel(fsPathSink('mkdtempSync') as never)).toBe('the prefix argument');
    expect(fsArgumentLabel(fsPathSink('glob') as never)).toBe('the pattern argument');
  });

  it('has no row for a function that takes a file descriptor or for an unknown name', () => {
    expect(fsPathSink('read')).toBeNull();
    expect(fsPathSink('fstatSync')).toBeNull();
    expect(fsPathSink('toString')).toBeNull();
    expect(fsPathSink('constructor')).toBeNull();
  });
});

describe('FS_MODULE_SPECIFIERS', () => {
  it('lists the fs modules and the namespace each one is', () => {
    expect([...FS_MODULE_SPECIFIERS]).toEqual([
      ['fs', 'fs'],
      ['node:fs', 'fs'],
      ['original-fs', 'fs'],
      ['fs/promises', 'promises'],
      ['node:fs/promises', 'promises'],
    ]);
  });
});
