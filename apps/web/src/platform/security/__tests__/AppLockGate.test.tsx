import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { SecureStore, SecureStoreKind } from '@ports/security/SecureStore'
import { SecureStoreError } from '@ports/security/SecureStore'
import type { SecurityRuntime } from '../securityServices'

vi.mock('@lib/appLockFlag', () => ({ isAppLockEnabled: () => true }))
vi.mock('@lib/appMode', () => ({
  isLocalOnlyMode: () => true,
  getAppModeSnapshot: () => ({ mode: 'local', needsFirstRunChoice: false }),
}))

const { default: AppLockGate } = await import('../AppLockGate')
const { createLockVerifier } = await import('../lockVerifier')

const PIN = '284915'
const NOW = 1_000_000

class MemoryStore implements SecureStore {
  readonly values = new Map<SecureStoreKind, string>()
  readonly deleteMock = vi.fn(async (kind: SecureStoreKind) => {
    this.values.delete(kind)
  })
  readonly getMock = vi.fn(async (kind: SecureStoreKind) => this.values.get(kind) ?? null)
  readonly setMock = vi.fn(async (kind: SecureStoreKind, value: string) => {
    this.values.set(kind, value)
  })

  async get(kind: SecureStoreKind): Promise<string | null> {
    return this.getMock(kind)
  }

  async set(kind: SecureStoreKind, value: string): Promise<void> {
    return this.setMock(kind, value)
  }

  async delete(kind: SecureStoreKind): Promise<void> {
    return this.deleteMock(kind)
  }
}

class UnavailableStore extends MemoryStore {
  async get(): Promise<string | null> {
    throw new SecureStoreError('unavailable', 'the login keyring is locked')
  }
}

interface Mocks {
  runtime: SecurityRuntime
  store: MemoryStore
  authenticate: ReturnType<typeof vi.fn>
  restoreWithRecoveryCode: ReturnType<typeof vi.fn>
  reopenDb: ReturnType<typeof vi.fn>
  closeDb: ReturnType<typeof vi.fn>
}

const buildRuntime = (
  store: MemoryStore = new MemoryStore(),
  availability: 'biometric' | 'device-credential' | 'unavailable' = 'biometric'
): Mocks => {
  const authenticate = vi.fn().mockResolvedValue(false)
  const restoreWithRecoveryCode = vi.fn().mockResolvedValue({ status: 'restored' })
  const reopenDb = vi.fn().mockResolvedValue(undefined)
  const closeDb = vi.fn().mockResolvedValue(undefined)

  const runtime: SecurityRuntime = {
    now: () => NOW,
    getSecureStore: () => store,
    getDbKeyVault: () => ({
      hasRecoveryCode: vi.fn().mockResolvedValue(true),
      createRecoveryCode: vi.fn().mockResolvedValue('ABCDE-ABCDE-ABCDE-ABCDE'),
      restoreWithRecoveryCode,
      clearRecovery: vi.fn(),
    }),
    getBiometricVerifier: () => ({
      availability: vi.fn().mockResolvedValue(availability),
      authenticate,
    }),
    closeDb,
    reopenDb,
  }

  return { runtime, store, authenticate, restoreWithRecoveryCode, reopenDb, closeDb }
}

const seedConfigured = async (store: MemoryStore, options: { pinConfigured?: boolean } = {}): Promise<void> => {
  if (options.pinConfigured !== false) {
    await createLockVerifier(store).setup(PIN)
  }
  await store.set(
    'lock-config',
    JSON.stringify({
      version: 1,
      configured: true,
      inactivityMs: 300_000,
      pinConfigured: options.pinConfigured !== false,
    })
  )
}

const renderGate = (runtime: SecurityRuntime) =>
  render(
    <AppLockGate runtime={runtime}>
      <div data-testid="secret">Household balance</div>
    </AppLockGate>
  )

