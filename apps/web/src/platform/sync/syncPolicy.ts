import { isLocalFirstEnabled } from '@lib/localFirstFlag'
import { isLocalOnlyMode } from '@lib/appMode'

/**
 * Issue #41 §2.4: one seam for "may this build talk to the sync API right now?". Local-only mode
 * turns the engine and outbox capture off even though the desktop build still enables local-first;
 * the two flags answer different questions (engine build capability vs run-time mode).
 */
export const isSyncEngineEnabled = (): boolean => isLocalFirstEnabled() && !isLocalOnlyMode()

/** Same expression: a local household has no workspace to push to, so it writes no outbox rows. */
export const shouldCaptureOutboxOps = (): boolean => isSyncEngineEnabled()
