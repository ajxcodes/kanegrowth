import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
    decodeKeystore,
    main,
    prepareAndroidSigning,
    renderKeystoreProperties,
    resolveSigningTempDir,
} from '../../../../src-tauri/scripts/prepare-android-signing.mjs'

/**
 * TR-16..TR-18 - the signing provisioner must keep the keystore out of the repository, write
 * owner-only files, and leave fork/local builds unsigned instead of failing.
 */

const tempDirs: string[] = []

const makeTemp = (): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanegrowth-android-signing-'))
    tempDirs.push(dir)
    return dir
}

const keystoreBytes = Buffer.from('not-a-real-keystore-but-stable-bytes')
const base64Keystore = keystoreBytes.toString('base64')

afterEach(() => {
    vi.restoreAllMocks()
    for (const dir of tempDirs.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

describe('Android signing provisioner', () => {
    it('renders keystore properties for the gradle signing config', () => {
        const storeFile = path.join(makeTemp(), 'kanegrowth-upload.jks')
        const rendered = renderKeystoreProperties({
            storeFile,
            keyAlias: 'kanegrowth-upload',
            storePassword: 'store-secret',
            keyPassword: 'key-secret',
        })

        const lines = rendered.split('\n').filter((line) => line.length > 0)
        expect(lines).toEqual([
            `storeFile=${storeFile}`,
            'keyAlias=kanegrowth-upload',
            'keyPassword=key-secret',
            'storePassword=store-secret',
        ])
        for (const line of lines) {
            expect(line).toBe(line.trimEnd())
        }
    })

    it.skipIf(process.platform === 'win32')(
        'writes the keystore and properties owner-only and reports the configured store',
        () => {
            const root = makeTemp()
            const genDir = path.join(root, 'gen/android')
            const tempDir = path.join(root, 'runner-temp')
            const log = vi.spyOn(console, 'log').mockImplementation(() => {})

            const result = prepareAndroidSigning({
                env: {
                    ANDROID_KEYSTORE_BASE64: base64Keystore,
                    ANDROID_KEYSTORE_PASSWORD: 'store-secret',
                    ANDROID_KEY_ALIAS: 'kanegrowth-upload',
                    ANDROID_KEY_PASSWORD: 'key-secret',
                },
                genDir,
                tempDir,
            })

            expect(result.signed).toBe(true)
            expect(fs.readFileSync(result.keystorePath as string)).toEqual(keystoreBytes)
            expect(fs.readFileSync(result.propertiesPath as string, 'utf8')).toContain(
                'keyAlias=kanegrowth-upload'
            )
            expect(fs.statSync(result.keystorePath as string).mode & 0o777).toBe(0o600)
            expect(fs.statSync(result.propertiesPath as string).mode & 0o777).toBe(0o600)

            const exit = main([], {
                ANDROID_KEYSTORE_BASE64: base64Keystore,
                ANDROID_KEYSTORE_PASSWORD: 'store-secret',
                ANDROID_KEY_ALIAS: 'kanegrowth-upload',
                ANDROID_SIGNING_GEN_DIR: genDir,
                RUNNER_TEMP: tempDir,
            })
            expect(exit).toBe(0)
            expect(log).toHaveBeenCalledWith(
                `android-signing=configured store=${path.resolve(tempDir, 'kanegrowth-upload.jks')}`
            )
        }
    )

    it('leaves unsigned builds alone and names a missing signing secret', () => {
        const root = makeTemp()
        const genDir = path.join(root, 'gen/android')
        const log = vi.spyOn(console, 'log').mockImplementation(() => {})

        const exit = main([], { ANDROID_SIGNING_GEN_DIR: genDir })

        expect(exit).toBe(0)
        expect(log).toHaveBeenCalledWith('android-signing=unconfigured')
        expect(fs.existsSync(path.join(genDir, 'keystore.properties'))).toBe(false)

        expect(() =>
            prepareAndroidSigning({
                env: { ANDROID_KEYSTORE_BASE64: base64Keystore },
                genDir,
                tempDir: path.join(root, 'runner-temp'),
            })
        ).toThrow(/ANDROID_KEY_ALIAS/)
    })

    it('decodes the base64 keystore bytes', () => {
        expect(decodeKeystore(base64Keystore)).toEqual(keystoreBytes)
    })

    it('--require-signing fails a tag build that has no keystore and names every secret', () => {
        const root = makeTemp()
        const error = vi.spyOn(console, 'error').mockImplementation(() => {})

        const exit = main(['--require-signing'], {
            ANDROID_SIGNING_GEN_DIR: path.join(root, 'gen/android'),
        })

        expect(exit).toBe(1)
        const message = error.mock.calls.map((call) => call.join(' ')).join('\n')
        expect(message).toContain('ANDROID_KEYSTORE_BASE64')
        expect(message).toContain('tagged release requires a signed Android APK')
        expect(fs.existsSync(path.join(root, 'gen/android/keystore.properties'))).toBe(false)
    })

    it('keeps the decoded keystore outside the android project for both env shapes', () => {
        const androidGenDir = path.resolve(process.cwd(), 'src-tauri/gen/android')
        const runner = resolveSigningTempDir({ RUNNER_TEMP: '/tmp/kanegrowth-runner' })
        const fallback = resolveSigningTempDir({})

        for (const dir of [runner, fallback]) {
            expect(dir.startsWith(androidGenDir + path.sep)).toBe(false)
            expect(dir.includes(`${path.sep}gen${path.sep}android`)).toBe(false)
        }
        expect(runner).toBe(path.resolve('/tmp/kanegrowth-runner'))
        // No RUNNER_TEMP (a local signed build): the OS temp dir, never the tracked tree.
        expect(fallback).toBe(path.resolve(os.tmpdir(), `kanegrowth-signing-${process.pid}`))
    })

    it('provisions an installable preview keystore when production secrets are missing', () => {
        const root = makeTemp()
        const genDir = path.join(root, 'gen/android')
        const tempDir = path.join(root, 'runner-temp')
        const runKeytool = vi.fn().mockReturnValue({ status: 0, stderr: '' })

        const result = prepareAndroidSigning({
            env: {},
            genDir,
            tempDir,
            preview: true,
            runKeytool,
        })

        expect(result.preview).toBe(true)
        expect(result.signed).toBe(false)
        expect(runKeytool).toHaveBeenCalledTimes(1)
        const [command, args] = runKeytool.mock.calls[0]
        expect(command).toBe('keytool')
        expect(args).toContain('-genkeypair')
        expect(args).toContain('PKCS12')

        const propertiesPath = result.propertiesPath as string
        expect(fs.readFileSync(propertiesPath, 'utf8')).toContain('keyAlias=kanegrowth-preview')
        expect(fs.statSync(propertiesPath).mode & 0o777).toBe(0o600)
        expect((result.keystorePath as string).startsWith(genDir + path.sep)).toBe(false)
    })

    it('preview signing is opt-in and require-signing still wins', () => {
        const root = makeTemp()
        const genDir = path.join(root, 'gen/android')
        const tempDir = path.join(root, 'runner-temp')
        const out = path.join(root, 'github-output.txt')
        const runKeytool = vi.fn().mockReturnValue({ status: 0, stderr: '' })
        const log = vi.spyOn(console, 'log').mockImplementation(() => {})
        vi.spyOn(console, 'error').mockImplementation(() => {})

        expect(main([], { ANDROID_SIGNING_GEN_DIR: genDir }, { runKeytool })).toBe(0)
        expect(log).toHaveBeenCalledWith('android-signing=unconfigured')
        expect(runKeytool).not.toHaveBeenCalled()
        expect(fs.existsSync(path.join(genDir, 'keystore.properties'))).toBe(false)

        expect(
            main(
                ['--require-signing', '--preview-signing'],
                { ANDROID_SIGNING_GEN_DIR: genDir },
                { runKeytool }
            )
        ).toBe(1)
        expect(runKeytool).not.toHaveBeenCalled()
        expect(fs.existsSync(path.join(genDir, 'keystore.properties'))).toBe(false)

        expect(
            main(
                ['--preview-signing', '--github-output', out],
                { ANDROID_SIGNING_GEN_DIR: genDir, RUNNER_TEMP: tempDir },
                { runKeytool }
            )
        ).toBe(0)
        expect(fs.readFileSync(out, 'utf8')).toContain('mode=preview')
    })
})
