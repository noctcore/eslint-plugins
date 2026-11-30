/*
 * The `fs` functions that take a filesystem path, in one table for every rule
 * that follows a value into one (`security/require-path-containment`,
 * `llm/no-llm-output-to-sink`, `electron/no-renderer-setting-to-fs`).
 *
 * Each row is one operation: the indexes of its path arguments, whether it
 * acts on a directory as well as a file, and the forms Node has it in. A form
 * is the callback function on `fs` (`fs.readFile`), the `Sync` function on
 * `fs` (`fs.readFileSync`) or the function on `fs.promises` and
 * `fs/promises`. A function that takes a file descriptor (`read`, `fstat`,
 * `close`) is not a path sink and has no row.
 *
 * Only positional arguments are listed: the `cwd` option of `glob`, the
 * directory its walk starts from, is not.
 *
 * A rule looks a call up by the function's name alone (`fsPathSink`): a name
 * on a namespace that does not have it (`fs.promises.existsSync`) is not a
 * function at run time, so reading it as a sink can only add a report.
 */

/** How Node exposes an fs operation. */
export type FsForm = 'callback' | 'sync' | 'promises';

/** What a path argument of an fs function is. */
export type FsArgumentKind = 'path' | 'prefix' | 'pattern';

/** One fs function that takes a path. */
export interface FsPathSink {
  /** The name the function is called by (`readFile`, `readFileSync`). */
  readonly name: string;
  /** The operation the name belongs to (`readFile` for `readFileSync`). */
  readonly operation: string;
  /** The forms that carry this exact name (`readFile` is both the callback and the promise form). */
  readonly forms: readonly FsForm[];
  /** Indexes of the arguments that are filesystem paths. */
  readonly paths: readonly number[];
  /**
   * What the argument is: a `path`, the `prefix` a temporary directory name is
   * built from (`mkdtemp`), or the `pattern` a walk matches (`glob`). All
   * three decide which part of the disk the call touches.
   */
  readonly takes: FsArgumentKind;
  /**
   * True when the call acts on a directory as well as a file: removing,
   * listing, copying, moving, changing the mode or owner of, or linking to
   * `..` or the base directory itself does damage, so a single path segment
   * (`path.basename`) is not enough to contain the value there.
   */
  readonly directory: boolean;
}

type Row = readonly [operation: string, forms: string, paths: readonly number[], directory?: boolean];

/** The operations whose argument is not a plain path. */
const ARGUMENT_KINDS: Readonly<Record<string, FsArgumentKind>> = {
  glob: 'pattern',
  mkdtemp: 'prefix',
  mkdtempDisposable: 'prefix',
};

const ONE: readonly number[] = [0];
const TWO: readonly number[] = [0, 1];
/** `c` the callback form, `s` the `Sync` form, `p` the promise form. */
const ALL = 'csp';

const ROWS: readonly Row[] = [
  ['access', ALL, ONE],
  ['appendFile', ALL, ONE],
  ['chmod', ALL, ONE, true],
  ['chown', ALL, ONE, true],
  ['copyFile', ALL, TWO],
  ['cp', ALL, TWO, true],
  ['createReadStream', 'c', ONE],
  ['createWriteStream', 'c', ONE],
  ['exists', 'cs', ONE],
  ['glob', ALL, ONE],
  ['lchmod', ALL, ONE, true],
  ['lchown', ALL, ONE, true],
  ['link', ALL, TWO],
  ['lstat', ALL, ONE],
  ['lutimes', ALL, ONE],
  ['mkdir', ALL, ONE],
  ['mkdtemp', ALL, ONE],
  ['mkdtempDisposable', 'sp', ONE],
  ['open', ALL, ONE],
  ['openAsBlob', 'c', ONE],
  ['opendir', ALL, ONE, true],
  ['readFile', ALL, ONE],
  ['readdir', ALL, ONE, true],
  ['readlink', ALL, ONE],
  ['realpath', ALL, ONE],
  ['rename', ALL, TWO, true],
  ['rm', ALL, ONE, true],
  ['rmdir', ALL, ONE, true],
  ['stat', ALL, ONE],
  ['statfs', ALL, ONE],
  ['symlink', ALL, TWO, true],
  ['truncate', ALL, ONE],
  ['unlink', ALL, ONE],
  ['unwatchFile', 'c', ONE],
  ['utimes', ALL, ONE],
  ['watch', 'cp', ONE],
  ['watchFile', 'c', ONE],
  ['writeFile', ALL, ONE],
];

function buildTable(): Map<string, FsPathSink> {
  const table = new Map<string, FsPathSink>();
  for (const [operation, forms, paths, directory = false] of ROWS) {
    const takes = ARGUMENT_KINDS[operation] ?? 'path';
    const named: FsForm[] = [];
    if (forms.includes('c')) named.push('callback');
    if (forms.includes('p')) named.push('promises');
    if (named.length > 0) {
      table.set(operation, { name: operation, operation, forms: named, paths, takes, directory });
    }
    if (forms.includes('s')) {
      const name = `${operation}Sync`;
      table.set(name, { name, operation, forms: ['sync'], paths, takes, directory });
    }
  }
  return table;
}

/** Every fs function that takes a path, by the name it is called by. */
export const FS_PATH_SINKS: ReadonlyMap<string, FsPathSink> = buildTable();

/** The row for an fs function name (`readFile`, `rmSync`), or null when it takes no path. */
export function fsPathSink(name: string): FsPathSink | null {
  return FS_PATH_SINKS.get(name) ?? null;
}

/**
 * The module specifiers these functions come from, with the namespace each
 * one is: `'fs'` for the module that has the callback and `Sync` forms (and
 * `promises` as a member), `'promises'` for the promise forms. `original-fs`
 * is Electron's `fs` without the asar patches.
 */
export const FS_MODULE_SPECIFIERS: ReadonlyMap<string, 'fs' | 'promises'> = new Map([
  ['fs', 'fs'],
  ['node:fs', 'fs'],
  ['original-fs', 'fs'],
  ['fs/promises', 'promises'],
  ['node:fs/promises', 'promises'],
]);

/** The member of the `fs` module that holds the promise forms (`fs.promises.readFile`). */
export const FS_PROMISES_MEMBER = 'promises';

/** How a report names the argument of a sink: `a path argument`, `the prefix argument`, `the pattern argument`. */
export function fsArgumentLabel(sink: FsPathSink): string {
  return sink.takes === 'path' ? 'a path argument' : `the ${sink.takes} argument`;
}
