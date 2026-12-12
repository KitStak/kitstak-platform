import { defineConfig, globalIgnores } from 'eslint/config';
import nextTs from 'eslint-config-next/typescript';

/**
 * Lint for the matrix harness: the same TypeScript rules the apps use (eslint-config-next/typescript)
 * and the copy rule, because the runner prints what people read (refusals, results). No em or en
 * dashes; ranges read "to".
 */
const eslintConfig = defineConfig([
  ...nextTs,
  {
    files: ['src/**/*.ts', 'scripts/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'Literal[value=/[\\u2013\\u2014]/]',
          message: 'No em or en dashes in copy. Use "to" for ranges or a middle dot.',
        },
        {
          selector: 'TemplateElement[value.raw=/[\\u2013\\u2014]/]',
          message: 'No em or en dashes in copy. Use "to" for ranges or a middle dot.',
        },
      ],
    },
  },
  globalIgnores(['coverage/**', 'node_modules/**']),
]);

export default eslintConfig;
