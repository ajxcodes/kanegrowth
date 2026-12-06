import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('@lib/appMode', () => ({ isLocalOnlyMode: vi.fn() }))
vi.mock('../reachability', () => ({ probeReachability: vi.fn() }))

const { isLocalOnlyMode } = await import('@lib/appMode')
const { probeReachability } = await import('../reachability')
const { useOnlineStatus } = await import('../useOnlineStatus')

describe('useOnlineStatus local-only mode', () => {
    beforeEach(() => {
        vi.useFakeTimers()
        vi.mocked(isLocalOnlyMode).mockReset()
        vi.mocked(probeReachability).mockReset()
    })

    afterEach(() => {
        vi.useRealTimers()
    })

    it('does not probe the health endpoint in local-only mode', async () => {
        vi.mocked(isLocalOnlyMode).mockReturnValue(true)
        vi.mocked(probeReachability).mockResolvedValue(true)

        const { result } = renderHook(() => useOnlineStatus(1000))

        await act(async () => {
            vi.advanceTimersByTime(60_000)
        })

        expect(result.current).toBe(true)
        expect(probeReachability).not.toHaveBeenCalled()
    })

    it('still probes periodically in cloud mode', async () => {
        vi.mocked(isLocalOnlyMode).mockReturnValue(false)
        vi.mocked(probeReachability).mockResolvedValue(true)

        renderHook(() => useOnlineStatus(1000))

        await act(async () => {
            vi.advanceTimersByTime(3000)
        })

        expect(probeReachability).toHaveBeenCalledTimes(3)
    })
})
