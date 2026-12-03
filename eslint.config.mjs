// Lint: no HTML from outside, ever. The three content rules below are errors everywhere.
import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import react from 'eslint-plugin-react'
import nounsanitized from 'eslint-plugin-no-unsanitized'
import globals from 'globals'

const noHtmlProperties = ['innerHTML', 'outerHTML', 'insertAdjacentHTML'].map((property) => ({
  property,
  message: 'No HTML from outside, ever: render text nodes.'
}))

export default tseslint.config(
  { ignores: ['out/**', 'dist/**', 'release/**', 'node_modules/**', 'test-results/**', 'playwright-report/**', 'tests/e2e/tmp/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx,mts,mjs,cjs,js}'],
    languageOptions: { globals: { ...globals.node } }
  },
  {
    // electron-builder loads its hooks with require(): CommonJS by design.
    files: ['**/*.cjs'],
    languageOptions: { sourceType: 'commonjs', globals: { ...globals.node } },
    rules: { '@typescript-eslint/no-require-imports': 'off' }
  },
  {
    files: ['src/renderer/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } }
  },
  {
    files: ['**/*.{ts,tsx,mts,mjs,js}'],
    plugins: { react, 'no-unsanitized': nounsanitized },
    settings: { react: { version: '19' } },
    rules: {
      'react/no-danger': 'error',
      'no-restricted-properties': ['error', ...noHtmlProperties],
      'no-unsanitized/method': 'error',
      'no-unsanitized/property': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }]
    }
  }
)
