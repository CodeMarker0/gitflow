import ts from 'typescript-eslint'
import vue from 'eslint-plugin-vue'
export default [
  ...ts.configs.recommended,
  { files: ['tests/*.cjs'], rules: { '@typescript-eslint/no-require-imports': 'off' } },
  ...vue.configs['flat/essential'],
  {
    files: ['**/*.vue'],
    languageOptions: { parserOptions: { parser: ts.parser } },
    rules: { 'vue/multi-word-component-names': 'off' },
  },
  { rules: { '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }] } },
]
