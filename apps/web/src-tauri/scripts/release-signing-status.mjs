#!/usr/bin/env node
// Detects which release-signing secret groups are configured and renders SIGNING-STATUS.txt.
//
// The release workflow runs this once in `prepare`, before any build: a tagged release is strict
// (macOS, Windows and Android must be signed), while a `workflow_dispatch` run may opt into an
// unsigned internal preview with `--allow-unsigned`. The rendered status file is uploaded as a
// workflow artifact so the `publish` job never needs the signing secrets again.
//
// Never logs secret values: only the names of the variables that are missing.
//
// Usage:
//   node release-signing-status.mjs detect [--allow-unsigned] --github-output <file>
//   node release-signing-status.mjs render [--ios-mode <mode>] --out <file>

import fs from 'node:fs'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

export const SECRET_GROUPS = {
    macos: [
        'APPLE_CERTIFICATE',
        'APPLE_CERTIFICATE_PASSWORD',
        'APPLE_SIGNING_IDENTITY',
        'APPLE_ID',
        'APPLE_PASSWORD',
        'APPLE_TEAM_ID',
    ],
    windows: ['WINDOWS_CERTIFICATE', 'WINDOWS_CERTIFICATE_PASSWORD'],
    updater: ['TAURI_SIGNING_PRIVATE_KEY'],
    android: [
        'ANDROID_KEYSTORE_BASE64',
        'ANDROID_KEYSTORE_PASSWORD',
        'ANDROID_KEY_ALIAS',
        'ANDROID_KEY_PASSWORD',
    ],
    ios: ['IOS_CERTIFICATE', 'IOS_CERTIFICATE_PASSWORD', 'IOS_MOBILE_PROVISION'],
    testflight: ['APPLE_API_KEY_ID', 'APPLE_API_ISSUER_ID', 'APPLE_API_PRIVATE_KEY'],
}

export const REQUIRED_ON_TAG = ['macos', 'windows', 'android']

/** The names in `group` whose value is absent or whitespace-only. */
export function missingSecrets(env, group) {
    const names = SECRET_GROUPS[group]
    if (!names) throw new Error(`unknown secret group "${group}"`)
    return names.filter((name) => !String(env[name] ?? '').trim())
}

/**
 * Detects the state of each signing group.
 *
 * `ios` is one of three mutually exclusive modes:
 *   - `unavailable` when any iOS signing secret is missing (nothing is built or attached);
 *   - `testflight` when the iOS signing group and the App Store Connect group are both complete;
 *   - `adhoc` when the iOS signing group is complete but the App Store Connect trio is not.
 */
export function detectSigningState(env = process.env) {
    const macosMissing = missingSecrets(env, 'macos')
    const windowsMissing = missingSecrets(env, 'windows')
    const updaterMissing = missingSecrets(env, 'updater')
    const androidMissing = missingSecrets(env, 'android')
    const iosMissing = missingSecrets(env, 'ios')
    const testflightMissing = missingSecrets(env, 'testflight')

    let mode
    if (iosMissing.length > 0) mode = 'unavailable'
    else if (testflightMissing.length === 0) mode = 'testflight'
    else mode = 'adhoc'

    return {
        macos: { ok: macosMissing.length === 0, missing: macosMissing },
        windows: { ok: windowsMissing.length === 0, missing: windowsMissing },
        updater: { ok: updaterMissing.length === 0, missing: updaterMissing },
        android: { ok: androidMissing.length === 0, missing: androidMissing },
        ios: { mode, missing: iosMissing, testflightMissing },
    }
}

/** The concatenated missing names for every group a tagged release requires, in order. */
export function collectStrictBlockers(state) {
    return REQUIRED_ON_TAG.flatMap((group) => state[group].missing)
}

const describeMissing = (names) => {
    if (names.length === 0) return 'the required secrets'
    if (names.length === 1) return `${names[0]} is not configured`
    return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} are not configured`
}

/** Exactly five newline-terminated component lines; every unavailable/unsigned state carries a reason. */
export function renderSigningStatus(state) {
    const lines = [
        state.macos.ok
            ? 'macos=signed'
            : `macos=unsigned reason=${describeMissing(state.macos.missing)}`,
        state.windows.ok
            ? 'windows=signed'
            : `windows=unsigned reason=${describeMissing(state.windows.missing)}`,
        state.updater.ok
            ? 'updater=signed'
            : 'updater=unsigned reason=TAURI_SIGNING_PRIVATE_KEY is not configured; updater artifacts and latest.json are disabled',
        state.android.ok
            ? 'android=signed'
            : `android=unsigned reason=${describeMissing(state.android.missing)}`,
        state.ios.mode === 'unavailable'
            ? `ios=unavailable reason=${describeMissing(state.ios.missing)}`
            : `ios=${state.ios.mode}`,
    ]
    return `${lines.join('\n')}\n`
}

const argValue = (argv, flag) => {
    const index = argv.indexOf(flag)
    return index === -1 ? null : argv[index + 1] ?? null
}

export function main(argv = process.argv.slice(2), env = process.env) {
    const [command, ...rest] = argv

    if (command === 'detect') {
        const allowUnsigned = rest.includes('--allow-unsigned')
        const githubOutput = argValue(rest, '--github-output')
        const state = detectSigningState(env)
        const blockers = collectStrictBlockers(state)
        if (!allowUnsigned && blockers.length > 0) {
            console.error(
                `::error::tagged release requires signed macOS, Windows and Android artifacts; missing: ${blockers.join(', ')}`
            )
            return 1
        }
        const strict = !allowUnsigned
        if (githubOutput) {
            fs.appendFileSync(
                githubOutput,
                [
                    `macos_signed=${state.macos.ok}`,
                    `windows_signed=${state.windows.ok}`,
                    `updater_signed=${state.updater.ok}`,
                    `android_signed=${state.android.ok}`,
                    `ios_mode=${state.ios.mode}`,
                    `strict=${strict}`,
                ].join('\n') + '\n'
            )
        }
        return 0
    }

    if (command === 'render') {
        const out = argValue(rest, '--out')
        const iosMode = argValue(rest, '--ios-mode')
        if (!out) {
            console.error('release-signing-status.mjs: render requires --out <file>')
            return 2
        }
        const state = detectSigningState(env)
        if (iosMode) state.ios.mode = iosMode
        fs.writeFileSync(out, renderSigningStatus(state))
        return 0
    }

    console.error('usage: release-signing-status.mjs <detect|render> [options]')
    return 2
}

const invokedDirectly =
    process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url

if (invokedDirectly) {
    process.exit(main(process.argv.slice(2), process.env))
}
