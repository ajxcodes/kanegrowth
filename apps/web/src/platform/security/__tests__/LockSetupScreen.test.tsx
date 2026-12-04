import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import LockSetupScreen from '../LockSetupScreen'
import type { AppLockController } from '../useAppLock'

const baseController = (overrides: Partial<AppLockController> = {}): AppLockController => ({
  state: { status: 'unconfigured', attempts: 0, lockedUntil: 0, lastActiveAt: 0 },
  inactivityMs: 300_000,
  pinConfigured: false,
  biometricsAvailable: false,
  deviceAuthenticationAvailable: false,
  now: () => 0,
  unlockWithPin: vi.fn().mockResolvedValue(undefined),
  unlockWithBiometrics: vi.fn().mockResolvedValue(undefined),
  retryStore: vi.fn().mockResolvedValue(undefined),
  lockNow: vi.fn(),
  prepareSetup: vi.fn().mockResolvedValue('ABCDE-ABCDE-ABCDE-ABCDE'),
  finishSetup: vi.fn().mockResolvedValue(undefined),
  restoreWithRecovery: vi.fn().mockResolvedValue({ status: 'invalid' }),
  changeInactivity: vi.fn().mockResolvedValue(undefined),
  regenerateRecoveryCode: vi.fn().mockResolvedValue('ABCDE-ABCDE-ABCDE-ABCDE'),
  ...overrides,
})

describe('LockSetupScreen', () => {
  it('defaults and enforces PIN when device authentication is unavailable', async () => {
    const user = userEvent.setup()
    render(<LockSetupScreen controller={baseController({ deviceAuthenticationAvailable: false })} />)

    const toggle = screen.getByRole('checkbox', { name: /use an app pin/i })
    expect(toggle).toBeChecked()
    expect(toggle).toBeDisabled()
    expect(screen.getByText(/not available — an app PIN is required/i)).toBeInTheDocument()

    const continueButton = screen.getByRole('button', { name: 'Continue' })
    expect(continueButton).toBeDisabled()

    await user.type(screen.getByLabelText(/App PIN \(at least/i), '1234')
    await user.type(screen.getByLabelText('Confirm PIN'), '1234')
    expect(continueButton).toBeDisabled()

    await user.clear(screen.getByLabelText(/App PIN \(at least/i))
    await user.clear(screen.getByLabelText('Confirm PIN'))
    await user.type(screen.getByLabelText(/App PIN \(at least/i), '123456')
    await user.type(screen.getByLabelText('Confirm PIN'), '123456')
    expect(continueButton).toBeEnabled()
  })

  it('matches resolved device-auth capability and allows PIN opt-in only as fallback', async () => {
    const user = userEvent.setup()
    render(
      <LockSetupScreen
        controller={baseController({
          biometricsAvailable: false,
          deviceAuthenticationAvailable: true,
        })}
      />
    )

    expect(screen.getByText(/not enrolled — this device’s screen lock can still unlock KaneGrowth/i)).toBeInTheDocument()

    const toggle = screen.getByRole('checkbox', { name: /use an app pin/i })
    await waitFor(() => expect(toggle).not.toBeChecked())
    expect(toggle).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled()

    await user.click(toggle)
    expect(toggle).toBeChecked()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
  })
})
