import { beforeEach, describe, expect, it, vi } from 'vitest'

// Issue #43: the secure-store port maps every logical kind onto a fixed Rust command and fails
// closed. It must never fall back to localStorage (a plaintext lock verifier would defeat the lock).

const invokeMock = vi.fn()
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}))

const isTauriRuntimeMock = vi.fn()
vi.mock('../isTauri', () => ({
  isTauriRuntime: () => isTauriRuntimeMock(),
}))

const { getSecureStore, resetSecureStoreForTests } = await import('../secureStore')
const { SecureStoreError } = await import('@ports/security/SecureStore')

describe('secureStore', () => {
  beforeEach(() => {
    invokeMock.mockReset()
    isTauriRuntimeMock.mockReset()
    resetSecureStoreForTests()
    localStorage.clear()
  })

  it('maps every secret kind to its fixed Rust command', async () => {
    isTauriRuntimeMock.mockReturnValue(true)
    invokeMock.mockResolvedValue(undefined)
    const store = getSecureStore()

    await store.get('lock-config')
    await store.get('refresh-token')
    await store.set('offline-grant', 'grant')
    await store.set('lock-verifier', 'verifier')
    await store.delete('lock-config')

    expect(invokeMock).toHaveBeenCalledWith('secure_store_get', { kind: 'lock-config' })
    expect(invokeMock).toHaveBeenCalledWith('keychain_get')
    expect(invokeMock).toHaveBeenCalledWith('offline_grant_set', { value: 'grant' })
    expect(invokeMock).toHaveBeenCalledWith('secure_store_set', {
      kind: 'lock-verifier',
      value: 'verifier',
    })
    expect(invokeMock).toHaveBeenCalledWith('secure_store_delete', { kind: 'lock-config' })
  })

  it('rejects an unknown secret kind instead of writing plaintext', async () => {
    isTauriRuntimeMock.mockReturnValue(true)
    const store = getSecureStore()

    await expect(store.set('unknown-kind' as never, 'value')).rejects.toThrow(/unknown|kind/i)
    expect(localStorage.length).toBe(0)
    expect(invokeMock).not.toHaveBeenCalled()
  })

  it('never falls back to localStorage when the OS store is unavailable', async () => {
    isTauriRuntimeMock.mockReturnValue(false)
    const store = getSecureStore()

    await expect(store.get('lock-config')).rejects.toBeInstanceOf(SecureStoreError)
    await expect(store.set('lock-config', '{}')).rejects.toBeInstanceOf(SecureStoreError)
    expect(localStorage.length).toBe(0)
    expect(invokeMock).not.toHaveBeenCalled()
  })

  it('maps a Rust/keychain rejection to a typed unavailable error', async () => {
    isTauriRuntimeMock.mockReturnValue(true)
    invokeMock.mockRejectedValue(new Error('the login keyring is locked'))
    const store = getSecureStore()

    await expect(store.get('lock-verifier')).rejects.toMatchObject({
      failure: 'unavailable',
      message: 'the login keyring is locked',
    })
    expect(localStorage.length).toBe(0)
  })
})
