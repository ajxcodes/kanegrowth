#!/usr/bin/env node
// Detects which release-signing secret groups are configured and renders SIGNING-STATUS.txt.
//
// The release workflow runs this once in `prepare`, before any build. Android signing is required
// for a publishable (strict) release; macOS and Windows signing are optional signed components
// whose absence is recorded honestly as `macos=unsigned` / `windows=unsigned` with reasons. The
// signing policy is three-way:
//   - Android signing is complete (and no required group is partially configured) -> a strict,
//     signed release, even when macOS/Windows signing are missing;
//   - no required group is configured -> an automatic preview (unsigned desktop artifacts and an
//     Android APK signed with an ephemeral preview key); it is never published;
//   - anything in between -> blocked, unless `--allow-unsigned` explicitly asks for a preview.
//     A partially configured macOS, Windows or Android group is always blocked.
// `--require-signed` always requires the full macOS + Windows + Android set, even when no secret
// exists.
//
// Windows has two providers: SignPath Foundation (four secrets) wins over the legacy `.pfx`
// pair when both are configured. Linux GPG signing and the updater are optional and never strict
// blockers.
//
// The rendered status file is uploaded as a workflow artifact so the `publish` job never needs
// the signing secrets again. Never logs secret values: only the names of the missing variables.
//
// Usage:
//   node release-signing-status.mjs detect [--allow-unsigned] [--require-signed] --github-output <file>
//   node release-signing-status.mjs render [--allow-unsigned] [--require-signed] [--ios-mode <mode>] --out <file>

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
    signpath: [
        'SIGNPATH_API_TOKEN',
        'SIGNPATH_ORGANIZATION_ID',
        'SIGNPATH_PROJECT_SLUG',
        'SIGNPATH_SIGNING_POLICY_SLUG',
    ],
    linux: ['LINUX_GPG_PRIVATE_KEY'],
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
 * Detects the state of each signing group as `{ ok, missing, partial }`.
 *
 * Windows is special: it is `ok` through either the SignPath Foundation group or the legacy
 * `.pfx` pair (SignPath wins when both are complete), and it is `partial` only when no provider
 * is complete while one of them is half configured.
 *
 * `ios` is one of three mutually exclusive modes:
 *   - `unavailable` when any iOS signing secret is missing (nothing is built or attached);
 *   - `testflight` when the iOS signing group and the App Store Connect group are both complete;
 *   - `adhoc` when the iOS signing group is complete but the App Store Connect trio is not.
 */
export function detectSigningState(env = process.env) {
    const groupState = (group) => {
        const missing = missingSecrets(env, group)
        return {
            ok: missing.length === 0,
            missing,
            partial: missing.length > 0 && missing.length < SECRET_GROUPS[group].length,
        }
    }

    const macos = groupState('macos')
    const linux = groupState('linux')
    const updater = groupState('updater')
    const android = groupState('android')
    const iosMissing = missingSecrets(env, 'ios')
    const testflightMissing = missingSecrets(env, 'testflight')

    const pfxMissing = missingSecrets(env, 'windows')
    const signpathMissing = missingSecrets(env, 'signpath')
    let provider = null
    if (signpathMissing.length === 0) provider = 'signpath'
    else if (pfxMissing.length === 0) provider = 'pfx'
    const windows = {
        ok: provider !== null,
        provider,
        partial:
            provider === null &&
            ((pfxMissing.length > 0 && pfxMissing.length < SECRET_GROUPS.windows.length) ||
                (signpathMissing.length > 0 &&
                    signpathMissing.length < SECRET_GROUPS.signpath.length)),
        missing: provider === null ? pfxMissing : [],
        signpathMissing,
    }

    let mode
    if (iosMissing.length > 0) mode = 'unavailable'
    else if (testflightMissing.length === 0) mode = 'testflight'
    else mode = 'adhoc'

    return {
        macos,
        windows,
        linux,
        updater,
        android,
        ios: { mode, missing: iosMissing, testflightMissing },
    }
}

/** The concatenated missing names for every group a tagged release requires, in order. */
export function collectStrictBlockers(state) {
    return REQUIRED_ON_TAG.flatMap((group) => state[group].missing)
}

