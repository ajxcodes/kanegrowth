import React from 'react'
import LoadingState from '@ui/LoadingState'
import { isAppLockEnabled } from '@lib/appLockFlag'
import { isLocalOnlyMode } from '@lib/appMode'
import { useAppLock } from './useAppLock'
import { getSecurityRuntime, type SecurityRuntime } from './securityServices'
import LockScreen from './LockScreen'
import LockSetupScreen from './LockSetupScreen'

interface AppLockGateProps {
  children: React.ReactNode
  /** Test seam: inject fakes without touching the real keychain, biometrics or database. */
  runtime?: SecurityRuntime
  /** App-layer restore UI rendered on the setup screen (keeps platform free of features imports). */
  setupRestoreSlot?: React.ReactNode
  onSetupComplete?: () => void
}

const ActiveAppLockGate: React.FC<Omit<AppLockGateProps, 'runtime'> & { runtime: SecurityRuntime }> = ({
  children,
  runtime,
  setupRestoreSlot,
  onSetupComplete,
}) => {
  const controller = useAppLock(runtime)
  const { state } = controller

  if (state.status === 'checking') {
    return (
      <div className="min-h-screen bg-page flex items-center justify-center">
        <LoadingState message="Checking app lock…" />
      </div>
    )
  }

  if (state.status === 'unconfigured') {
    return <LockSetupScreen controller={controller} onDone={onSetupComplete} restoreSlot={setupRestoreSlot} />
  }

  if (state.status === 'unlocked') {
    return <>{children}</>
  }

  return (
    <LockScreen
      state={state}
      pinConfigured={controller.pinConfigured}
      biometricsAvailable={controller.biometricsAvailable}
      deviceAuthenticationAvailable={controller.deviceAuthenticationAvailable}
      now={controller.now}
      storeErrorMessage={state.message}
      onUnlockPin={controller.unlockWithPin}
      onUnlockBiometrics={controller.unlockWithBiometrics}
      onRestoreWithRecovery={controller.restoreWithRecovery}
      onRetryStore={controller.retryStore}
      onRestored={onSetupComplete}
    />
  )
}

/**
 * Issue #43: hard gate in front of the protected route tree. Active only in the desktop build
 * (`VITE_APP_LOCK=true`) and only in local-only mode; cloud builds keep today's behaviour.
 *
 * While checking, locked, unlocking, locked-out, in store-error or unconfigured, no child is
 * rendered — so no balance or transaction can appear before the lock is satisfied.
 */
const AppLockGate: React.FC<AppLockGateProps> = ({
  children,
  runtime,
  setupRestoreSlot,
  onSetupComplete,
}) => {
  const active = isAppLockEnabled() && isLocalOnlyMode()
  if (!active) return <>{children}</>
  return (
    <ActiveAppLockGate
      runtime={runtime ?? getSecurityRuntime()}
      setupRestoreSlot={setupRestoreSlot}
      onSetupComplete={onSetupComplete}
    >
      {children}
    </ActiveAppLockGate>
  )
}

export default AppLockGate
