import { posix } from 'node:path';

import type { IMetaRule, IViolation } from '@noctcore/harness';
import { catalogsForNamespace } from '@noctcore/eslint-plugin-contracts';

import { escapeRegExp } from '../rules/shared';

/** Options for {@link createTranslationCatalogParityRule}. */
export interface TranslationCatalogParityOptions {
  /** Rule id, for running more than one instance. Default `translation-catalog-parity`. */
  readonly id?: string;
  /**
   * Where the catalogs live, as globs with a `{lang}` placeholder where the language
   * sits: `src/**\/locales/{lang}.json` (a file per language), `i18n/{lang}/*.json`
   * (a folder per language). Files that match one template and differ only in
   * `{lang}` form one catalog set, compared together. Empty = inert.
   */
  readonly catalogs?: readonly string[];
  /** The language every other language of a set is compared with. Default `'en'`. */
  readonly referenceLanguage?: string;
  /** Whether a violation fails CI. Default `true`. */
  readonly ciCritical?: boolean;
}

const DEFAULT_ID = 'translation-catalog-parity';
const LANG_PLACEHOLDER = '{lang}';
const KEY_SEPARATOR = '.';
/** i18next's plural suffixes, every CLDR category. */
const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/u;

interface Template {
  /** The template with `{lang}` as `*`, for `ctx.glob`. */
  readonly glob: string;
  /** Anchored matcher over a repo-relative path, capturing the language with its indices. */
  readonly matcher: RegExp;
  readonly source: string;
}

function compileTemplate(source: string): Template {
  if (!source.includes(LANG_PLACEHOLDER)) {
    throw new Error(`translation-catalog-parity: catalog template ${JSON.stringify(source)} has no ${LANG_PLACEHOLDER} placeholder`);
  }
  const [head = '', ...rest] = source.split(LANG_PLACEHOLDER);
  const toRegex = (glob: string): string =>
    glob
      .split('**/')
      .map((part) => part.split('**').map((chunk) => chunk.split('*').map(escapeRegExp).join('[^/]*')).join('.*'))
      .join('(?:.*/)?');
  const pattern = `^${toRegex(head)}([^/]+?)${rest.map(toRegex).join('([^/]+?)')}$`;
  return { glob: source.replaceAll(LANG_PLACEHOLDER, '*'), matcher: new RegExp(pattern, 'du'), source };
}

/** Every leaf key of a catalog, with the plural suffix removed, and the plural categories it named. */
function splitPlural(key: string): { base: string; category: string | null } {
  const match = PLURAL_SUFFIX.exec(key);
  if (match === null) return { base: key, category: null };
  return { base: key.slice(0, match.index), category: match[1] ?? null };
}

/** The plural bases of a catalog's keys, each with the categories it carries. */
function pluralForms(keys: readonly string[]): Map<string, Set<string>> {
  const forms = new Map<string, Set<string>>();
  for (const key of keys) {
    const { base, category } = splitPlural(key);
    if (category === null) continue;
    const seen = forms.get(base) ?? new Set<string>();
    seen.add(category);
    forms.set(base, seen);
  }
  return forms;
}

/** The plural categories a language needs, per CLDR; `null` for a tag Intl does not know. */
function requiredCategories(lang: string): readonly string[] | null {
  try {
    return new Intl.PluralRules(lang).resolvedOptions().pluralCategories;
  } catch {
    return null;
  }
}

/**
 * Every language of a catalog set says the same things, with every plural form
 * its language needs.
 *
 * A key only one language has renders as a bare `login.submit` in exactly the
 * sessions nobody on the team looks at, and a Polish plural missing its `_few`
 * form renders the `_other` sentence for one count range only. The key checks of
 * `translation-key-exists` and `translation-dead-keys` read ONE language, so
 * nothing else keeps the languages in step.
 *
 * Plural suffixes are collapsed before the comparison: Polish carries `_few`
 * and `_many` where English has only `_one` and `_other`, which is two languages
 * agreeing, not a missing key. Each language must then carry every category
 * `Intl.PluralRules(lang)` lists for each plural base it uses.
 *
 * Catalogs are read with the loader `translation-dead-keys` uses, so the two
 * checks flatten a file the same way and a malformed file is reported, never
 * skipped.
 */
