import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@lib/localFirstFlag', () => ({ isLocalFirstEnabled: vi.fn() }))
vi.mock('@lib/appMode', () => ({ isLocalOnlyMode: vi.fn() }))

const { isLocalFirstEnabled } = await import('@lib/localFirstFlag')
const { isLocalOnlyMode } = await import('@lib/appMode')
const { isSyncEngineEnabled, shouldCaptureOutboxOps } = await import('../syncPolicy')

describe('syncPolicy', () => {
    beforeEach(() => {
        vi.mocked(isLocalFirstEnabled).mockReset()
        vi.mocked(isLocalOnlyMode).mockReset()
    })

    it('disables the sync engine and outbox capture in local-only mode', () => {
        vi.mocked(isLocalFirstEnabled).mockReturnValue(true)
        vi.mocked(isLocalOnlyMode).mockReturnValue(true)

        expect(isSyncEngineEnabled()).toBe(false)
        expect(shouldCaptureOutboxOps()).toBe(false)
    })

    it('enables both in a local-first cloud build', () => {
        vi.mocked(isLocalFirstEnabled).mockReturnValue(true)
        vi.mocked(isLocalOnlyMode).mockReturnValue(false)

        expect(isSyncEngineEnabled()).toBe(true)
        expect(shouldCaptureOutboxOps()).toBe(true)
    })
})
