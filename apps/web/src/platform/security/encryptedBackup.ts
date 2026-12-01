import {
  parseLocalBackupPayload,
  type KaneGrowthBackupPayload,
} from '@domain/backup'
import { deriveKeyWithIterations } from '@platform/db/encryption/deriveKey'

/**
 * Issue #43: passphrase-encrypted local backup envelope.
 *
 * `exportLocalBackup` already produces the same versioned `KaneGrowthBackupPayload` JSON as the
 * server. This module wraps those bytes with PBKDF2-SHA256 (600k) + AES-256-GCM, binding the
 * format, version, KDF parameters, salt and IV into the AEAD's additional authenticated data. A
 * wrong passphrase or any edit to the header/ciphertext therefore fails authentication instead of
 * producing garbage.
 *
 * The same envelope is the safest standalone → account migration path.
 */

export const ENCRYPTED_BACKUP_FORMAT = 'kanegrowth-encrypted-backup'
export const ENCRYPTED_BACKUP_VERSION = 1
export const DEFAULT_BACKUP_KDF_ITERATIONS = 600_000
export const MIN_BACKUP_PASSPHRASE_LENGTH = 8
const MIN_ITERATIONS = 1_000
const MAX_ITERATIONS = 2_000_000
const SALT_BYTES = 16
const IV_BYTES = 12

const NOT_ENCRYPTED_MESSAGE = 'This file is not an encrypted KaneGrowth backup'
const NEWER_VERSION_MESSAGE =
  'This encrypted backup was created by a newer version of KaneGrowth'
const AUTH_FAILURE_MESSAGE =
  'Incorrect passphrase, or the backup file has been tampered with'

interface EncryptedBackupFile {
  format: string
  version: number
  kdf: { name: string; iterations: number; salt: string }
  cipher: { name: string; iv: string }
  payload: string
}

const toBase64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes))
const fromBase64 = (value: string): Uint8Array =>
  Uint8Array.from(atob(value), (char) => char.charCodeAt(0))

const aadFor = (iterations: number, salt: string, iv: string): string =>
  `${ENCRYPTED_BACKUP_FORMAT}|${ENCRYPTED_BACKUP_VERSION}|${iterations}|${salt}|${iv}`

const assertPassphrase = (passphrase: string): void => {
  if (passphrase.length < MIN_BACKUP_PASSPHRASE_LENGTH) {
    throw new Error(
      `Backup passphrase must be at least ${MIN_BACKUP_PASSPHRASE_LENGTH} characters`
    )
  }
}

export const sealEncryptedBackup = async (
  payload: KaneGrowthBackupPayload,
  passphrase: string,
  opts?: { iterations?: number }
): Promise<string> => {
  assertPassphrase(passphrase)
  const iterations = opts?.iterations ?? DEFAULT_BACKUP_KDF_ITERATIONS
  if (iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) {
    throw new Error('Backup KDF iteration count is out of range')
  }

  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES))
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const saltB64 = toBase64(salt)
  const ivB64 = toBase64(iv)
  const key = await deriveKeyWithIterations(passphrase, salt, iterations)
  const plaintext = new TextEncoder().encode(JSON.stringify(payload))
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: iv as BufferSource,
      additionalData: new TextEncoder().encode(aadFor(iterations, saltB64, ivB64)),
    },
    key,
    plaintext
  )

  const file: EncryptedBackupFile = {
    format: ENCRYPTED_BACKUP_FORMAT,
    version: ENCRYPTED_BACKUP_VERSION,
    kdf: { name: 'PBKDF2-SHA256', iterations, salt: saltB64 },
    cipher: { name: 'AES-256-GCM', iv: ivB64 },
    payload: toBase64(new Uint8Array(ciphertext)),
  }
  return JSON.stringify(file)
}

const parseEnvelope = (text: string): EncryptedBackupFile => {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(NOT_ENCRYPTED_MESSAGE)
  }
  if (!parsed || typeof parsed !== 'object') throw new Error(NOT_ENCRYPTED_MESSAGE)

  const candidate = parsed as Partial<EncryptedBackupFile>
  if (candidate.format !== ENCRYPTED_BACKUP_FORMAT) throw new Error(NOT_ENCRYPTED_MESSAGE)
  if (typeof candidate.version !== 'number') throw new Error(NOT_ENCRYPTED_MESSAGE)
  if (candidate.version > ENCRYPTED_BACKUP_VERSION) throw new Error(NEWER_VERSION_MESSAGE)
  if (candidate.version !== ENCRYPTED_BACKUP_VERSION) throw new Error(NOT_ENCRYPTED_MESSAGE)

  const kdf = candidate.kdf
  const cipher = candidate.cipher
  if (
    !kdf ||
    typeof kdf !== 'object' ||
    kdf.name !== 'PBKDF2-SHA256' ||
    typeof kdf.iterations !== 'number' ||
    typeof kdf.salt !== 'string' ||
    !cipher ||
    typeof cipher !== 'object' ||
    cipher.name !== 'AES-256-GCM' ||
    typeof cipher.iv !== 'string' ||
    typeof candidate.payload !== 'string'
  ) {
    throw new Error(NOT_ENCRYPTED_MESSAGE)
  }

  if (kdf.iterations < MIN_ITERATIONS || kdf.iterations > MAX_ITERATIONS) {
    throw new Error(AUTH_FAILURE_MESSAGE)
  }

  let salt: Uint8Array
  let iv: Uint8Array
  try {
    salt = fromBase64(kdf.salt)
    iv = fromBase64(cipher.iv)
  } catch {
    throw new Error(AUTH_FAILURE_MESSAGE)
  }
  if (salt.length !== SALT_BYTES || iv.length !== IV_BYTES) {
    throw new Error(AUTH_FAILURE_MESSAGE)
  }

  return candidate as EncryptedBackupFile
}

export const openEncryptedBackup = async (
  text: string,
  passphrase: string
): Promise<KaneGrowthBackupPayload> => {
  const envelope = parseEnvelope(text)
  const { iterations, salt } = envelope.kdf
  const iv = envelope.cipher.iv

  const key = await deriveKeyWithIterations(passphrase, fromBase64(salt), iterations)

  let plaintext: ArrayBuffer
  try {
    plaintext = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: fromBase64(iv) as BufferSource,
        additionalData: new TextEncoder().encode(aadFor(iterations, salt, iv)),
      },
      key,
      fromBase64(envelope.payload) as BufferSource
    )
  } catch {
    throw new Error(AUTH_FAILURE_MESSAGE)
  }

  let payload: unknown
  try {
    payload = JSON.parse(new TextDecoder().decode(plaintext))
  } catch {
    throw new Error(AUTH_FAILURE_MESSAGE)
  }
  return parseLocalBackupPayload(payload)
}
