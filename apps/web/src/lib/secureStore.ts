import { invoke } from '@tauri-apps/api/core'
import { isTauriRuntime } from './isTauri'
import {
  isSecureStoreKind,
  SecureStoreError,
  type SecureStore,
  type SecureStoreKind,
} from '@ports/security/SecureStore'

/**
 * Issue #43: the single adapter seam over the OS secure store.
 *
 * Lives in `lib/` (a leaf layer) so the pre-existing refresh-token/offline-grant stores can use it
 * without breaking the ESLint boundary zones. Every kind maps to a fixed Rust command:
 *
 * | kind            | command                                  |
 * |-----------------|------------------------------------------|
 * | refresh-token   | keychain_get / keychain_set / keychain_delete |
 * | offline-grant   | offline_grant_get / _set / _delete        |
 * | lock-verifier   | secure_store_get / _set / _delete {kind} |
 * | lock-config     | secure_store_get / _set / _delete {kind} |
 *
 * There is deliberately no `localStorage` fallback: an unavailable store must fail closed, because
 * a plaintext lock verifier or config would defeat the lock.
 */

type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>

const COMMANDS: Record<
  SecureStoreKind,
  { get: string; set: string; delete: string; passKind: boolean }
> = {
  'refresh-token': { get: 'keychain_get', set: 'keychain_set', delete: 'keychain_delete', passKind: false },
  'offline-grant': {
    get: 'offline_grant_get',
    set: 'offline_grant_set',
    delete: 'offline_grant_delete',
    passKind: false,
  },
  'lock-verifier': { get: 'secure_store_get', set: 'secure_store_set', delete: 'secure_store_delete', passKind: true },
  'lock-config': { get: 'secure_store_get', set: 'secure_store_set', delete: 'secure_store_delete', passKind: true },
}

const assertKind = (kind: string): SecureStoreKind => {
  if (!isSecureStoreKind(kind)) {
    throw new SecureStoreError('unknown', `Unknown secure-store kind: ${kind}`)
  }
  return kind
}

const asUnavailable = (error: unknown): SecureStoreError =>
  error instanceof SecureStoreError
    ? error
    : new SecureStoreError('unavailable', error instanceof Error ? error.message : String(error))

class TauriSecureStore implements SecureStore {
  constructor(private readonly invokeImpl: Invoke = invoke) {}

  async get(kind: SecureStoreKind): Promise<string | null> {
    const resolved = assertKind(kind)
    const command = COMMANDS[resolved]
    try {
      const value = command.passKind
        ? await this.invokeImpl(command.get, { kind: resolved })
        : await this.invokeImpl(command.get)
      return typeof value === 'string' && value.length > 0 ? value : null
    } catch (error) {
      throw asUnavailable(error)
    }
  }

  async set(kind: SecureStoreKind, value: string): Promise<void> {
    const resolved = assertKind(kind)
    const command = COMMANDS[resolved]
    try {
      await this.invokeImpl(
        command.set,
        command.passKind ? { kind: resolved, value } : { value }
      )
    } catch (error) {
      throw asUnavailable(error)
    }
  }

  async delete(kind: SecureStoreKind): Promise<void> {
    const resolved = assertKind(kind)
    const command = COMMANDS[resolved]
    try {
      if (command.passKind) {
        await this.invokeImpl(command.delete, { kind: resolved })
      } else {
        await this.invokeImpl(command.delete)
      }
    } catch (error) {
      throw asUnavailable(error)
    }
  }
}

/** Fail-closed adapter used everywhere outside the Tauri shell. It never touches plaintext storage. */
class UnavailableSecureStore implements SecureStore {
  private fail(kind: string): never {
    assertKind(kind)
    throw new SecureStoreError(
      'unavailable',
      'The OS secure store is not available in this build; no secret was read or written'
    )
  }

  async get(kind: SecureStoreKind): Promise<string | null> {
    this.fail(kind)
  }

  async set(kind: SecureStoreKind, _value: string): Promise<void> {
    this.fail(kind)
  }

  async delete(kind: SecureStoreKind): Promise<void> {
    this.fail(kind)
  }
}

let override: SecureStore | null = null

/**
 * Resolves the adapter per call rather than caching at module load: existing tests (and the
 * app-mode switch) re-stub `isTauriRuntime()` between cases, and a cached choice would pin the
 * wrong adapter across them.
 */
export const getSecureStore = (): SecureStore => {
  if (override) return override
  return isTauriRuntime() ? new TauriSecureStore() : new UnavailableSecureStore()
}

/** Test-only: force a specific adapter (e.g. an in-memory fake). */
export const setSecureStoreForTests = (store: SecureStore | null): void => {
  override = store
}

export const resetSecureStoreForTests = (): void => {
  override = null
}

export { SecureStoreError }
export type { SecureStore, SecureStoreKind }
