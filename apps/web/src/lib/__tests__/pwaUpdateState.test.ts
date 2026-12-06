import { afterEach, describe, expect, it, vi } from 'vitest'

import {
    getPwaUpdateSnapshot,
    publishPwaUpdate,
    resetPwaUpdateStateForTests,
    subscribePwaUpdate,
} from '../pwaUpdateState'

/**
 * Issue #77: the shared PWA update store. Invariant: every test that publishes into the
 * module-level state resets it afterwards so suites never leak into each other.
 */
describe('pwaUpdateState', () => {
    afterEach(() => {
        resetPwaUpdateStateForTests()
    })

    it('merges published patches into one snapshot (TR-9)', () => {
        publishPwaUpdate({ needRefresh: true })
        publishPwaUpdate({ offlineReady: true })

        expect(getPwaUpdateSnapshot()).toEqual({
            needRefresh: true,
            offlineReady: true,
            applyUpdate: null,
        })
    })

    it('notifies subscribers until they unsubscribe (TR-10)', () => {
        const listener = vi.fn()
        const unsubscribe = subscribePwaUpdate(listener)

        publishPwaUpdate({ needRefresh: true })
        expect(listener).toHaveBeenCalledTimes(1)

        publishPwaUpdate({ offlineReady: true })
        expect(listener).toHaveBeenCalledTimes(2)

        unsubscribe()
        publishPwaUpdate({ needRefresh: false })
        expect(listener).toHaveBeenCalledTimes(2)
    })

    it('resets to the initial snapshot (TR-11)', () => {
        publishPwaUpdate({ needRefresh: true, offlineReady: true })
        const listener = vi.fn()
        subscribePwaUpdate(listener)

        resetPwaUpdateStateForTests()

        expect(getPwaUpdateSnapshot()).toEqual({
            needRefresh: false,
            offlineReady: false,
            applyUpdate: null,
        })
        expect(listener).toHaveBeenCalledTimes(1)
    })
})
