/**
 * Issue #43: a Settings "Lock now" is a window event rather than a context value so the settings
 * panel and the mounted gate stay decoupled (the gate may be rendered above the settings tree).
 */
export const LOCK_REQUEST_EVENT = 'kanegrowth:lock-request'

export const requestManualLock = (): void => {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(LOCK_REQUEST_EVENT))
  }
}
