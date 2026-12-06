import { isLocalFirstEnabled } from '@lib/localFirstFlag'
import { isLocalOnlyMode } from '@lib/appMode'
import { LOCAL_WORKSPACE_ID } from '@lib/localProfile'
import { exportBackup } from './backupApi'
import { saveExportedFile } from '@platform/desktop/downloadExport'
import { getLocalDb } from '@platform/db/localDbInstance'
import { exportLocalBackup } from '@domain/backup'

/**
 * SEC-48: export the signed-in user's personal data with no active-workspace context.
 *
 * `LegalGate` sits above `WorkspaceProvider` in the tree, so it cannot use `useWorkspace` /
 * `useLocalBackup`. The consent gate is about the individual's own rights anyway, so a personal
 * (workspaceId: null) export is the right scope. Mirrors `BackupRestoreSettings`' JSON export
 * one-for-one otherwise.
 */
export const exportPersonalBackup = async (): Promise<void> => {
    if (isLocalFirstEnabled()) {
        const db = await getLocalDb()
        // Issue #41: a local household's rows all live under the reserved workspace. Scope the
        // export to it so "personal" does not silently drop everything the user entered.
        const workspaceId = isLocalOnlyMode() ? LOCAL_WORKSPACE_ID : null
        const payload = await exportLocalBackup(db, { workspaceId })
        const filename = `kanegrowth-backup-personal-${payload.exportedAt.slice(0, 10)}.json`
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
        await saveExportedFile(blob, filename)
        return
    }
    await exportBackup('json')
}
