#!/usr/bin/env node
// Sign the Linux release artifacts with the operator-held GPG release key.
//
// `--mode packages` (the default) gives every `.deb`, `.rpm` and `.AppImage` an armored
// detached signature (`<file>.asc`), embeds a signature in each rpm with `rpm --addsign`, and
// then verifies both. `--mode checksums` signs `SHA256SUMS.txt` and, with `--public-key`,
// verifies every artifact `.asc` plus the checksum signature against the published public key.
//
// Without LINUX_GPG_PRIVATE_KEY nothing is signed: the release still builds and the signing
// status reports Linux unsigned. The key is imported into a throwaway GNUPGHOME (removed in a
// `finally`) and is never echoed, logged or passed on a command line.
//
// Usage:
//   node sign-linux-artifacts.mjs --assets-dir <dir> [--mode packages|checksums]
//        [--public-key <file>] [--gpg <path>] [--rpm <path>]

import { spawnSync } from 'node:child_process'
import {
    accessSync,
    chmodSync,
    constants,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    rmSync,
    writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, extname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const CHECKSUM_FILE_NAME = 'SHA256SUMS.txt'

const EXTENSION_ORDER = new Map([
    ['.deb', 0],
    ['.rpm', 1],
    ['.appimage', 2],
])

/** The Linux package assets among `names`, in the stable deb, rpm, AppImage order. */
export function selectLinuxArtifacts(names) {
    const extension = (name) => extname(name).toLowerCase()
    return names
        .filter((name) => EXTENSION_ORDER.has(extension(name)))
        .sort((a, b) => {
            const byExtension = EXTENSION_ORDER.get(extension(a)) - EXTENSION_ORDER.get(extension(b))
            return byExtension === 0 ? a.localeCompare(b) : byExtension
        })
}

/** The detached armored signature command for one artifact. */
export function gpgSignArgs(file, fingerprint) {
    return [
        '--batch',
        '--yes',
        '--local-user',
        fingerprint,
        '--armor',
        '--detach-sign',
        '--output',
        `${file}.asc`,
        file,
    ]
}

/** The embedded rpm signature command; `__gpg` is overridden because rpm defaults to `gpg2`. */
export function rpmAddSignArgs(file, fingerprint, gpgHome, gpg) {
    return [
        '--define',
        `__gpg ${gpg}`,
        '--define',
        `_gpg_name ${fingerprint}`,
        '--define',
        `_gpg_path ${gpgHome}`,
        '--addsign',
        file,
    ]
}

const defaultRun = (command, args, options = {}) =>
    spawnSync(command, args, { encoding: 'utf8', ...options })

/**
 * rpm execs `__gpg` directly (no PATH search), so a bare `gpg` fails with
 * `Could not exec gpg: No such file or directory`. Resolve a bare name against PATH.
 */
const resolveExecutable = (name) => {
    if (name.includes('/')) return name
    for (const dir of String(process.env.PATH ?? '').split(':')) {
        if (!dir) continue
        const candidate = join(dir, name)
        try {
            accessSync(candidate, constants.X_OK)
            return candidate
        } catch {
            // keep looking
        }
    }
    return name
}

const assertOk = (result, description) => {
    if (result.status !== 0) {
        const detail = String(result.stderr ?? '').trim()
        throw new Error(`${description} failed${detail ? `: ${detail}` : ''}`)
    }
}

const readFingerprint = (result) => {
    assertOk(result, 'gpg --list-secret-keys')
    const fingerprint = String(result.stdout ?? '')
        .split('\n')
        .filter((line) => line.startsWith('fpr:'))
        .map((line) => line.split(':')[9])
        .find(Boolean)
    if (!fingerprint) {
        throw new Error('no secret key fingerprint found after importing LINUX_GPG_PRIVATE_KEY')
    }
    return fingerprint
}

/**
 * Signs the Linux release artifacts.
 *
 * `run` is injectable (`(command, args, options) => { status, stdout, stderr }`) and `tmpRoot`
 * is where the throwaway GNUPGHOME is created, so the unit tests can record commands and prove
 * the keyring is removed without a real GPG key.
 */
export function signLinuxArtifacts(options = {}) {
    const {
        assetsDir,
        env = process.env,
        mode = 'packages',
        publicKey = null,
        gpg = 'gpg',
        rpm = 'rpm',
        run = defaultRun,
        tmpRoot = tmpdir(),
        log = console.log,
    } = options

    const privateKey = String(env.LINUX_GPG_PRIVATE_KEY ?? '')
    if (!privateKey.trim()) {
        log('linux signing skipped: LINUX_GPG_PRIVATE_KEY is not configured; Linux packages stay unsigned')
        return { signed: false }
    }
    if (!assetsDir) throw new Error('--assets-dir is required')
    const passphrase = String(env.LINUX_GPG_PASSPHRASE ?? '')
    // rpm execs `__gpg` without a PATH search, so hand it (and gpg itself) a real path.
    const gpgExecutable = resolveExecutable(gpg)

    const gpgHome = mkdtempSync(join(tmpRoot, 'kanegrowth-gnupg-'))
    chmodSync(gpgHome, 0o700)
    try {
        const childEnv = { ...process.env, GNUPGHOME: gpgHome }
        // The key never reaches a child process, not even through its environment.
        delete childEnv.LINUX_GPG_PRIVATE_KEY
        delete childEnv.LINUX_GPG_PASSPHRASE
        const keyFile = join(gpgHome, 'release-private-key.asc')
        writeFileSync(keyFile, privateKey, { mode: 0o600 })

        assertOk(
            run(gpgExecutable, ['--batch', '--import', keyFile], { env: childEnv }),
            'gpg --import'
        )
        const fingerprint = readFingerprint(
            run(gpgExecutable, ['--batch', '--with-colons', '--list-secret-keys'], {
                env: childEnv,
            })
        )

        const sign = (file) => {
            const args = gpgSignArgs(file, fingerprint)
            const runOptions = { env: childEnv }
            if (passphrase) {
                args.splice(1, 0, '--pinentry-mode', 'loopback', '--passphrase-fd', '0')
                runOptions.input = `${passphrase}\n`
            }
            assertOk(run(gpgExecutable, args, runOptions), `gpg signing ${basename(file)}`)
        }

        const verifyDetached = (file, verifyEnv = childEnv) => {
            assertOk(
                run(gpgExecutable, ['--batch', '--verify', `${file}.asc`, file], {
                    env: verifyEnv,
                }),
                `gpg verification of ${basename(file)}`
            )
        }

        if (mode === 'packages') {
            const names = selectLinuxArtifacts(readdirSync(assetsDir))
            if (names.length === 0) {
                throw new Error(`no Linux release artifacts found in ${assetsDir}`)
            }

            for (const name of names) {
                const file = join(assetsDir, name)
                if (extname(name).toLowerCase() === '.rpm') {
                    // Embed the signature first: `rpm --addsign` rewrites the rpm, so the
                    // detached `.asc` must cover the final bytes.
                    assertOk(
                        run(rpm, rpmAddSignArgs(file, fingerprint, gpgHome, gpgExecutable), {
                            env: childEnv,
                        }),
                        `rpm --addsign ${name}`
                    )
                }
                sign(file)
            }

            for (const name of names) verifyDetached(join(assetsDir, name))

            const rpmNames = names.filter((name) => extname(name).toLowerCase() === '.rpm')
            if (rpmNames.length > 0) {
                const exported = run(gpgExecutable, ['--batch', '--armor', '--export', fingerprint], {
                    env: childEnv,
                })
                assertOk(exported, 'gpg --export')
                const exportedKey = join(gpgHome, 'public-key.asc')
                writeFileSync(exportedKey, String(exported.stdout ?? ''), { mode: 0o600 })

                const rpmDb = join(gpgHome, 'rpmdb')
                mkdirSync(rpmDb)
                assertOk(
                    run(rpm, ['--dbpath', rpmDb, '--import', exportedKey], { env: childEnv }),
                    'rpm --import'
                )
                for (const name of rpmNames) {
                    const checksig = run(rpm, ['--dbpath', rpmDb, '--checksig', join(assetsDir, name)], {
                        env: childEnv,
                    })
                    assertOk(checksig, `rpm --checksig ${name}`)
                    if (!/signatures OK/.test(String(checksig.stdout ?? ''))) {
                        throw new Error(
                            `rpm --checksig did not verify the embedded signature of ${name}`
                        )
                    }
                }
            }
            return { signed: true }
        }

        if (mode === 'checksums') {
            const checksumFile = join(assetsDir, CHECKSUM_FILE_NAME)
            if (!existsSync(checksumFile)) {
                throw new Error(`checksum file does not exist: ${checksumFile}`)
            }
            sign(checksumFile)

            let verifyEnv = childEnv
            if (publicKey) {
                // Verify against the published key only, in its own keyring: reusing the
                // throwaway home would silently accept the private key's public half.
                const publicHome = join(gpgHome, 'public-gnupg')
                mkdirSync(publicHome, { mode: 0o700 })
                verifyEnv = { ...childEnv, GNUPGHOME: publicHome }
                assertOk(
                    run(gpgExecutable, ['--batch', '--import', publicKey], { env: verifyEnv }),
                    `gpg --import ${publicKey}`
                )
                for (const name of selectLinuxArtifacts(readdirSync(assetsDir))) {
                    const file = join(assetsDir, name)
                    if (!existsSync(`${file}.asc`)) {
                        throw new Error(`missing detached signature: ${basename(file)}.asc`)
                    }
                    verifyDetached(file, verifyEnv)
                }
            }
            verifyDetached(checksumFile, verifyEnv)
            return { signed: true }
        }

        throw new Error(`unknown mode: ${mode}`)
    } finally {
        // Removes the imported key, the exported public half and any nested rpmdb/keyring.
        rmSync(gpgHome, { recursive: true, force: true })
    }
}

function parseArgs(argv) {
    const options = {
        assetsDir: null,
        mode: 'packages',
        publicKey: null,
        gpg: 'gpg',
        rpm: 'rpm',
    }
    const flags = {
        '--assets-dir': 'assetsDir',
        '--mode': 'mode',
        '--public-key': 'publicKey',
        '--gpg': 'gpg',
        '--rpm': 'rpm',
    }
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index]
        const key = flags[arg]
        if (!key) return { error: `unknown argument: ${arg}` }
        const value = argv[index + 1]
        if (value === undefined) return { error: `missing value for ${arg}` }
        options[key] = value
        index += 1
    }
    if (!options.assetsDir) return { error: '--assets-dir is required' }
    if (!['packages', 'checksums'].includes(options.mode)) {
        return { error: `unknown mode: ${options.mode}` }
    }
    return options
}

export function main(argv = process.argv.slice(2), env = process.env) {
    const options = parseArgs(argv)
    if (options.error) {
        console.error(`sign-linux-artifacts.mjs: ${options.error}`)
        return 2
    }
    try {
        signLinuxArtifacts({ ...options, env })
        return 0
    } catch (error) {
        console.error(`sign-linux-artifacts.mjs: ${error.message}`)
        return 1
    }
}

const isDirectRun = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url
if (isDirectRun) {
    process.exitCode = main(process.argv.slice(2), process.env)
}
