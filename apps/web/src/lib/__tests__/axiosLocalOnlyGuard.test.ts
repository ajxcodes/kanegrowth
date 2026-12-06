import { describe, it, expect, vi, beforeEach } from 'vitest'
import axiosInstance from '../axiosInstance'
import { APP_MODE_STORAGE_KEY } from '../appMode'

vi.mock('../isTauri', () => ({ isTauriRuntime: () => true }))

const adapterSpy = vi.fn(async () => {
    throw new Error('adapter must not run in local-only mode')
})

const client = axiosInstance as unknown as {
    defaults: { adapter?: unknown }
}

describe('axiosInstance local-only guard', () => {
    beforeEach(() => {
        localStorage.clear()
        adapterSpy.mockClear()
        client.defaults.adapter = adapterSpy
    })

    it('rejects cloud requests in local-only mode before the adapter runs', async () => {
        localStorage.setItem(APP_MODE_STORAGE_KEY, 'local')

        await expect(axiosInstance.get('/auth/refresh')).rejects.toMatchObject({
            code: 'ERR_LOCAL_ONLY_MODE',
        })
        expect(adapterSpy).not.toHaveBeenCalled()
    })

    it('lets cloud mode requests through to the adapter', async () => {
        localStorage.setItem(APP_MODE_STORAGE_KEY, 'cloud')

        await expect(axiosInstance.get('/auth/refresh')).rejects.toThrow(
            'adapter must not run in local-only mode'
        )
        expect(adapterSpy).toHaveBeenCalledTimes(1)
    })
})
