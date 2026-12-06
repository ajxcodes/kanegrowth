#!/usr/bin/env node
// Provisions the Android upload keystore and the Gradle signing config from CI secrets.
//
// The keystore never enters the repository: it is decoded into the runner's temp directory, and
// `gen/android/keystore.properties` (which the committed Gradle file loads) is git-ignored. When
// `ANDROID_KEYSTORE_BASE64` is absent (fork PRs, local builds) this is a no-op so an unsigned
// debug/release build still works.
//
// Usage: node prepare-android-signing.mjs [--github-output <file>] [--require-signing] [--preview-signing]
//
// `--require-signing` makes a tagged release fail closed: without a keystore the build stops and
// names every missing secret instead of silently producing an uninstallable unsigned APK.
//
// `--preview-signing` is the explicit preview path: without a production keystore it generates an
// ephemeral PKCS12 key in the runner temp dir and points `keystore.properties` at it, so the APK is
// installable but clearly not production-signed. `--require-signing` always wins over it.
//
// Secrets:
//   ANDROID_KEYSTORE_BASE64     base64 of the .jks upload keystore (required to sign)
//   ANDROID_KEYSTORE_PASSWORD   store password (required to sign)
//   ANDROID_KEY_ALIAS           key alias (required to sign)
//   ANDROID_KEY_PASSWORD        key password (optional; defaults to the store password)

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const REQUIRED_WHEN_SIGNING = ['ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS']

const KEYSTORE_FILENAME = 'kanegrowth-upload.jks'

export const PREVIEW_KEY_ALIAS = 'kanegrowth-preview'
export const PREVIEW_STORE_PASSWORD = 'kanegrowth-preview'
export const PREVIEW_KEY_PASSWORD = 'kanegrowth-preview'
export const PREVIEW_KEYSTORE_FILENAME = 'kanegrowth-preview.p12'

/**
 * Where the decoded keystore may live. Never inside the repository: without `RUNNER_TEMP` (a local
 * signed build) fall back to the OS temp dir, so the `.jks` can never be left in the tracked tree.
 */
export function resolveSigningTempDir(env) {
    return path.resolve(
        env.RUNNER_TEMP || path.join(os.tmpdir(), `kanegrowth-signing-${process.pid}`)
    )
}

export function decodeKeystore(base64) {
    const decoded = Buffer.from(String(base64).trim(), 'base64')
    if (decoded.length === 0) {
        throw new Error('ANDROID_KEYSTORE_BASE64 decoded to an empty keystore')
    }
    return decoded
}

/**
 * The exact `keystore.properties` body Gradle loads from the Android project root.
 * Values are written verbatim; the caller has already validated every variable is present.
 */
export function renderKeystoreProperties({ storeFile, keyAlias, storePassword, keyPassword }) {
    const lines = [
        `storeFile=${storeFile}`,
        `keyAlias=${keyAlias}`,
        `keyPassword=${keyPassword}`,
        `storePassword=${storePassword}`,
    ]
    return `${lines.join('\n')}\n`
}

const writeOwnerOnly = (file, contents) => {
    fs.writeFileSync(file, contents, { mode: 0o600 })
    fs.chmodSync(file, 0o600)
}

/** The `keytool` argv for the ephemeral preview key; public constants, never secrets. */
export function previewKeystoreArgs({ storeFile }) {
    return [
        '-genkeypair',
        '-noprompt',
        '-keystore', storeFile,
        '-storetype', 'PKCS12',
        '-storepass', PREVIEW_STORE_PASSWORD,
        '-alias', PREVIEW_KEY_ALIAS,
        '-keypass', PREVIEW_KEY_PASSWORD,
        '-keyalg', 'RSA',
        '-keysize', '2048',
        '-validity', '3650',
        '-dname', 'CN=KaneGrowth Preview, OU=CI, O=KaneGrowth, C=US',
    ]
}

/**
 * Generates the ephemeral preview keystore with the JDK's `keytool`.
 * The runner is injectable so unit tests never need a JDK.
 */
export function createPreviewKeystore({ storeFile, run = spawnSync }) {
    const result = run('keytool', previewKeystoreArgs({ storeFile }), { encoding: 'utf8' })
    if (result?.error) throw new Error(`keytool is required for preview signing: ${result.error.message}`)
    if (result?.status !== 0) {
        throw new Error(`keytool failed to create the preview keystore: ${result?.stderr || `exit ${result?.status}`}`)
    }
    return storeFile
}

