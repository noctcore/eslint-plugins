// Logger-call detection lives in @noctcore/eslint-utils; re-exported so the
// rules keep one import site.
export {
  DEFAULT_LOGGERS,
  DEFAULT_LOG_METHODS,
  loggerCallMatcher,
  loggerCallMethod,
  loggerCallOptionProperties,
  type LoggerCallMatcher,
  type LoggerCallOptions,
} from '@noctcore/eslint-utils';

import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';

/**
 * Split on camelCase, snake_case and kebab-case boundaries only, never inside an acronym run (the
 * behaviour before acronym splitting). The rules read flag and metadata exemptions from these, so an
 * acronym can not create an exemption segment (`DIDAccessToken` has no `did` flag prefix).
 */
export function plainSegments(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^a-zA-Z0-9]+/)
    .join(' ')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Lowercased segments of a name, split on camelCase, snake_case and kebab-case
 * boundaries and on the end of an acronym run: `CSRFToken` gives `csrf`,
 * `token`; `userID` gives `user`, `id`; `base64Key` gives `base64`, `key`. A
 * run needs two or more capitals to split, so `OAuthToken` stays `oauth`,
 * `token`, and a lone trailing `s` stays with its acronym (`SSNs` is `ssns`,
 * `APIsToken` is `apis`, `token`).
 */
export function nameSegments(name: string): string[] {
  return plainSegments(name.replace(/([A-Z]{2,})([A-Z](?!s(?![a-z]))[a-z])/g, '$1 $2'));
}

/** Name with all non-alphanumerics stripped, lowercased (`api_key` → `apikey`). */
export function compactName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Options of {@link makeNameMatcher}. */
export interface NameMatcherOptions {
  /**
   * Also match a plural segment against a single-word pattern: `passwords`,
   * `authTokens` (`s`), `addresses` (`es`) and `policies` (`ies`) match
   * `password`, `token`, `address` and `policy`. Default `false`.
   */
  readonly matchPlurals?: boolean;
}

/**
 * The singular forms a segment could be the plural of: `ies` gives `y`
 * (`policies`), `es` is stripped only after s, x, z, ch or sh (`addresses`,
 * `boxes`), and any other plural just loses its `s` (`tokens`, so `secretes`
 * is not `secret`).
 */
function singularCandidates(segment: string): string[] {
  const candidates: string[] = [];
  if (segment.endsWith('ies') && segment.length > 3) {
    candidates.push(`${segment.slice(0, -3)}y`);
  }
  if (/(?:s|x|z|ch|sh)es$/.test(segment)) {
    candidates.push(segment.slice(0, -2));
  }
  if (segment.endsWith('s') && !segment.endsWith('ss') && segment.length > 1) {
    candidates.push(segment.slice(0, -1));
  }
  return candidates;
}

/**
 * Build a name matcher from a list of name patterns. A single-word pattern
 * (`token`) matches a camelCase / snake_case SEGMENT (`accessToken`,
 * `access_token`, `CSRFToken`) but not a longer word that merely contains it
 * (`tokenize`). A multi-word pattern (`apiKey`) matches on the compacted name
 * (`myApiKey` → `myapikey` contains `apikey`). With `matchPlurals`, a segment
 * that is the simple plural of a single-word pattern matches too. A single-word
 * pattern also matches the plain camelCase segments of a name, so a compact
 * pattern (`csrftoken`) keeps matching `CSRFToken` as it did before acronym
 * runs were split.
 */
export function makeNameMatcher(
  patterns: readonly string[],
  options: NameMatcherOptions = {},
): (name: string) => boolean {
  const matchPlurals = options.matchPlurals === true;
  const single = new Set<string>();
  const multi: string[] = [];
  for (const pattern of patterns) {
    // Classified by plain segments, as before acronym splitting, so a custom
    // acronym-shaped pattern (`IDToken`) does not widen to a substring match.
    const segs = plainSegments(pattern);
    if (segs.length <= 1) {
      single.add(compactName(pattern));
    } else {
      multi.push(compactName(pattern));
    }
  }
  return (name: string): boolean => {
    const segs = new Set([...nameSegments(name), ...plainSegments(name)]);
    for (const seg of segs) {
      if (single.has(seg)) {
        return true;
      }
      if (matchPlurals && singularCandidates(seg).some((c) => single.has(c))) {
        return true;
      }
    }
    const flat = compactName(name);
    return multi.some((p) => flat.includes(p));
  };
}

/** The event field name the event rules read by default. */
export const DEFAULT_EVENT_FIELD = 'event';

/** A property's static key name, or null for a computed / non-string key. */
export function staticKeyName(property: TSESTree.Property): string | null {
  if (property.computed) {
    return null;
  }
  const key = property.key;
  if (key.type === AST_NODE_TYPES.Identifier) {
    return key.name;
  }
  if (key.type === AST_NODE_TYPES.Literal && typeof key.value === 'string') {
    return key.value;
  }
  return null;
}

/** What a logger call's arguments say about its structured payload. */
export interface LogPayload {
  /** The object-literal arguments, in order. */
  readonly objects: readonly TSESTree.ObjectExpression[];
  /**
   * True when some argument may carry fields the rule cannot see: a spread
   * argument, or a value that is neither a literal nor an object literal (an
   * identifier, a call, a member access), which may be a context object built
   * elsewhere.
   */
  readonly opaque: boolean;
}

/** Arguments that can never be a structured payload: strings, numbers, booleans, templates. */
function isPlainValue(node: TSESTree.Node): boolean {
  return node.type === AST_NODE_TYPES.Literal || node.type === AST_NODE_TYPES.TemplateLiteral;
}

/** Read the direct arguments of a logger call as a structured payload. */
export function logPayload(node: TSESTree.CallExpression): LogPayload {
  const objects: TSESTree.ObjectExpression[] = [];
  let opaque = false;
  for (const argument of node.arguments) {
    if (argument.type === AST_NODE_TYPES.ObjectExpression) {
      objects.push(argument);
    } else if (!isPlainValue(argument)) {
      opaque = true;
    }
  }
  return { objects, opaque };
}

/** True when an object literal spreads another value into itself. */
export function hasSpread(object: TSESTree.ObjectExpression): boolean {
  return object.properties.some((property) => property.type === AST_NODE_TYPES.SpreadElement);
}

/** The last property of an object literal whose static key is `name`, or null. */
export function findProperty(
  object: TSESTree.ObjectExpression,
  name: string,
): TSESTree.Property | null {
  let found: TSESTree.Property | null = null;
  for (const property of object.properties) {
    if (property.type === AST_NODE_TYPES.Property && staticKeyName(property) === name) {
      found = property;
    }
  }
  return found;
}
