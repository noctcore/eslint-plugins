import type { IMetaCtx } from '@noctcore/harness';

import { isGlobPattern, matchesGlob } from '../rules/glob-match';
import { stripTrailingSlashes } from '../rules/shared';

/*
 * Just enough of the Prisma schema language for the rules that reason about
 * models, their columns and the relations that hold a foreign key.
 *
 * Deliberately not a full parser: it reads `model` blocks (enums, generators
 * and the datasource are skipped), one field per line, the `@relation(fields:
 * [...], references: [...])` of a field and the `@@map` of a block. A line it
 * cannot split is left out rather than guessed at.
 */

export interface SchemaFile {
  readonly file: string;
  readonly source: string;
}

export interface SchemaField {
  readonly name: string;
  /** The type without `?` or `[]`: a scalar (`String`), an enum or a model. */
  readonly type: string;
  readonly optional: boolean;
  readonly list: boolean;
  /** Everything after the type, comments removed. */
  readonly attributes: string;
  readonly line: number;
}

/** A relation field that holds the foreign key (the side with `fields:`). */
export interface SchemaRelation {
  /** The relation field (`customer`). */
  readonly field: string;
  /** The model it points at. */
  readonly target: string;
  /** The local FK columns, in declaration order. */
  readonly fields: readonly string[];
  readonly references: readonly string[];
  readonly line: number;
}

export interface SchemaModel {
  readonly name: string;
  /** The database table: the `@@map` name, else the model name. */
  readonly table: string;
  readonly file: string;
  /** 1-based line of the `model` keyword. */
  readonly line: number;
  readonly fields: readonly SchemaField[];
  readonly relations: readonly SchemaRelation[];
}

/** Drop a `//` comment that is not inside a double-quoted string. */
function stripLineComment(line: string): string {
  let inString = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '\\' && inString) {
      index += 1;
      continue;
    }
    if (char === '"') inString = !inString;
    if (!inString && char === '/' && line[index + 1] === '/') return line.slice(0, index);
  }
  return line;
}

/** Split on commas that are not nested in brackets, parentheses, braces or strings. */
function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inString = false;
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"' && text[index - 1] !== '\\') inString = !inString;
    if (inString) continue;
    if (char === '(' || char === '[' || char === '{') depth += 1;
    if (char === ')' || char === ']' || char === '}') depth -= 1;
    if (char === ',' && depth === 0) {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim()).filter((part) => part !== '');
}

/** The entries of the bracket list that follows `key:`, or `null` when there is none. */
function bracketList(text: string, key: string): string[] | null {
  const match = new RegExp(`\\b${key}\\s*:\\s*\\[`, 'u').exec(text);
  if (match === null) return null;
  let depth = 0;
  const open = match.index + match[0].length - 1;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === '[') depth += 1;
    if (text[index] === ']') depth -= 1;
    if (depth === 0) return splitTopLevel(text.slice(open + 1, index));
  }
  return null;
}

const FIELD_LINE = /^([A-Za-z_]\w*)\s+([A-Za-z_]\w*)(\[\])?(\?)?(?:\s+(.*))?$/u;
const MAP = /^@@map\s*\(\s*(?:name\s*:\s*)?"((?:[^"\\]|\\.)*)"/u;

function parseModelBody(name: string, file: string, modelLine: number, body: string): SchemaModel {
  const fields: SchemaField[] = [];
  const relations: SchemaRelation[] = [];
  let table = name;
  body.split('\n').forEach((raw, offset) => {
    const line = modelLine + offset;
    const text = stripLineComment(raw).trim();
    if (text === '') return;
    if (text.startsWith('@@')) {
      const mapped = MAP.exec(text)?.[1];
      if (mapped !== undefined) table = mapped.replace(/\\(.)/gu, '$1');
      return;
    }
    const field = FIELD_LINE.exec(text);
    if (field === null) return;
    const [, fieldName = '', type = '', list, optional, attributes = ''] = field;
    fields.push({ name: fieldName, type, list: list !== undefined, optional: optional !== undefined, attributes, line });
    const relation = /@relation\s*\((.*)\)/u.exec(attributes);
    const keys = relation === null ? null : bracketList(relation[1] ?? '', 'fields');
    if (relation !== null && keys !== null) {
      relations.push({
        field: fieldName,
        target: type,
        fields: keys,
        references: bracketList(relation[1] ?? '', 'references') ?? [],
        line,
      });
    }
  });
  return { name, table, file, line: modelLine, fields, relations };
}

/** Every `model` block of the schema files, in file order. */
export function parseSchemaModels(files: readonly SchemaFile[]): SchemaModel[] {
  const models: SchemaModel[] = [];
  for (const { file, source } of files) {
    for (const match of source.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gmu)) {
      const [, name = '', body = ''] = match;
      const modelLine = source.slice(0, match.index).split('\n').length;
      models.push(parseModelBody(name, file, modelLine, body));
    }
  }
  return models;
}

/**
 * The models of the schema at `schemaPath` (a `.prisma` file, or a folder whose
 * `.prisma` files are read recursively), or `null` when nothing with a model
 * could be read. The caller reports the `null`: an unreadable schema must never
 * read as "no model".
 */
export function readSchemaModels(ctx: IMetaCtx, schemaPath: string): SchemaModel[] | null {
  const base = stripTrailingSlashes(schemaPath);
  const files = ctx.glob(`${base}/**/*.prisma`).sort();
  const paths = files.length > 0 ? files : [base];
  const sources: SchemaFile[] = [];
  for (const file of paths) {
    const source = ctx.read(file);
    if (source === null) return null;
    sources.push({ file, source });
  }
  const models = parseSchemaModels(sources);
  return models.length > 0 ? models : null;
}

/**
 * Whether column `name` matches a `tenantFields` entry: an exact name, or a
 * pattern (`*TenantId`) read with the package's glob matcher.
 */
export function matchesTenantField(name: string, entry: string): boolean {
  return isGlobPattern(entry) ? matchesGlob(name, entry) : name === entry;
}

/** Whether `model` has, for every `tenantFields` entry, a column matching it. */
export function isTenantBearing(model: SchemaModel, tenantFields: readonly string[]): boolean {
  return (
    tenantFields.length > 0 &&
    tenantFields.every((entry) => model.fields.some((field) => matchesTenantField(field.name, entry)))
  );
}

/** The models carrying every `tenantFields` entry, in schema order. */
export function tenantBearingModels(models: readonly SchemaModel[], tenantFields: readonly string[]): SchemaModel[] {
  return models.filter((model) => isTenantBearing(model, tenantFields));
}

/** Prisma's delegate accessor for a model: the name with a lowercased initial. */
export function delegateOf(model: string): string {
  return model.length === 0 ? model : `${model[0]?.toLowerCase() ?? ''}${model.slice(1)}`;
}
