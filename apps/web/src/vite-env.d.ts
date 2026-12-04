/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/react" />

interface ImportMetaEnv {
    readonly VITE_API_URL?: string
    readonly VITE_API_ORIGIN?: string
    readonly VITE_LOCAL_FIRST?: string
    readonly VITE_LOCAL_PIN?: string
    readonly VITE_APP_LOCK?: string
    readonly VITE_DOCS_URL?: string
    readonly VITE_OFFLINE_GRANT_PUBLIC_KEY?: string
    /** Issue #60: optional HTTPS overrides for the public FX provider chain. */
    readonly VITE_FX_RATES_API_URL?: string
    readonly VITE_FX_OPEN_ER_API_URL?: string
    readonly VITE_FX_FALLBACK_API_URL?: string
}

interface ImportMeta {
    readonly env: ImportMetaEnv
}

// Issue #50: the immutable build snapshot Vite injects via `define` (vite.config.ts). Consumed
// only through `src/lib/buildMetadata.ts` so no module reads scattered `import.meta.env` values.
declare const __KG_BUILD_METADATA__: import('./lib/buildMetadata').ClientBuildMetadata
