import { useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { onBackButtonPress } from '@tauri-apps/api/app'
import type { PluginListener } from '@tauri-apps/api/core'
import { exit } from '@tauri-apps/plugin-process'
import { isTauriRuntime } from '@lib/isTauri'
import { isAndroidPlatform } from '@platform/security/platform'
import { resolveMobileBackAction } from './mobileBackPolicy'

interface MobileBackButtonProps {
  /** Supplied by the app layer so platform code never imports `app/` or `features/`. */
  isAuthenticated: boolean
}

/**
 * Issue #42: Android hardware-back handling. `onBackButtonPress` is Android-only; desktop and iOS
 * never register it, so their native default stays untouched. Unregisters on unmount and whenever
 * the route or auth state changes, so a stale pathname can never drive the policy.
 */
const MobileBackButton: React.FC<MobileBackButtonProps> = ({ isAuthenticated }) => {
  const navigate = useNavigate()
  const location = useLocation()

  useEffect(() => {
    if (!isTauriRuntime() || !isAndroidPlatform()) return

    let cancelled = false
    let unlisten: PluginListener | null = null

    void onBackButtonPress(({ canGoBack }) => {
      const action = resolveMobileBackAction({
        pathname: location.pathname,
        canGoBack,
        isAuthenticated,
      })
      if (action.type === 'exit') {
        void exit(0)
        return
      }
      if (action.type === 'history-back') {
        navigate(-1)
        return
      }
      navigate(action.to, { replace: true })
    })
      .then((stop) => {
        if (cancelled) void stop.unregister()
        else unlisten = stop
      })
      .catch(() => {
        // No event bridge (e.g. a stripped build): the native default remains in place.
      })

    return () => {
      cancelled = true
      void unlisten?.unregister()
    }
  }, [isAuthenticated, location.pathname, navigate])

  return null
}

export default MobileBackButton
