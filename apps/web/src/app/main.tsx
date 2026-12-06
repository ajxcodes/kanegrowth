import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import '@/index.css'
import { bootstrapLocalDb } from '@platform/db/bootstrapLocalDb'
import { attachDesktopConsoleLogging } from '@platform/desktop/desktopLog'
import { installSystemInsetsBridge, syncSystemInsets } from '@lib/systemInsets'
import { initTheme } from '@lib/theme'

// Install the native inset push bridge and pull the current measurement before the first
// render, so the shell paints with the window insets already applied (issue #48).
installSystemInsetsBridge()
syncSystemInsets()

initTheme()

const rootElement = document.getElementById('root')

if (rootElement) {
    // Attach console forwarding first so `bootstrapLocalDb`'s own diagnostics land in the log file.
    void attachDesktopConsoleLogging()
        .then(() => bootstrapLocalDb())
        .finally(() => {
            createRoot(rootElement).render(
                <StrictMode>
                    <App />
                </StrictMode>
            )
        })
} else {
    console.error('Root element not found')
}
