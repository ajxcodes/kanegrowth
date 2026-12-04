export const REQUIRED_WHEN_SIGNING: readonly string[]

export function resolveSigningTempDir(env: Record<string, string | undefined>): string

export function decodeKeystore(base64: string): Buffer

export function renderKeystoreProperties(input: {
    storeFile: string
    keyAlias: string
    storePassword: string
    keyPassword: string
}): string

export function prepareAndroidSigning(input: {
    env: Record<string, string | undefined>
    genDir: string
    tempDir: string
    required?: boolean
}): {
    signed: boolean
    storeFile: string | null
    keystorePath: string | null
    propertiesPath: string | null
}

export function main(
    argv: string[],
    env: Record<string, string | undefined>
): number
