import { describe, expect, test } from 'bun:test';

import { createTranslationCatalogParityRule } from '../../src/i18n';
import { createFixture } from '../test-utils/diskFixture';

const FEATURE = 'src/features/invoices/locales';
const SHARED = 'src/lib/i18n/locales';

const OPTIONS = { catalogs: ['src/**/locales/{lang}.json'], referenceLanguage: 'en' };

/** A folder's two catalogs as files. */
function catalogs(dir: string, en: unknown, pl: unknown): Record<string, string> {
  return { [`${dir}/en.json`]: JSON.stringify(en), [`${dir}/pl.json`]: JSON.stringify(pl) };
}

function run(files: Record<string, string>, options = OPTIONS) {
  const fixture = createFixture(files);
  return createTranslationCatalogParityRule(options).run?.(fixture.context()) ?? [];
}

describe('translation-catalog-parity', () => {
  test('is inert with no catalogs', () => {
    const fixture = createFixture(catalogs(FEATURE, { a: 'A' }, {}));
    expect(createTranslationCatalogParityRule().run?.(fixture.context())).toEqual([]);
  });

  test('passes two catalogs that say the same things', () => {
    const files = catalogs(
      FEATURE,
      { list: { title: 'Invoices', empty: 'No invoices' } },
      { list: { title: 'Faktury', empty: 'Brak faktur' } },
    );
    expect(run(files)).toEqual([]);
  });

  test('reports a key the other catalog is missing, in the shared folder too', () => {
    const violations = run(catalogs(SHARED, { common: { save: 'Save', cancel: 'Cancel' } }, { common: { save: 'Zapisz' } }));
    expect(violations).toHaveLength(1);
    expect(violations[0]?.rule).toBe('translation-catalog-parity');
    expect(violations[0]?.file).toBe(`${SHARED}/pl.json`);
    expect(violations[0]?.message).toMatch(/Missing 1 key\(s\) en\.json has: common\.cancel\./u);
  });

  test('reports a key only the other catalog carries', () => {
    const violations = run(catalogs(FEATURE, { title: 'Invoices' }, { title: 'Faktury', subtitle: 'Wszystkie' }));
    expect(violations.map((v) => v.message).join('\n')).toMatch(/Carries 1 key\(s\) en\.json does not: subtitle\./u);
  });

  test('treats Polish _few and _many beside English _one and _other as the same key', () => {
    const files = catalogs(
      FEATURE,
      { count_one: '{{count}} invoice', count_other: '{{count}} invoices' },
      {
        count_one: '{{count}} faktura',
        count_few: '{{count}} faktury',
        count_many: '{{count}} faktur',
        count_other: '{{count}} faktury',
      },
    );
    expect(run(files)).toEqual([]);
  });

  test('reports a Polish plural without the forms Polish needs', () => {
    const files = catalogs(
      FEATURE,
      { count_one: '{{count}} invoice', count_other: '{{count}} invoices' },
      { count_one: '{{count}} faktura', count_other: '{{count}} faktury' },
    );
    const violations = run(files);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.file).toBe(`${FEATURE}/pl.json`);
    expect(violations[0]?.message).toMatch(/Plural "count" has no _few, _many form/u);
  });

  test('reports an English plural without its _other form', () => {
    const files = catalogs(
      FEATURE,
      { count_one: '{{count}} invoice' },
      { count_one: 'a', count_few: 'b', count_many: 'c', count_other: 'd' },
    );
    expect(run(files).map((v) => v.message).join('\n')).toMatch(/Plural "count" has no _other form; en needs _one, _other\./u);
  });

  test('checks every folder the template matches, nested ones included', () => {
    const files = {
      ...catalogs(FEATURE, { a: 'A' }, { a: 'A' }),
      ...catalogs('src/features/news/band/locales', { a: 'A', b: 'B' }, { a: 'A' }),
    };
    expect(run(files).map((v) => v.file)).toEqual(['src/features/news/band/locales/pl.json']);
  });

  test('a {lang} directory segment groups the files of one namespace', () => {
    const files = {
      'i18n/en/common.json': JSON.stringify({ a: 'A', b: 'B' }),
      'i18n/pl/common.json': JSON.stringify({ a: 'A' }),
      'i18n/en/auth.json': JSON.stringify({ x: 'X' }),
      'i18n/pl/auth.json': JSON.stringify({ x: 'X' }),
    };
    const violations = run(files, { catalogs: ['i18n/{lang}/*.json'], referenceLanguage: 'en' });
    expect(violations.map((v) => v.file)).toEqual(['i18n/pl/common.json']);
  });

  test('reports a catalog that is not valid JSON instead of skipping it', () => {
    const violations = run({ [`${FEATURE}/en.json`]: '{"a": "A"}', [`${FEATURE}/pl.json`]: '{"a": ' });
    expect(violations.map((v) => v.message).join('\n')).toMatch(/pl\.json/u);
    expect(violations[0]?.file).toBe(`${FEATURE}/pl.json`);
  });

  test('reports a folder with catalogs but no reference language', () => {
    const violations = run({ [`${FEATURE}/pl.json`]: '{"a": "A"}' });
    expect(violations.map((v) => v.message).join('\n')).toMatch(/no en\.json to compare them with/u);
  });

  test('reports a catalog set that matches no file, so a wrong glob is not a silent pass', () => {
    const violations = run({}, { catalogs: ['src/**/locales/{lang}.json'], referenceLanguage: 'en' });
    expect(violations).toHaveLength(1);
    expect(violations[0]?.message).toMatch(/No catalog file matches/u);
  });

  test('judges an ordinal key against the ordinal categories, not the cardinal ones', () => {
    const files = catalogs(
      FEATURE,
      { place_ordinal_one: '{{count}}st', place_ordinal_two: '{{count}}nd', place_ordinal_few: '{{count}}rd', place_ordinal_other: '{{count}}th' },
      { place_ordinal_other: '{{count}}.' },
    );
    expect(run(files)).toEqual([]);
    const missingFew = catalogs(
      FEATURE,
      { place_ordinal_one: 'a', place_ordinal_other: 'b' },
      { place_ordinal_other: 'c' },
    );
    expect(run(missingFew).map((v) => v.message).join('\n')).toMatch(/Ordinal plural "place" has no _ordinal_two, _ordinal_few form; en needs _ordinal_one, _ordinal_two, _ordinal_few, _ordinal_other\./u);
  });

  test('a key that only ends like a plural form is ordinary when declared in ordinaryKeys', () => {
    const files = catalogs(FEATURE, { step_one: 'First step', step_two: 'Second step' }, { step_one: 'Krok pierwszy', step_two: 'Krok drugi' });
    expect(run(files).map((v) => v.message).join('\n')).toMatch(/Plural "step" has no _other form/u);
    expect(run(files, { ...OPTIONS, ordinaryKeys: ['step_*'] })).toEqual([]);
    const drift = catalogs(FEATURE, { step_one: 'First' }, {});
    expect(run(drift, { ...OPTIONS, ordinaryKeys: ['step_one'] }).map((v) => v.message).join('\n')).toMatch(/Missing 1 key\(s\) en\.json has: step_one\./u);
  });

  test('reports a catalog with a byte order mark as unreadable instead of passing it', () => {
    const files = { [`${FEATURE}/en.json`]: '{"a": "A"}', [`${FEATURE}/pl.json`]: '\uFEFF{"a": "A"}' };
    const violations = run(files);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.file).toBe(`${FEATURE}/pl.json`);
    expect(violations[0]?.message).toMatch(/could not be read/u);
  });

  test('rejects a template with more than one {lang} placeholder', () => {
    expect(() => createTranslationCatalogParityRule({ catalogs: ['i18n/{lang}/{lang}.json'] })).toThrow(/exactly one/u);
  });

  test('rejects a template with no {lang} placeholder', () => {
    expect(() => createTranslationCatalogParityRule({ catalogs: ['src/locales/en.json'] })).toThrow(/exactly one/u);
  });
});
