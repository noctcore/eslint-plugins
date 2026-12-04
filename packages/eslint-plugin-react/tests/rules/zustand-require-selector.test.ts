import { ruleTester } from '@noctcore/eslint-test-utils';

import { zustandRequireSelectorRule } from '../../src/rules/zustand-require-selector';

const FILE = 'src/settings.hooks.ts';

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
    // A typed hook from a state library that takes no selector by design.
    {
      code: `import { useStore } from 'react-redux';
export const useAppStore = useStore.withTypes<AppStore>();
const store = useAppStore();`,
      filename: FILE,
    },
    { code: `import { useRootStore } from 'mobx-react';\nconst root = useRootStore();`, filename: FILE },
    // A local binding that is not a zustand factory.
    { code: 'const useRootStore = () => useContext(RootContext);\nconst root = useRootStore();', filename: FILE },
    { code: 'function useRootStore() { return 1; }\nconst root = useRootStore();', filename: FILE },
    // Shadowing: the inner binding is a parameter, not the store.
    {
      code: `import { create } from 'zustand';
const useCounter = create(() => ({}));
function run(useCounter) { return useCounter(); }`,
      filename: FILE,
    },
    // A vanilla store with a selector.
    {
      code: `import { useStore } from 'zustand';\nconst n = useStore(store, (s) => s.n);`,
      filename: FILE,
    },
    // useStore from a library that is not zustand.
    { code: `import { useStore } from 'react-redux';\nconst s = useStore(store);`, filename: FILE },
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
    // The vanilla form with no selector.
    {
      code: `import { useStore } from 'zustand';\nconst all = useStore(store);`,
      filename: FILE,
      errors: [{ messageId: 'missingVanillaSelector', line: 2 }],
    },
    {
      code: `import * as z from 'zustand';\nconst all = z.useStore(store);`,
      filename: FILE,
      errors: [{ messageId: 'missingVanillaSelector' }],
    },
    // zustand/react and a namespace create.
    {
      code: `import { create } from 'zustand/react';
const useA = create(() => ({}));
const a = useA();`,
      filename: FILE,
      errors: [{ messageId: 'missingSelector', data: { name: 'useA' } }],
    },
    {
      code: `import * as z from 'zustand';
const useB = z.create<S>()(() => ({}));
const b = useB();`,
      filename: FILE,
      errors: [{ messageId: 'missingSelector', data: { name: 'useB' } }],
    },
    // An explicit undefined selector is no selector.
    {
      code: 'const s = useUIStore(undefined);',
      filename: FILE,
      errors: [{ messageId: 'missingSelector' }],
    },
    // The store still reports inside a function that does not shadow it.
    {
      code: `import { create } from 'zustand';
const useCounter = create(() => ({}));
function Panel() { return useCounter(); }`,
      filename: FILE,
      errors: [{ messageId: 'missingSelector' }],
    },
    // An import from another module still goes by the name pattern.
    {
      code: `import { useUIStore } from './stores/ui';\nconst s = useUIStore();`,
      filename: FILE,
      errors: [{ messageId: 'missingSelector' }],
    },
    // A bad pattern is a config error, not a crash.
    {
      code: 'const s = useUIStore();',
      filename: FILE,
      options: [{ storeHookPattern: '(' }],
      errors: [{ messageId: 'invalidPattern', data: { pattern: '(' } }],
    },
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
