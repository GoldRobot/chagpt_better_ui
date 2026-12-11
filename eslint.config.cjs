const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
    { ignores: ['tmp/**'] },
    {
        files: ['*.user.js', 'tests/**/*.cjs', 'eslint.config.cjs'],
        languageOptions: { ecmaVersion: 2022 },
        rules: {
            ...js.configs.recommended.rules,
            curly: ['error', 'all'],
            eqeqeq: ['error', 'smart'],
            'no-loop-func': 'error',
            'no-shadow': 'error',
            'no-unreachable-loop': 'error',
            'no-unneeded-ternary': 'error',
            'no-unmodified-loop-condition': 'error',
            'no-unused-expressions': 'error',
            'no-var': 'error',
            'prefer-const': 'error',
            'require-atomic-updates': 'error'
        }
    },
    {
        files: ['*.user.js'],
        languageOptions: { sourceType: 'script', globals: globals.browser },
        rules: { 'no-eval': 'error', 'no-implied-eval': 'error', 'no-new-func': 'error' }
    },
    {
        files: ['tests/**/*.cjs', 'eslint.config.cjs'],
        languageOptions: { sourceType: 'commonjs', globals: globals.node }
    }
];