/**
 * The release signing policy for one detected state.
 *
 * - `blocked` (strict) whenever any required group (macOS, Windows or Android) is partially
 *   configured - a half-written secret set is a misconfiguration, never a policy choice, so
 *   neither `allowUnsigned` nor `requireSigned` can override it;
 * - `blocked` (strict) for `requireSigned` unless the full macOS + Windows + Android set is
 *   complete;
 * - `signed` (strict) when Android signing is complete - flags are ignored and missing
 *   macOS/Windows signing does not block publishing. `blockers` is empty because only publish
 *   blockers belong there; macOS/Windows absence is recorded honestly in `SIGNING-STATUS.txt`;
 * - `preview` (not strict) when no required group is configured, or when `allowUnsigned`
 *   overrides a mixed state where some groups are complete but Android is not.
 */
export function classifySigningPolicy(
    state,
    { allowUnsigned = false, requireSigned = false } = {}
) {
    const blockers = collectStrictBlockers(state)
    const partial = REQUIRED_ON_TAG.filter((group) => state[group].partial)
    if (partial.length > 0) {
        return {
            mode: 'blocked',
            strict: true,
            blockers,
            reason: `partially configured signing group(s): ${partial.join(', ')}; complete them or remove the stray secrets`,
        }
    }
    if (requireSigned && blockers.length > 0) {
        return {
            mode: 'blocked',
            strict: true,
            blockers,
            reason: 'tagged release requires signed macOS, Windows and Android artifacts',
        }
    }
    if (state.android.missing.length === 0) {
        return { mode: 'signed', strict: true, blockers: [] }
    }
    const configured = REQUIRED_ON_TAG.filter(
        (group) => state[group].missing.length < SECRET_GROUPS[group].length
    )
    if (configured.length === 0) {
        return { mode: 'preview', strict: false, blockers }
    }
    if (!allowUnsigned) {
        return {
            mode: 'blocked',
            strict: true,
            blockers,
            reason: `some signing groups are configured (${configured.join(', ')}); dispatch with allow_unsigned: true for an explicit preview`,
        }
    }
    return { mode: 'preview', strict: false, blockers }
}

const describeMissing = (names) => {
    if (names.length === 0) return 'the required secrets'
    if (names.length === 1) return `${names[0]} is not configured`
    return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} are not configured`
}

/**
 * Exactly six newline-terminated component lines in the order `macos`, `windows`, `linux`,
 * `updater`, `android`, `ios`; every unavailable/unsigned state carries a reason.
 */
export function renderSigningStatus(state, { preview = false } = {}) {
    const lines = [
        state.macos.ok
            ? 'macos=signed'
            : `macos=unsigned reason=${describeMissing(state.macos.missing)}`,
        state.windows.ok
            ? `windows=signed provider=${state.windows.provider}`
            : `windows=unsigned reason=${describeMissing(state.windows.missing)}; SignPath is not configured either`,
        state.linux.ok
            ? 'linux=signed'
            : 'linux=unsigned reason=LINUX_GPG_PRIVATE_KEY is not configured; Linux packages are unsigned',
        state.updater.ok
            ? 'updater=signed'
            : 'updater=unsigned reason=TAURI_SIGNING_PRIVATE_KEY is not configured; updater artifacts and latest.json are disabled',
        state.android.ok
            ? 'android=signed'
            : preview
              ? `android=preview-signed reason=${describeMissing(state.android.missing)}; signed with an ephemeral preview key, not for production`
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
    const policyOptions = {
        allowUnsigned: rest.includes('--allow-unsigned'),
        requireSigned: rest.includes('--require-signed'),
    }

    if (command === 'detect') {
        const githubOutput = argValue(rest, '--github-output')
        const state = detectSigningState(env)
        const policy = classifySigningPolicy(state, policyOptions)
        if (policy.mode === 'blocked') {
            console.error(`::error::${policy.reason}; missing: ${policy.blockers.join(', ')}`)
            return 1
        }
        if (githubOutput) {
            fs.appendFileSync(
                githubOutput,
                [
                    `macos_signed=${state.macos.ok}`,
                    `windows_signed=${state.windows.ok}`,
                    `windows_provider=${state.windows.provider ?? 'none'}`,
                    `linux_signed=${state.linux.ok}`,
                    `updater_signed=${state.updater.ok}`,
                    `android_signed=${state.android.ok}`,
                    `ios_mode=${state.ios.mode}`,
                    `signing_mode=${policy.mode}`,
                    `strict=${policy.strict}`,
                ].join('\n') + '\n'
            )
        }
        console.log(`signing-mode=${policy.mode}`)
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
        const policy = classifySigningPolicy(state, policyOptions)
        if (iosMode) state.ios.mode = iosMode
        fs.writeFileSync(out, renderSigningStatus(state, { preview: policy.mode === 'preview' }))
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
