export const REQUIRED_WHEN_SIGNING: readonly string[]

export const PREVIEW_KEY_ALIAS: string
export const PREVIEW_STORE_PASSWORD: string
export const PREVIEW_KEY_PASSWORD: string
export const PREVIEW_KEYSTORE_FILENAME: string

export interface KeytoolResult {
    status?: number | null
    error?: Error
    stderr?: string | Buffer | null
}

export type KeytoolRunner = (
    command: string,
    args: string[],
    options: { encoding: 'utf8' }
) => KeytoolResult

export function resolveSigningTempDir(env: Record<string, string | undefined>): string

export function decodeKeystore(base64: string): Buffer

export function renderKeystoreProperties(input: {
    storeFile: string
    keyAlias: string
    storePassword: string
    keyPassword: string
}): string

export function previewKeystoreArgs(input: { storeFile: string }): string[]

export function createPreviewKeystore(input: {
    storeFile: string
    run?: KeytoolRunner
}): string

export function prepareAndroidSigning(input: {
    env: Record<string, string | undefined>
    genDir: string
    tempDir: string
    required?: boolean
    preview?: boolean
    runKeytool?: KeytoolRunner
}): {
    signed: boolean
    preview: boolean
    storeFile: string | null
    keystorePath: string | null
    propertiesPath: string | null
}

export function main(
    argv: string[],
    env: Record<string, string | undefined>,
    options?: { runKeytool?: KeytoolRunner }
): number
