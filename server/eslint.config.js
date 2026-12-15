import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['node_modules/**'] },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      // `const { a, ...rest } = x` where `a` is intentionally stripped from `rest`.
      'no-unused-vars': ['error', { ignoreRestSiblings: true }],
    },
  },
];
