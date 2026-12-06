import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import importX from 'eslint-plugin-import-x'
import { createTypeScriptImportResolver } from 'eslint-import-resolver-typescript'

/**
 * Hexagonal boundary zones (#64). Fast-feedback subset of the full matrix documented in
 * docs/architecture/boundaries.md. The Vitest architecture test is the authoritative
 * matrix/allowlist enforcer (ESLint zones cannot express per-import allowlists).
 *
 * Intentionally not hard-failed here: pre-existing `features/** -> platform/**` edges
 * (allowlisted in docs/architecture/boundary-allowlist.json). The TS arch test enforces them.
 */
const BOUNDARY_ZONES = [
  {
    target: './src/ui/**',
    from: ['./src/features/**', './src/app/**', './src/platform/**', './src/domain/**', './src/adapters/**', './src/ports/**'],
    message: 'ui/ is the design system — it may import lib/ only, never features/, app/, platform/, domain/, adapters/ or ports/.',
  },
  {
    target: './src/lib/**',
    from: ['./src/features/**', './src/app/**', './src/ui/**', './src/platform/**', './src/domain/**', './src/adapters/**'],
    message: 'lib/ holds leaf utilities — it must not import app-layer code. (Pre-existing lib->ports edge allowlisted in docs/architecture/boundary-allowlist.json.)',
  },
  {
    target: './src/domain/**',
    from: ['./src/features/**', './src/app/**', './src/ui/**', './src/adapters/**', './src/ports/**'],
    message: 'domain/ is the pure local-first engine — no features/, app/, ui/, adapters/ or ports/ imports. (Pre-existing domain->platform/lib edges are allowlisted in docs/architecture/boundary-allowlist.json; Vitest arch test enforces.)',
  },
  {
    target: './src/domain/analytics/**',
    from: ['./src/platform/**', './src/adapters/**', './src/ports/**', './src/features/**', './src/app/**', './src/ui/**', './src/lib/**'],
    message: 'domain/analytics/ is a pure Hexagonal domain core — zero platform/DB/adapters/UI/lib imports.',
  },
  {
    target: './src/ports/**',
    from: ['./src/adapters/**', './src/platform/**', './src/features/**', './src/app/**', './src/ui/**', './src/lib/**'],
    message: 'ports/ defines Hexagonal interfaces — it may import domain/ only (no lib/adapters/platform/features/app/ui).',
  },
  {
    target: './src/adapters/**',
    from: ['./src/features/**', './src/app/**', './src/ui/**'],
    message: 'adapters/ implement ports — no features/, app/ or ui/ imports.',
  },
  {
    target: './src/platform/**',
    from: ['./src/features/**', './src/app/**'],
    message: 'platform/ is the local-first runtime — features/app consume it, not the reverse.',
  },
  {
    target: './src/features/**',
    from: ['./src/adapters/**'],
    message: 'features/ must not import adapters/ directly; consume ports/context. (Pre-existing features->platform edges are tracked in docs/architecture/boundary-allowlist.json.)',
  },
]

export default tseslint.config(
  { ignores: ['dist', 'src-tauri/target'] },
  {
    files: ['**/*.{js,jsx,ts,tsx}'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
      parserOptions: {
        ecmaVersion: 'latest',
        ecmaFeatures: { jsx: true },
        sourceType: 'module',
      },
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
      'import-x': importX,
    },
    settings: {
      'import-x/resolver-next': [createTypeScriptImportResolver({ project: './tsconfig.json' })],
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { varsIgnorePattern: '^[A-Z_]', argsIgnorePattern: '^_' }],
      // Sprint 13.9 introduced `@shared/*`-imported pure functions and index-signature-backed
      // local record types (SyncableRecord) throughout the sync/domain layer; `no-explicit-any`
      // and `no-empty-object-type` fire on legitimate patterns there. Everything else in the
      // recommended set stays on.
      '@typescript-eslint/no-explicit-any': 'off',
      'react-refresh/only-export-components': [
        'warn',
        { allowConstantExport: true },
      ],
      'import-x/no-restricted-paths': ['error', { zones: BOUNDARY_ZONES }],
    },
  },
  {
    // Boundary zones guard production layering; test modules legitimately import across layers
    // (a feature test renders providers, a platform test imports a page). See the note above.
    files: ['**/__tests__/**', '**/*.test.{ts,tsx}'],
    rules: {
      'import-x/no-restricted-paths': 'off',
    },
  }
)
