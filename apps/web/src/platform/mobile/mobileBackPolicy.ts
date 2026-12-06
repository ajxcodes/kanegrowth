/**
 * Issue #42: pure Android hardware-back policy. Android registers `onBackButtonPress`, which takes
 * over the webview's default history behaviour, so every case must be explicit and must never strand
 * the user on an entry screen or push a locked shell into content.
 *
 * The policy is pure and platform-local: the component applies it with the router hooks and the
 * `exit` command, while tests exercise the table without a DOM.
 */

export type MobileBackAction =
  | { type: 'exit' }
  | { type: 'history-back' }
  | { type: 'navigate'; to: string }

/** Screens that begin a flow: back should leave the app rather than walk into a stale history. */
const ENTRY_PATHS = new Set([
  '/',
  '/login',
  '/signup',
  '/forgot-password',
  '/reset-password',
  '/verify-email',
])

export interface MobileBackInput {
  pathname: string
  canGoBack: boolean
  isAuthenticated: boolean
}

export const resolveMobileBackAction = ({
  pathname,
  canGoBack,
  isAuthenticated,
}: MobileBackInput): MobileBackAction => {
  if (ENTRY_PATHS.has(pathname)) return { type: 'exit' }
  if (canGoBack) return { type: 'history-back' }
  if (pathname === '/dashboard') return { type: 'exit' }
  return { type: 'navigate', to: isAuthenticated ? '/dashboard' : '/' }
}
