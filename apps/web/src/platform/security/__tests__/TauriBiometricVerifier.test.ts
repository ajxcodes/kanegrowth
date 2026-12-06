import { beforeEach, describe, expect, it, vi } from 'vitest'

const { invokeMock, checkStatusMock, authenticateMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  checkStatusMock: vi.fn(),
  authenticateMock: vi.fn(),
}))

vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }))
vi.mock('@choochmeque/tauri-plugin-biometry-api', () => ({
  checkStatus: checkStatusMock,
  authenticate: authenticateMock,
}))

import { TauriBiometricVerifier } from '../TauriBiometricVerifier'

describe('TauriBiometricVerifier', () => {
  beforeEach(() => {
    invokeMock.mockReset()
    checkStatusMock.mockReset()
    authenticateMock.mockReset()
  })

  it('maps capability probe to biometric device-credential or unavailable without UA guessing', async () => {
    const verifier = new TauriBiometricVerifier()

    checkStatusMock.mockResolvedValueOnce({ isAvailable: true })
    await expect(verifier.availability()).resolves.toBe('biometric')

    checkStatusMock.mockResolvedValueOnce({ isAvailable: false })
    invokeMock.mockResolvedValueOnce(true)
    await expect(verifier.availability()).resolves.toBe('device-credential')
    expect(invokeMock).toHaveBeenCalledWith('device_credential_available')

    checkStatusMock.mockResolvedValueOnce({ isAvailable: false })
    invokeMock.mockResolvedValueOnce(false)
    await expect(verifier.availability()).resolves.toBe('unavailable')

    checkStatusMock.mockRejectedValueOnce(new Error('no biometry'))
    invokeMock.mockRejectedValueOnce(new Error('no command'))
    await expect(verifier.availability()).resolves.toBe('unavailable')
  })
})
