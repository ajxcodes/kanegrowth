import { setAppMode } from '@lib/appMode'
import { reloadApp } from '@lib/appReload'

/**
 * Issue #41 §2.1/§2.7: the three explicit mode transitions. Each persists the choice and reloads -
 * `bootstrapLocalDb` picks the database file from the mode before React mounts, so hot-swapping
 * state would leave the app pointing at the previous store.
 */
export const POST_MODE_PATH_KEY = 'kanegrowth_post_mode_path'

const storePostModePath = (next: string | null | undefined): void => {
    if (!next) return
    try {
        sessionStorage.setItem(POST_MODE_PATH_KEY, next)
    } catch {
        // Storage-disabled: the caller still reloads, it just lands on the root instead.
    }
}

export const chooseLocalOnly = (): void => {
    setAppMode('local')
    reloadApp()
}

export const chooseSignIn = (options?: { next?: string }): void => {
    storePostModePath(options?.next)
    setAppMode('cloud')
    reloadApp()
}

export const switchToLocalOnly = (): void => {
    setAppMode('local')
    reloadApp()
}
