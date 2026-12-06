import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
    gpgSignArgs,
    rpmAddSignArgs,
    selectLinuxArtifacts,
    signLinuxArtifacts,
} from '../../../../src-tauri/scripts/sign-linux-artifacts.mjs'

/**
 * TR-9..TR-12 - the Linux GPG signing script. A real key is exercised by the manual smoke
 * protocol; these unit tests pin selection, the no-key fallback, the rpm embedded signature and
 * the throwaway-keyring hygiene with an injected command runner.
 */

const FINGERPRINT = '0123456789ABCDEF0123456789ABCDEF01234567'

const tempDirs: string[] = []

const makeTemp = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'kanegrowth-linux-signing-'))
    tempDirs.push(dir)
    return dir
}

const makeAssets = (names: string[]): string => {
    const dir = makeTemp()
    for (const name of names) writeFileSync(join(dir, name), `payload:${name}`)
    return dir
}

interface RecordedCommand {
    command: string
    args: string[]
}

/**
 * A fake command runner. `failOn` matches a command by one of its arguments; the matching call
 * fails instead of succeeding, so a test can drive the error path deterministically.
 */
const fakeRun = (options: { failOn?: string; stdout?: (args: string[]) => string } = {}) => {
    const commands: RecordedCommand[] = []
    const run = (command: string, args: string[]) => {
        commands.push({ command, args })
        if (options.failOn && args.includes(options.failOn)) {
            return { status: 1, stdout: '', stderr: 'injected failure' }
        }
        return { status: 0, stdout: options.stdout?.(args) ?? '', stderr: '' }
    }
    return { commands, run }
}

const gpgStdout = (args: string[]): string => {
    if (args.includes('--list-secret-keys')) return `sec:-:2048:1:KEY:\nfpr:::::::::${FINGERPRINT}:\n`
    if (args.includes('--export')) return '-----BEGIN PGP PUBLIC KEY BLOCK-----'
    if (args.includes('--checksig')) return 'package.rpm: digests signatures OK'
    return ''
}

afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true })
    }
})

describe('Linux GPG signing', () => {
    it('selects deb, rpm and AppImage artifacts and ignores everything else', () => {
        const selected = selectLinuxArtifacts([
            'KaneGrowth_1.0.0_amd64.AppImage',
            'KaneGrowth_1.0.0_amd64.deb.sig',
            'KaneGrowth_1.0.0_amd64.deb',
            'KaneGrowth_1.0.0_aarch64.dmg',
            'KaneGrowth-1.0.0-1.x86_64.rpm',
            'SHA256SUMS.txt',
            'latest.json',
        ])

        expect(selected).toEqual([
            'KaneGrowth_1.0.0_amd64.deb',
            'KaneGrowth-1.0.0-1.x86_64.rpm',
            'KaneGrowth_1.0.0_amd64.AppImage',
        ])
    })

    it('without a key it reports Linux unsigned and runs no signing command', () => {
        const assetsDir = makeAssets(['KaneGrowth_1.0.0_amd64.deb'])
        const { commands, run } = fakeRun()
        const logged: string[] = []

        const result = signLinuxArtifacts({
            assetsDir,
            env: {},
            run,
            log: (line: string) => logged.push(line),
        })

        expect(result.signed).toBe(false)
        expect(commands).toEqual([])
        expect(logged.join('\n')).toContain('LINUX_GPG_PRIVATE_KEY is not configured')
    })

    it('signs rpm both detached and embedded while deb and AppImage get detached signatures', () => {
        const assetsDir = makeAssets([
            'KaneGrowth_1.0.0_amd64.deb',
            'KaneGrowth-1.0.0-1.x86_64.rpm',
            'KaneGrowth_1.0.0_amd64.AppImage',
        ])
        const { commands, run } = fakeRun({ stdout: gpgStdout })

        const result = signLinuxArtifacts({
            assetsDir,
            env: { LINUX_GPG_PRIVATE_KEY: 'key-material' },
            run,
            log: () => {},
        })

        expect(result.signed).toBe(true)

        const detached = commands.filter(({ args }) => args.includes('--detach-sign'))
        expect(detached.map(({ args }) => args[args.length - 1])).toEqual([
            join(assetsDir, 'KaneGrowth_1.0.0_amd64.deb'),
            join(assetsDir, 'KaneGrowth-1.0.0-1.x86_64.rpm'),
            join(assetsDir, 'KaneGrowth_1.0.0_amd64.AppImage'),
        ])

        const addSign = commands.filter(({ args }) => args.includes('--addsign'))
        expect(addSign).toHaveLength(1)
        expect(addSign[0].args[addSign[0].args.length - 1]).toBe(
            join(assetsDir, 'KaneGrowth-1.0.0-1.x86_64.rpm')
        )
        const rpmCommand = [addSign[0].command, ...addSign[0].args].join(' ')
        for (const needle of ['--define', '__gpg', '_gpg_name', '_gpg_path']) {
            expect(rpmCommand).toContain(needle)
        }

        // The rpm gets its embedded signature before the detached signature covers its bytes.
        const addSignIndex = commands.findIndex(({ args }) => args.includes('--addsign'))
        const rpmDetachedIndex = commands.findIndex(
            ({ args }) =>
                args.includes('--detach-sign') &&
                args[args.length - 1] === join(assetsDir, 'KaneGrowth-1.0.0-1.x86_64.rpm')
        )
        expect(addSignIndex).toBeLessThan(rpmDetachedIndex)
    })

    it('removes the throwaway GNUPGHOME and never prints the private key', () => {
        const assetsDir = makeAssets(['KaneGrowth_1.0.0_amd64.deb'])
        const tmpRoot = makeTemp()
        const privateKey = '-----BEGIN PGP PRIVATE KEY BLOCK-----\nSUPER-SECRET-KEY-MATERIAL'
        const passphrase = 'super-secret-passphrase'
        const logged: string[] = []
        const { commands, run } = fakeRun({ failOn: '--verify', stdout: gpgStdout })

        expect(() =>
            signLinuxArtifacts({
                assetsDir,
                env: {
                    LINUX_GPG_PRIVATE_KEY: privateKey,
                    LINUX_GPG_PASSPHRASE: passphrase,
                },
                run,
                tmpRoot,
                log: (line: string) => logged.push(line),
            })
        ).toThrow()

        expect(readdirSync(tmpRoot)).toEqual([])
        const recorded = [...commands.flatMap(({ command, args }) => [command, ...args]), ...logged]
        expect(recorded.join('\n')).not.toContain('SUPER-SECRET-KEY-MATERIAL')
        expect(recorded.join('\n')).not.toContain(passphrase)
    })

    it('builds the detached and embedded commands with the fingerprint instead of a key value', () => {
        expect(gpgSignArgs('/tmp/a.deb', FINGERPRINT)).toContain('--detach-sign')
        expect(gpgSignArgs('/tmp/a.deb', FINGERPRINT)).toContain(FINGERPRINT)
        expect(rpmAddSignArgs('/tmp/a.rpm', FINGERPRINT, '/tmp/gnupg', 'gpg')).toContain(
            `_gpg_path /tmp/gnupg`
        )
    })
})
