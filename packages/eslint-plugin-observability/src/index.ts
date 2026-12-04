import { recommended } from './configs/recommended';
import { rules } from './rules';

/** Flat-config namespace: rule ids are keyed `noctcore-observability/<rule>`. */
const NAMESPACE = 'noctcore-observability';
const VERSION = '1.1.1';

const plugin = {
  meta: { name: '@noctcore/eslint-plugin-observability', version: VERSION },
  rules,
  configs: {} as Record<string, unknown>,
};

// The plugin references itself so `configs.recommended` is a drop-in flat-config
// block: `export default [observability.configs.recommended]`.
plugin.configs.recommended = {
  // Shown by the ESLint config inspector and in config error messages.
  name: `${NAMESPACE}/recommended`,
  plugins: { [NAMESPACE]: plugin },
  rules: recommended,
};

export { makeNameMatcher, nameSegments, type NameMatcherOptions } from './utils';
export { rules };
export const configs = plugin.configs;
export default plugin;
