const tailwindAtRules = ['apply', 'custom-variant', 'reference', 'source', 'theme']

export default {
  extends: ['stylelint-config-standard'],
  ignoreFiles: [
    'dist/**/*.css',
    '../dist/**/*.css',
    '../dist/.staging/**/*.css',
    'src-tauri/remote-assets/**/*.css',
  ],
  rules: {
    'at-rule-no-unknown': [true, { ignoreAtRules: tailwindAtRules }],
    'at-rule-prelude-no-invalid': [true, { ignoreAtRules: tailwindAtRules }],
    'no-invalid-position-at-import-rule': [true, { ignoreAtRules: ['source'] }],
    'function-no-unknown': [true, { ignoreFunctions: ['--spacing'] }],
    'declaration-property-value-no-unknown': [
      true,
      { ignoreProperties: { 'padding-block-start': [/^--spacing\(\d+(?:\.\d+)?\)$/] } },
    ],
    // Existing breakpoints use both range notations; both are valid CSS.
    // Keep the preset's notation, existing BEM selectors, and Tailwind token suffixes.
    'custom-property-pattern': '^[a-z][a-z0-9]*(?:--?[a-z0-9]+)*$',
    'selector-class-pattern': '^[a-z][a-z0-9]*(?:(?:--?|__)[a-z0-9]+)*$',
    'hue-degree-notation': 'number',
    'lightness-notation': 'number',
    'media-feature-range-notation': null,
    'import-notation': 'string',
    'property-no-vendor-prefix': [
      true,
      { ignoreProperties: ['-webkit-backdrop-filter', '-webkit-user-select'] },
    ],
    'length-zero-no-unit': [true, { ignore: ['custom-properties'], ignoreFunctions: ['var'] }],
    // Prettier owns whitespace. Do not impose a second empty-line policy.
    'at-rule-empty-line-before': null,
    'comment-empty-line-before': null,
    'custom-property-empty-line-before': null,
    'declaration-empty-line-before': null,
    'rule-empty-line-before': null,
  },
}
