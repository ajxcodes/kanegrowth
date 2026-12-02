import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * TR-14..TR-21 - the committed Android shell and the web surfaces it feeds. Every case reads the
 * file on disk, so a change that drops the inset contract fails here rather than on a device.
 */

const testDir = dirname(fileURLToPath(import.meta.url))
const frontendRoot = resolve(testDir, '../../../..')

const read = (file: string): string => fs.readFileSync(file, 'utf8')

const mainActivity = read(
    resolve(
        frontendRoot,
        'src-tauri/gen/android/app/src/main/java/com/kanegrowth/app/MainActivity.kt'
    )
)
const indexHtml = resolve(frontendRoot, 'index.html')
const indexCss = resolve(frontendRoot, 'src/index.css')
const dashboardLayout = resolve(frontendRoot, 'src/app/layouts/DashboardLayout.tsx')
const offlineBanner = resolve(frontendRoot, 'src/platform/pwa/OfflineBanner.tsx')

describe('Android system insets', () => {
    it('keeps edge-to-edge and measures the system bars plus the display cutout from onWebViewCreate', () => {
        expect(mainActivity).toContain('enableEdgeToEdge()')
        expect(mainActivity).toContain('override fun onWebViewCreate(webView: WebView)')
        expect(mainActivity).toMatch(
            /WindowInsetsCompat\.Type\.systemBars\(\)\s*or\s*WindowInsetsCompat\.Type\.displayCutout\(\)/
        )
        expect(mainActivity).toContain('ViewCompat.setOnApplyWindowInsetsListener')
    })

    it('converts the measured physical pixels into css pixels with the display density', () => {
        expect(mainActivity).toMatch(/displayMetrics\.density/)
        expect(mainActivity).toMatch(/roundToInt\(\)/)
    })

    it('never reads the ime inset so the soft keyboard cannot resize the shell', () => {
        expect(mainActivity).not.toMatch(/WindowInsetsCompat\.Type\.ime\(\)/)
    })

    it('publishes the measurement through a javascript interface and a push so a reload reapplies it', () => {
        expect(mainActivity).toContain('addJavascriptInterface')
        expect(mainActivity).toContain('"KaneGrowthInsets"')
        expect(mainActivity).toContain('window.__kgApplyInsets')
    })

    it('declares viewport-fit=cover so a cutout can be reported to css', () => {
        expect(read(indexHtml)).toContain('viewport-fit=cover')
    })

    it('composes the safe variables from the native insets and the env fallback with 0px defaults', () => {
        const css = read(indexCss)
        expect(css).toMatch(/--kg-inset-top:\s*0px/)
        expect(css).toMatch(
            /--kg-safe-top:\s*max\(var\(--kg-inset-top\),\s*env\(safe-area-inset-top,\s*0px\)\)/
        )
    })

    it('pads the dashboard header, both sidebars and the shell root by the safe variables', () => {
        const layout = read(dashboardLayout)
        expect(layout).toContain('kg-safe-header')
        expect(layout.match(/kg-safe-pad-y/g)).toHaveLength(2)
        expect(layout).toContain('kg-safe-pad-bottom')
        expect(layout).toContain('lg:left-[var(--kg-safe-left)]')
        expect(layout).not.toMatch(/glass px-4 py-3/)
    })

    it('anchors the offline banner below the status bar', () => {
        expect(read(offlineBanner)).toContain('top-[var(--kg-safe-top)]')
    })
})