export function createTranslationCatalogParityRule(options: TranslationCatalogParityOptions = {}): IMetaRule {
  const id = options.id ?? DEFAULT_ID;
  const templates = (options.catalogs ?? []).map(compileTemplate);
  const reference = options.referenceLanguage ?? 'en';

  return {
    id,
    category: 'source-text',
    ciCritical: options.ciCritical ?? true,
    description:
      'Every language of an i18n catalog set carries the keys the reference language has (plural suffixes collapsed) and every plural form its language needs.',
    run(ctx) {
      const violations: IViolation[] = [];
      const report = (file: string, message: string): void => {
        violations.push({ file, rule: id, message });
      };

      /** Set key (the path with `{lang}`) to language to file. */
      const sets = new Map<string, Map<string, string>>();
      const seen = new Set<string>();
      for (const template of templates) {
        const files = ctx.glob(template.glob).map((file) => file.split('\\').join('/'));
        let matched = 0;
        for (const file of files) {
          const match = template.matcher.exec(file);
          const span = match?.indices?.[1];
          if (match === null || span === undefined) continue;
          matched += 1;
          if (seen.has(file)) continue;
          seen.add(file);
          const key = `${file.slice(0, span[0])}${LANG_PLACEHOLDER}${file.slice(span[1])}`;
          const set = sets.get(key) ?? new Map<string, string>();
          set.set(match[1] ?? '', file);
          sets.set(key, set);
        }
        if (matched === 0) report(template.source, `No catalog file matches \`${template.source}\`, so nothing was compared. Fix the glob.`);
      }

      for (const [key, set] of [...sets].sort(([a], [b]) => (a < b ? -1 : 1))) {
        const keysByLang = new Map<string, string[]>();
        for (const [lang, file] of [...set].sort(([a], [b]) => (a < b ? -1 : 1))) {
          const loaded = catalogsForNamespace('catalog', [{ file }], {
            cwd: ctx.root,
            defaultNamespace: 'catalog',
            keySeparator: KEY_SEPARATOR,
          });
          const catalog = loaded.catalogs[0];
          if (catalog === undefined) {
            report(file, `The catalog could not be read, so nothing in it can be compared (${loaded.errors.join('; ')}).`);
            continue;
          }
          keysByLang.set(lang, [...catalog.leaves]);
        }

        for (const [lang, keys] of keysByLang) {
          const required = requiredCategories(lang);
          if (required === null) continue;
          for (const [base, present] of pluralForms(keys)) {
            const missing = required.filter((category) => !present.has(category));
            if (missing.length > 0) {
              report(
                set.get(lang) ?? key,
                `Plural "${base}" has no ${missing.map((category) => `_${category}`).join(', ')} form; ${lang} needs ${required.map((category) => `_${category}`).join(', ')}.`,
              );
            }
          }
        }

        const referenceFile = set.get(reference) ?? key.replace(LANG_PLACEHOLDER, reference);
        const referenceName = posix.basename(referenceFile);
        const referenceKeys = keysByLang.get(reference);
        if (referenceKeys === undefined) {
          if (!set.has(reference)) {
            report(referenceFile, `The set has catalogs but no ${referenceName} to compare them with.`);
          }
          continue;
        }
        const referenceBases = new Set(referenceKeys.map((k) => splitPlural(k).base));

        for (const [lang, keys] of keysByLang) {
          if (lang === reference) continue;
          const bases = new Set(keys.map((k) => splitPlural(k).base));
          const missing = [...referenceBases].filter((base) => !bases.has(base)).sort();
          const extra = [...bases].filter((base) => !referenceBases.has(base)).sort();
          const file = set.get(lang) ?? key;
          if (missing.length > 0) {
            report(file, `Missing ${String(missing.length)} key(s) ${referenceName} has: ${missing.join(', ')}.`);
          }
          if (extra.length > 0) {
            report(file, `Carries ${String(extra.length)} key(s) ${referenceName} does not: ${extra.join(', ')}.`);
          }
        }
      }
      return violations;
    },
  };
}