describe('AppLockGate', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('does not render local data before the lock is satisfied', async () => {
    const mocks = buildRuntime()
    await seedConfigured(mocks.store)

    renderGate(mocks.runtime)

    expect(await screen.findByRole('heading', { name: /KaneGrowth is locked/i })).toBeInTheDocument()
    expect(screen.queryByTestId('secret')).not.toBeInTheDocument()
    // The close happens in a post-commit effect, so allow it to flush under a loaded suite.
    await waitFor(() => expect(mocks.closeDb).toHaveBeenCalled())
  })

  it('unlocks with a correct PIN and reopens the database without re-seeding', async () => {
    const mocks = buildRuntime()
    await seedConfigured(mocks.store)
    const user = userEvent.setup()

    renderGate(mocks.runtime)

    const input = await screen.findByLabelText('App PIN')
    await user.type(input, PIN)
    await user.click(screen.getByRole('button', { name: 'Unlock' }))

    await waitFor(() => expect(screen.getByTestId('secret')).toBeInTheDocument())
    expect(mocks.reopenDb).toHaveBeenCalledTimes(1)
  })

  it('shows a visible lockout after repeated wrong PINs', async () => {
    const mocks = buildRuntime()
    await seedConfigured(mocks.store)
    const user = userEvent.setup()

    renderGate(mocks.runtime)
    await screen.findByLabelText('App PIN')

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const input = await screen.findByLabelText('App PIN')
      await waitFor(() => expect(input).not.toBeDisabled())
      await user.clear(input)
      await user.type(input, '000000')
      await user.click(screen.getByRole('button', { name: 'Unlock' }))
    }

    expect(await screen.findByText(/try again in/i)).toBeInTheDocument()
    expect(screen.getByLabelText('App PIN')).toBeDisabled()
    expect(screen.queryByTestId('secret')).not.toBeInTheDocument()
  })

  it('unlocks with biometrics and falls back to the PIN', async () => {
    const withBiometrics = buildRuntime()
    await seedConfigured(withBiometrics.store)
    withBiometrics.authenticate.mockResolvedValue(true)
    const user = userEvent.setup()

    const first = renderGate(withBiometrics.runtime)
    await user.click(await screen.findByRole('button', { name: /unlock with device authentication/i }))

    await waitFor(() => expect(screen.getByTestId('secret')).toBeInTheDocument())
    first.unmount()

    const failing = buildRuntime()
    await seedConfigured(failing.store)
    failing.authenticate.mockResolvedValue(false)
    renderGate(failing.runtime)

    const input = await screen.findByLabelText('App PIN')
    await user.click(screen.getByRole('button', { name: /unlock with device authentication/i }))

    await waitFor(() => expect(failing.authenticate).toHaveBeenCalled())
    expect(screen.queryByTestId('secret')).not.toBeInTheDocument()
    expect(input).not.toBeDisabled()
  })

  it('shows a retry screen when the secure store is unavailable', async () => {
    const mocks = buildRuntime(new UnavailableStore())

    renderGate(mocks.runtime)

    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /Secure storage unavailable/i })).toBeInTheDocument()
    expect(screen.queryByTestId('secret')).not.toBeInTheDocument()
  })

  it('restores access with a recovery code and forces lock re-setup', async () => {
    const mocks = buildRuntime()
    await seedConfigured(mocks.store)
    const clearVerifier = mocks.store.deleteMock
    const user = userEvent.setup()

    renderGate(mocks.runtime)

    await user.click(await screen.findByRole('button', { name: /use a recovery code/i }))
    await user.type(screen.getByLabelText('Recovery code'), 'ABCDE-ABCDE-ABCDE-ABCDE')
    await user.click(screen.getByRole('button', { name: /restore access/i }))

    expect(await screen.findByRole('heading', { name: /set up the app lock/i })).toBeInTheDocument()
    expect(mocks.restoreWithRecoveryCode).toHaveBeenCalledWith('ABCDE-ABCDE-ABCDE-ABCDE')
    expect(clearVerifier).toHaveBeenCalled()
  })

  it('shows device credential fallback copy when biometrics are unavailable', async () => {
    const mocks = buildRuntime(new MemoryStore(), 'device-credential')
    await seedConfigured(mocks.store)
    mocks.authenticate.mockResolvedValue(true)
    const user = userEvent.setup()

    renderGate(mocks.runtime)

    expect(await screen.findByText(/biometrics aren’t available/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Unlock with device PIN or pattern' })).toBeInTheDocument()
    expect(screen.queryByTestId('secret')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Unlock with device PIN or pattern' }))

    await waitFor(() => expect(screen.getByTestId('secret')).toBeInTheDocument())
    expect(mocks.authenticate).toHaveBeenCalled()
  })

  it('does not advertise device authentication when no device credential is available', async () => {
    const mocks = buildRuntime(new MemoryStore(), 'unavailable')
    await seedConfigured(mocks.store)

    renderGate(mocks.runtime)

    expect(await screen.findByRole('heading', { name: /KaneGrowth is locked/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /unlock with device authentication/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /unlock with device pin or pattern/i })).not.toBeInTheDocument()
    expect(screen.queryByText(/use your device authentication/i)).not.toBeInTheDocument()
    expect(screen.getByText(/Device authentication isn’t available on this device/i)).toBeInTheDocument()
    expect(screen.getByLabelText('App PIN')).toBeInTheDocument()
  })

  it('locks on a mobile background event before rendering data', async () => {
    const mocks = buildRuntime()
    await seedConfigured(mocks.store)
    const user = userEvent.setup()
    const originalUserAgent = Object.getOwnPropertyDescriptor(window.navigator, 'userAgent')

    Object.defineProperty(window.navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile Safari/537.36',
    })

    try {
      renderGate(mocks.runtime)

      const input = await screen.findByLabelText('App PIN')
      await user.type(input, PIN)
      await user.click(screen.getByRole('button', { name: 'Unlock' }))
      await waitFor(() => expect(screen.getByTestId('secret')).toBeInTheDocument())

      const closesBeforeBackground = mocks.closeDb.mock.calls.length
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
      document.dispatchEvent(new Event('visibilitychange'))

      await waitFor(() => expect(screen.queryByTestId('secret')).not.toBeInTheDocument())
      await waitFor(() => expect(mocks.closeDb.mock.calls.length).toBeGreaterThan(closesBeforeBackground))
      expect(await screen.findByRole('heading', { name: /locked in the background/i })).toBeInTheDocument()
    } finally {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
      if (originalUserAgent) {
        Object.defineProperty(window.navigator, 'userAgent', originalUserAgent)
      }
    }
  })

  it('unlocks when device auth succeeds despite prompt visibility change', async () => {
    const mocks = buildRuntime(new MemoryStore(), 'device-credential')
    await seedConfigured(mocks.store)
    const user = userEvent.setup()
    const originalUserAgent = Object.getOwnPropertyDescriptor(window.navigator, 'userAgent')

    let resolveAuthenticate!: (value: boolean) => void
    mocks.authenticate.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveAuthenticate = resolve
        })
    )

    Object.defineProperty(window.navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile Safari/537.36',
    })

    try {
      renderGate(mocks.runtime)

      await user.click(await screen.findByRole('button', { name: 'Unlock with device PIN or pattern' }))
      await waitFor(() => expect(mocks.authenticate).toHaveBeenCalled())

      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
      document.dispatchEvent(new Event('visibilitychange'))

      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
      resolveAuthenticate?.(true)

      await waitFor(() => expect(screen.getByTestId('secret')).toBeInTheDocument())
      expect(mocks.reopenDb).toHaveBeenCalledTimes(1)
    } finally {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
      if (originalUserAgent) {
        Object.defineProperty(window.navigator, 'userAgent', originalUserAgent)
      }
    }
  })

  it('does not call reopenDb before the biometric unlock is committed (AC4)', async () => {
    const mocks = buildRuntime(new MemoryStore(), 'device-credential')
    await seedConfigured(mocks.store)
    const user = userEvent.setup()
    const originalUserAgent = Object.getOwnPropertyDescriptor(window.navigator, 'userAgent')

    let resolveAuthenticate!: (value: boolean) => void
    mocks.authenticate.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveAuthenticate = resolve
        })
    )

    let reopenDbCalled = false
    let resolveReopen!: () => void
    mocks.reopenDb.mockImplementation(() => {
      reopenDbCalled = true
      return new Promise<void>((resolve) => {
        resolveReopen = resolve
      })
    })

    Object.defineProperty(window.navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile Safari/537.36',
    })

    try {
      renderGate(mocks.runtime)

      await user.click(await screen.findByRole('button', { name: 'Unlock with device PIN or pattern' }))
      await waitFor(() => expect(mocks.authenticate).toHaveBeenCalled())
      resolveAuthenticate?.(true)

      await waitFor(() => expect(reopenDbCalled).toBe(true))
      // Commit (SUCCESS) must be visible before reopenDb is awaited (AC4).
      await waitFor(() => expect(screen.getByTestId('secret')).toBeInTheDocument())

      resolveReopen?.()
      await waitFor(() => expect(mocks.reopenDb).toHaveBeenCalledTimes(1))
      expect(screen.getByTestId('secret')).toBeInTheDocument()
    } finally {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
      if (originalUserAgent) {
        Object.defineProperty(window.navigator, 'userAgent', originalUserAgent)
      }
    }
  })

  it('does not reopen db or accept success when app is genuinely backgrounded during biometric prompt', async () => {
    const mocks = buildRuntime(new MemoryStore(), 'device-credential')
    await seedConfigured(mocks.store)
    const user = userEvent.setup()
    const originalUserAgent = Object.getOwnPropertyDescriptor(window.navigator, 'userAgent')

    let resolveAuthenticate!: (value: boolean) => void
    mocks.authenticate.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveAuthenticate = resolve
        })
    )

    Object.defineProperty(window.navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile Safari/537.36',
    })

    try {
      renderGate(mocks.runtime)

      await user.click(await screen.findByRole('button', { name: 'Unlock with device PIN or pattern' }))
      await waitFor(() => expect(mocks.authenticate).toHaveBeenCalled())

      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
      document.dispatchEvent(new Event('visibilitychange'))

      resolveAuthenticate?.(true)

      await waitFor(() =>
        expect(screen.getByRole('heading', { name: /locked in the background/i })).toBeInTheDocument()
      )
      expect(screen.queryByTestId('secret')).not.toBeInTheDocument()
      expect(mocks.reopenDb).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
      if (originalUserAgent) {
        Object.defineProperty(window.navigator, 'userAgent', originalUserAgent)
      }
    }
  })

  it('does not reopen db when manual lock arrives during post-authenticate settle window', async () => {
    const mocks = buildRuntime(new MemoryStore(), 'device-credential')
    await seedConfigured(mocks.store)
    const user = userEvent.setup()
    const originalUserAgent = Object.getOwnPropertyDescriptor(window.navigator, 'userAgent')

    let resolveAuthenticate!: (value: boolean) => void
    mocks.authenticate.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveAuthenticate = resolve
        })
    )

    Object.defineProperty(window.navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile Safari/537.36',
    })

    try {
      renderGate(mocks.runtime)

      await user.click(await screen.findByRole('button', { name: 'Unlock with device PIN or pattern' }))
      await waitFor(() => expect(mocks.authenticate).toHaveBeenCalled())

      // Prompt hides the WebView (suppressed by the active attempt guard).
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
      document.dispatchEvent(new Event('visibilitychange'))

      // Auth succeeds while hidden; code enters settleVisibility() window.
      resolveAuthenticate?.(true)
      await Promise.resolve()
      await Promise.resolve()

      // Manual lock arrives during the settle window before commit decision.
      window.dispatchEvent(new Event('kanegrowth:lock-request'))

      await waitFor(() =>
        expect(screen.getByRole('heading', { name: /KaneGrowth is locked/i })).toBeInTheDocument()
      )
      expect(screen.queryByTestId('secret')).not.toBeInTheDocument()
      expect(mocks.reopenDb).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
      if (originalUserAgent) {
        Object.defineProperty(window.navigator, 'userAgent', originalUserAgent)
      }
    }
  })

  it('closes db and stays locked when manual lock arrives during reopen commit window', async () => {
    const mocks = buildRuntime(new MemoryStore(), 'device-credential')
    await seedConfigured(mocks.store)
    const user = userEvent.setup()
    const originalUserAgent = Object.getOwnPropertyDescriptor(window.navigator, 'userAgent')

    let resolveAuthenticate!: (value: boolean) => void
    mocks.authenticate.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveAuthenticate = resolve
        })
    )
    let resolveReopen!: () => void
    mocks.reopenDb.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveReopen = resolve
        })
    )

    Object.defineProperty(window.navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile Safari/537.36',
    })

    try {
      renderGate(mocks.runtime)

      await user.click(await screen.findByRole('button', { name: 'Unlock with device PIN or pattern' }))
      await waitFor(() => expect(mocks.authenticate).toHaveBeenCalled())

      resolveAuthenticate?.(true)
      await waitFor(() => expect(mocks.reopenDb).toHaveBeenCalled())

      // Manual lock arrives while reopenDb is pending (commit window).
      window.dispatchEvent(new Event('kanegrowth:lock-request'))

      resolveReopen?.()

      await waitFor(() =>
        expect(screen.getByRole('heading', { name: /KaneGrowth is locked/i })).toBeInTheDocument()
      )
      expect(screen.queryByTestId('secret')).not.toBeInTheDocument()
      expect(mocks.closeDb).toHaveBeenCalled()
    } finally {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
      if (originalUserAgent) {
        Object.defineProperty(window.navigator, 'userAgent', originalUserAgent)
      }
    }
  })

  it('closes db and stays locked when suspend arrives during reopen commit window', async () => {
    let now = NOW
    const store = new MemoryStore()
    await seedConfigured(store)
    const authenticate = vi.fn()
    const reopenDb = vi.fn()
    const closeDb = vi.fn().mockResolvedValue(undefined)
    const restoreWithRecoveryCode = vi.fn().mockResolvedValue({ status: 'restored' })
    let resolveAuthenticate!: (value: boolean) => void
    authenticate.mockImplementation(() => new Promise<boolean>((resolve) => { resolveAuthenticate = resolve }))
    let resolveReopen!: () => void
    reopenDb.mockImplementation(() => new Promise<void>((resolve) => { resolveReopen = resolve }))

    const runtime: SecurityRuntime = {
      now: () => now,
      getSecureStore: () => store,
      getDbKeyVault: () => ({
        hasRecoveryCode: vi.fn().mockResolvedValue(true),
        createRecoveryCode: vi.fn().mockResolvedValue('ABCDE-ABCDE-ABCDE-ABCDE'),
        restoreWithRecoveryCode,
        clearRecovery: vi.fn(),
      }),
      getBiometricVerifier: () => ({
        availability: vi.fn().mockResolvedValue('device-credential'),
        authenticate,
      }),
      closeDb,
      reopenDb,
    }

    const user = userEvent.setup()
    const originalUserAgent = Object.getOwnPropertyDescriptor(window.navigator, 'userAgent')
    // Desktop UA so the visibility long-hidden path produces SUSPEND (not mobile BACKGROUND).
    Object.defineProperty(window.navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
    })

    try {
      renderGate(runtime)
      await user.click(await screen.findByRole('button', { name: 'Unlock with device PIN or pattern' }))
      await waitFor(() => expect(authenticate).toHaveBeenCalled())

      // Hide long enough that the later reveal counts as a desktop suspend.
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
      document.dispatchEvent(new Event('visibilitychange'))

      resolveAuthenticate?.(true)
      await waitFor(() => expect(reopenDb).toHaveBeenCalled())

      // Suspend arrives while reopenDb is pending (commit window).
      now = NOW + 31_000
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
      document.dispatchEvent(new Event('visibilitychange'))

      resolveReopen?.()

      await waitFor(() =>
        expect(screen.getByRole('heading', { name: /Locked while your device slept/i })).toBeInTheDocument()
      )
      expect(screen.queryByTestId('secret')).not.toBeInTheDocument()
      expect(closeDb).toHaveBeenCalled()
    } finally {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
      if (originalUserAgent) {
        Object.defineProperty(window.navigator, 'userAgent', originalUserAgent)
      }
    }
  })

  it('does not call reopenDb before the PIN unlock is committed (AC4)', async () => {
    const mocks = buildRuntime()
    await seedConfigured(mocks.store)
    const user = userEvent.setup()

    let reopenDbCalled = false
    let resolveReopen!: () => void
    mocks.reopenDb.mockImplementation(() => {
      reopenDbCalled = true
      return new Promise<void>((resolve) => {
        resolveReopen = resolve
      })
    })

    renderGate(mocks.runtime)

    const input = await screen.findByLabelText('App PIN')
    await user.type(input, PIN)
    await user.click(screen.getByRole('button', { name: 'Unlock' }))

    await waitFor(() => expect(reopenDbCalled).toBe(true))
    // Commit (SUCCESS) must be visible before reopenDb is awaited (AC4).
    await waitFor(() => expect(screen.getByTestId('secret')).toBeInTheDocument())

    resolveReopen?.()
    await waitFor(() => expect(mocks.reopenDb).toHaveBeenCalledTimes(1))
    expect(screen.getByTestId('secret')).toBeInTheDocument()
  })

  it('closes db and shows store error when PIN unlock reopen fails (AC4)', async () => {
    const mocks = buildRuntime()
    await seedConfigured(mocks.store)
    mocks.reopenDb.mockRejectedValue(new Error('reopen failed'))
    const user = userEvent.setup()

    renderGate(mocks.runtime)

    const input = await screen.findByLabelText('App PIN')
    await user.type(input, PIN)
    await user.click(screen.getByRole('button', { name: 'Unlock' }))

    expect(await screen.findByRole('heading', { name: /Secure storage unavailable/i })).toBeInTheDocument()
    expect(screen.queryByTestId('secret')).not.toBeInTheDocument()
    expect(mocks.closeDb).toHaveBeenCalled()
  })

  it('does not reopen db before recovery restore is committed and fails closed on reopen failure (AC4)', async () => {
    const ordering = buildRuntime()
    await seedConfigured(ordering.store)
    const user = userEvent.setup()

    let reopenDbCalled = false
    let resolveReopen!: () => void
    ordering.reopenDb.mockImplementation(() => {
      reopenDbCalled = true
      return new Promise<void>((resolve) => {
        resolveReopen = resolve
      })
    })

    const first = renderGate(ordering.runtime)
    await user.click(await screen.findByRole('button', { name: /use a recovery code/i }))
    await user.type(screen.getByLabelText('Recovery code'), 'ABCDE-ABCDE-ABCDE-ABCDE')
    await user.click(screen.getByRole('button', { name: /restore access/i }))

    await waitFor(() => expect(reopenDbCalled).toBe(true))
    // RECOVERY_RESTORED commit is visible before reopenDb resolves (AC4).
    expect(await screen.findByRole('heading', { name: /set up the app lock/i })).toBeInTheDocument()
    resolveReopen?.()
    await waitFor(() => expect(ordering.reopenDb).toHaveBeenCalledTimes(1))

    first.unmount()

    const failing = buildRuntime()
    await seedConfigured(failing.store)
    failing.reopenDb.mockRejectedValue(new Error('reopen failed'))

    renderGate(failing.runtime)
    await user.click(await screen.findByRole('button', { name: /use a recovery code/i }))
    await user.type(screen.getByLabelText('Recovery code'), 'ABCDE-ABCDE-ABCDE-ABCDE')
    await user.click(screen.getByRole('button', { name: /restore access/i }))

    expect(await screen.findByRole('heading', { name: /Secure storage unavailable/i })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /set up the app lock/i })).not.toBeInTheDocument()
    expect(failing.closeDb).toHaveBeenCalled()
  })
})
