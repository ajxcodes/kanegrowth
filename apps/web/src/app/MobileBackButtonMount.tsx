import React from 'react'
import MobileBackButton from '@platform/mobile/MobileBackButton'
import { useUser } from './providers/useUser'

/**
 * Issue #42: the app-layer slice of the Android back policy. Keeping `useUser()` here lets the
 * platform component stay free of `app/` and `features/` imports.
 */
const MobileBackButtonMount: React.FC = () => {
  const { isAuthenticated } = useUser()
  return <MobileBackButton isAuthenticated={isAuthenticated} />
}

export default MobileBackButtonMount
