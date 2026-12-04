import { ruleTester } from '@noctcore/eslint-test-utils';

import { zustandRequireSelectorRule } from '../../src/rules/zustand-require-selector';

const FILE = 'src/settings/ThemeSection.hooks.ts';

ruleTester.run('zustand-require-selector', zustandRequireSelectorRule, {
  valid: [
    // A selector.
    { code: 'const theme = useUIStore((s) => s.theme);', filename: FILE },
    // A shallow selector.
    {
      code: 'const { a, b } = useUIStore(useShallow((s) => ({ a: s.a, b: s.b })));',
      filename: FILE,
    },
    // Not hook calls.
    { code: 'const state = useUIStore.getState();', filename: FILE },
    { code: 'const off = useUIStore.subscribe(listener);', filename: FILE },
    // Not a store hook by name or by binding.
    { code: 'const value = useThing();', filename: FILE },
    { code: 'const client = useStore();', filename: FILE },
    // A store created in the file, called with a selector.
    {
      code: `import { create } from 'zustand';
const useCounter = create<State>()((set) => ({ n: 0 }));
const n = useCounter((s) => s.n);`,
      filename: FILE,
    },
    // A store created in the file that is not called without arguments.
    {
      code: `import { create } from 'zustand';
export const useCounter = create((set) => ({ n: 0 }));`,
      filename: FILE,
    },
    // A create from some other module is not a zustand store.
    {
      code: `import { create } from 'some-lib';
const useCounter = create(() => ({}));
const all = useCounter();`,
      filename: FILE,
    },
    // The allowlist.
    {
      code: 'const state = useTinyStore();',
      filename: FILE,
      options: [{ allowHooks: ['useTinyStore'] }],
    },
    // A narrower pattern.
    {
      code: 'const state = useUpdateStore();',
      filename: FILE,
      options: [{ storeHookPattern: '^useUI.*Store$' }],
    },
  ],
  invalid: [
    {
      code: 'const { theme, setTheme } = useUIStore();',
      filename: FILE,
      errors: [{ messageId: 'missingSelector', data: { name: 'useUIStore' }, line: 1, column: 29 }],
    },
    {
      code: 'const updates = useUpdateStore();',
      filename: FILE,
      errors: [{ messageId: 'missingSelector', data: { name: 'useUpdateStore' } }],
    },
    // Bound to create() in the file, with a name the pattern would miss.
    {
      code: `import { create } from 'zustand';
const useCounter = create((set) => ({ n: 0 }));
const all = useCounter();`,
      filename: FILE,
      errors: [{ messageId: 'missingSelector', data: { name: 'useCounter' }, line: 3 }],
    },
    // The curried form, with a middleware.
    {
      code: `import { create } from 'zustand';
import { persist } from 'zustand/middleware';
export const useCart = create<CartState>()(persist((set) => ({ items: [] }), { name: 'cart' }));
export function Cart() { const { items } = useCart(); return null; }`,
      filename: FILE,
      errors: [{ messageId: 'missingSelector', data: { name: 'useCart' } }],
    },
    // A renamed import and the equality-fn factory.
    {
      code: `import { create as makeStore } from 'zustand';
import { createWithEqualityFn } from 'zustand/traditional';
const useA = makeStore(() => ({}));
const useB = createWithEqualityFn(() => ({}));
const a = useA();
const b = useB();`,
      filename: FILE,
      errors: [{ messageId: 'missingSelector' }, { messageId: 'missingSelector' }],
    },
    // The call comes before the declaration in the file.
    {
      code: `import { create } from 'zustand';
function Panel() { return useCounter(); }
const useCounter = create(() => ({}));`,
      filename: FILE,
      errors: [{ messageId: 'missingSelector' }],
    },
    // A custom pattern.
    {
      code: 'const s = useSettingsState();',
      filename: FILE,
      options: [{ storeHookPattern: '^use.*State$' }],
      errors: [{ messageId: 'missingSelector' }],
    },
    // The allowlist does not cover other stores.
    {
      code: 'const s = useUIStore();',
      filename: FILE,
      options: [{ allowHooks: ['useTinyStore'] }],
      errors: [{ messageId: 'missingSelector' }],
    },
  ],
});
