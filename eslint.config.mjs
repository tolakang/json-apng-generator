// Checks for the hand-written web code (there is no build step). Run: npx eslint@10.1.0 web
// Everything a page file may use without importing it, so a forgotten import is caught (no-undef).
const browser = Object.fromEntries([
  'Blob', 'CompressionStream', 'Event', 'File', 'FormData', 'Headers', 'Image', 'ImageBitmap', 'ImageData', 'ImageDecoder', 'MutationObserver', 'OffscreenCanvas', 'Request', 'ResizeObserver', 'Response', 'URL', 'Worker',
  'caches', 'clearTimeout', 'createImageBitmap', 'crypto', 'document', 'fetch', 'getComputedStyle', 'history', 'indexedDB', 'localStorage', 'location', 'matchMedia', 'navigator', 'performance', 'requestAnimationFrame', 'self', 'setInterval', 'setTimeout', 'window',
].map((name) => [name, 'readonly']));

export default [
  { ignores: ['web/vendor/**', 'target/**'] },
  {
    files: ['web/**/*.js'],
    languageOptions: { ecmaVersion: 2024, sourceType: 'module', globals: browser },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      'array-callback-return': 'error',
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-async-promise-executor': 'error',
      'no-dupe-keys': 'error',
      'no-empty': 'error',
      'no-fallthrough': 'error',
      'no-self-assign': 'error',
      'no-shadow': 'error',
      'no-undef': 'error',
      'no-unreachable': 'error',
      'no-unsafe-finally': 'error',
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', ignoreRestSiblings: true }],
      'no-var': 'error',
      'prefer-const': 'error',
    },
  },
];
