import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

import { requireEffectCancellationRule } from '../../src/rules/require-effect-cancellation';

const repeat = (count: number, line: (index: number) => string): string =>
  Array.from({ length: count }, (_, index) => line(index)).join('\n');

const linter = new Linter({ configType: 'flat' });
const lint = (code: string): void => {
  const config = [
    {
      languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
      plugins: { r: { rules: { checked: requireEffectCancellationRule } } },
      rules: { 'r/checked': 'error' },
    },
  ];
  expect(linter.verify(code, config as never)).toHaveLength(0);
};

// Every late update looks for the token check that covers it.
describe('updates behind a counter token', () => {
  it('stays near-linear in guards, updates and awaits', () => {
    const file = (count: number): string => `function C() {
      const [rows, setRows] = useState([]);
      const latest = useRef(0);
      useEffect(() => {
        const ticket = ++latest.current;
        (async () => {
          ${repeat(count, () => 'await next(); if (ticket !== latest.current) return; setRows([]);')}
        })();
        load().then(() => {
          if (ticket === latest.current && ${repeat(count, () => 'ready &&')} ready) {
            ${repeat(count, () => 'setRows([]);')}
          }
        });
      }, []);
    }`;
    expectLinearScaling(file(250), file(2000), lint);
  }, 60_000);
});
