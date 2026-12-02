/** Vite `--mode` values that build a Tauri native shell rather than a browser bundle. */
export type NativeShellMode = 'desktop' | 'mobile' | 'mobile-demo'

export const isNativeShellMode = (mode: string): boolean =>
    mode === 'desktop' || mode === 'mobile' || mode === 'mobile-demo'

/** Modes that must also run the standalone-demo CSP widening. */
export const isStandaloneMode = (mode: string): boolean =>
    mode === 'standalone' || mode === 'mobile-demo'
