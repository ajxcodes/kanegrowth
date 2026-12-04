import { describe, it, expect } from 'vitest'
import { deriveCapabilities } from '../capabilities'

describe('capabilities', () => {
    it('derives the local-only capability matrix', () => {
        const caps = deriveCapabilities({ mode: 'local', isTauri: true })

        expect(caps.householdWorkspaces).toBe(false)
        expect(caps.notifications).toBe(false)
        expect(caps.syncStatus).toBe(false)
        expect(caps.signInToSync).toBe(true)
        expect(caps.desktopDownloadCta).toBe(false)
        expect(caps.accountSession).toBe(false)
        expect(caps.accountDeletion).toBe(false)
        expect(caps.customReports).toBe(false)
        expect(caps.switchToLocalOnly).toBe(false)
        expect(caps.exchangeRates).toBe(true)
        expect(caps.manualExchangeRates).toBe(false)
    })

    it('derives the cloud matrix and keeps download CTAs on the web only', () => {
        const webCloud = deriveCapabilities({ mode: 'cloud', isTauri: false })

        expect(webCloud.householdWorkspaces).toBe(true)
        expect(webCloud.notifications).toBe(true)
        expect(webCloud.syncStatus).toBe(true)
        expect(webCloud.desktopDownloadCta).toBe(true)
        expect(webCloud.signInToSync).toBe(false)
        expect(webCloud.switchToLocalOnly).toBe(false)
        expect(webCloud.exchangeRates).toBe(true)
        expect(webCloud.manualExchangeRates).toBe(true)

        const tauriCloud = deriveCapabilities({ mode: 'cloud', isTauri: true })
        expect(tauriCloud.desktopDownloadCta).toBe(false)
        expect(tauriCloud.switchToLocalOnly).toBe(true)
    })
})
