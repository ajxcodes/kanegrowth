/**
 * Issue #41: app-mode changes always go through this seam. `bootstrapLocalDb` runs before React
 * mounts and picks the database file from the mode, so a full reload is the only correct moment
 * to swap modes. Kept separate from the mode store so tests can mock the reload cheaply.
 */
export const reloadApp = (): void => {
    window.location.reload()
}
