import { describe, expect, it } from 'vitest'
import { isNativeShellMode, isStandaloneMode } from '../buildMode'

describe('build mode predicates', () => {
    it('treats desktop, mobile and mobile-demo as native shells', () => {
        expect(isNativeShellMode('desktop')).toBe(true)
        expect(isNativeShellMode('mobile')).toBe(true)
        expect(isNativeShellMode('mobile-demo')).toBe(true)
        expect(isNativeShellMode('web')).toBe(false)
        expect(isNativeShellMode('standalone')).toBe(false)
    })

    it('runs the standalone CSP pass for the web demo and the mobile demo only', () => {
        expect(isStandaloneMode('standalone')).toBe(true)
        expect(isStandaloneMode('mobile-demo')).toBe(true)
        expect(isStandaloneMode('mobile')).toBe(false)
    })
})
