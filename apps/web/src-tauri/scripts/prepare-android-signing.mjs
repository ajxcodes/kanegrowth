#!/usr/bin/env node
// Provisions the Android upload keystore and the Gradle signing config from CI secrets.
//
// The keystore never enters the repository: it is decoded into the runner's temp directory, and
// `gen/android/keystore.properties` (which the committed Gradle file loads) is git-ignored. When
// `ANDROID_KEYSTORE_BASE64` is absent (fork PRs, local builds) this is a no-op so an unsigned
// debug/release build still works.
//
// Usage: node prepare-android-signing.mjs [--github-output <file>] [--require-signing]
//
// `--require-signing` makes a tagged release fail closed: without a keystore the build stops and
// names every missing secret instead of silently producing an uninstallable unsigned APK.
//
// Secrets:
//   ANDROID_KEYSTORE_BASE64     base64 of the .jks upload keystore (required to sign)
//   ANDROID_KEYSTORE_PASSWORD   store password (required to sign)
//   ANDROID_KEY_ALIAS           key alias (required to sign)
//   ANDROID_KEY_PASSWORD        key password (optional; defaults to the store password)

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const REQUIRED_WHEN_SIGNING = ['ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS']

const KEYSTORE_FILENAME = 'kanegrowth-upload.jks'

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

export function prepareAndroidSigning({ env, genDir, tempDir, required = false }) {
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
        return { signed: false, storeFile: null, keystorePath: null, propertiesPath: null }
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

    return { signed: true, storeFile, keystorePath: storeFile, propertiesPath }
}

const argValue = (argv, flag) => {
    const index = argv.indexOf(flag)
    return index === -1 ? null : argv[index + 1] ?? null
}

export function main(argv, env) {
    const githubOutput = argValue(argv, '--github-output')
    const required = argv.includes('--require-signing')
    try {
        const { signed, storeFile } = prepareAndroidSigning({
            env,
            genDir: env.ANDROID_SIGNING_GEN_DIR || path.resolve('src-tauri/gen/android'),
            tempDir: resolveSigningTempDir(env),
            required,
        })
        if (signed) {
            console.log(`android-signing=configured store=${storeFile}`)
        } else {
            console.log('android-signing=unconfigured')
        }
        if (githubOutput) {
            fs.appendFileSync(githubOutput, `signed=${signed}\n`)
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