export function prepareAndroidSigning({
    env,
    genDir,
    tempDir,
    required = false,
    preview = false,
    runKeytool = spawnSync,
}) {
    const base64 = env.ANDROID_KEYSTORE_BASE64
    if (!base64) {
        if (required) {
            const missing = [
                'ANDROID_KEYSTORE_BASE64',
                'ANDROID_KEYSTORE_PASSWORD',
                'ANDROID_KEY_ALIAS',
                'ANDROID_KEY_PASSWORD',
            ].filter((name) => !String(env[name] ?? '').trim())
            throw new Error(
                `tagged release requires a signed Android APK; missing ${missing.join(', ')}`
            )
        }
        if (!preview) {
            return {
                signed: false,
                preview: false,
                storeFile: null,
                keystorePath: null,
                propertiesPath: null,
            }
        }

        fs.mkdirSync(tempDir, { recursive: true })
        fs.mkdirSync(genDir, { recursive: true })

        const storeFile = path.resolve(tempDir, PREVIEW_KEYSTORE_FILENAME)
        createPreviewKeystore({ storeFile, run: runKeytool })

        const propertiesPath = path.join(genDir, 'keystore.properties')
        writeOwnerOnly(
            propertiesPath,
            renderKeystoreProperties({
                storeFile,
                keyAlias: PREVIEW_KEY_ALIAS,
                storePassword: PREVIEW_STORE_PASSWORD,
                keyPassword: PREVIEW_KEY_PASSWORD,
            })
        )

        return { signed: false, preview: true, storeFile, keystorePath: storeFile, propertiesPath }
    }

    const missing = REQUIRED_WHEN_SIGNING.filter((name) => !env[name])
    if (missing.length > 0) {
        throw new Error(
            `ANDROID_KEYSTORE_BASE64 is set but ${missing.join(', ')} is missing; ` +
                'add the missing repository secret or unset ANDROID_KEYSTORE_BASE64.'
        )
    }

    fs.mkdirSync(tempDir, { recursive: true })
    fs.mkdirSync(genDir, { recursive: true })

    const storeFile = path.resolve(tempDir, KEYSTORE_FILENAME)
    fs.writeFileSync(storeFile, decodeKeystore(base64), { mode: 0o600 })
    fs.chmodSync(storeFile, 0o600)

    const propertiesPath = path.join(genDir, 'keystore.properties')
    const properties = renderKeystoreProperties({
        storeFile,
        keyAlias: env.ANDROID_KEY_ALIAS,
        storePassword: env.ANDROID_KEYSTORE_PASSWORD,
        keyPassword: env.ANDROID_KEY_PASSWORD || env.ANDROID_KEYSTORE_PASSWORD,
    })
    writeOwnerOnly(propertiesPath, properties)

    return { signed: true, preview: false, storeFile, keystorePath: storeFile, propertiesPath }
}

const argValue = (argv, flag) => {
    const index = argv.indexOf(flag)
    return index === -1 ? null : argv[index + 1] ?? null
}

export function main(argv, env, { runKeytool = spawnSync } = {}) {
    const githubOutput = argValue(argv, '--github-output')
    const required = argv.includes('--require-signing')
    const preview = argv.includes('--preview-signing')
    try {
        const result = prepareAndroidSigning({
            env,
            genDir: env.ANDROID_SIGNING_GEN_DIR || path.resolve('src-tauri/gen/android'),
            tempDir: resolveSigningTempDir(env),
            required,
            preview,
            runKeytool,
        })
        const { signed, preview: previewed, storeFile } = result
        if (signed) {
            console.log(`android-signing=configured store=${storeFile}`)
        } else if (previewed) {
            console.log(
                `android-signing=preview store=${storeFile} (ephemeral preview key; not production-signed)`
            )
        } else {
            console.log('android-signing=unconfigured')
        }
        if (githubOutput) {
            const mode = signed ? 'production' : previewed ? 'preview' : 'none'
            fs.appendFileSync(githubOutput, `signed=${signed}\nmode=${mode}\n`)
        }
        return 0
    } catch (error) {
        console.error(`android-signing=failed: ${error.message}`)
        return 1
    }
}

const invokedDirectly =
    process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (invokedDirectly) {
    process.exit(main(process.argv.slice(2), process.env))
}
