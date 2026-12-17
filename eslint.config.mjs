import next from '@next/eslint-plugin-next';
import ts from '@typescript-eslint/eslint-plugin';

// Shared source packages and the public site. Applications with their own
// flat configuration keep their framework and domain-specific rules.
export default [
  { ignores: ['**/.next/**', '**/dist/**', '**/coverage/**', '**/next-env.d.ts', '**/.turbo/**'] },
  ...ts.configs['flat/recommended'],
  {
    files: ['**/*.tsx', '**/*.jsx'],
    plugins: { '@next/next': next },
    rules: { '@next/next/no-img-element': 'warn' },
  },

  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
];
