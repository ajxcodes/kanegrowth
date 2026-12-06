import { describe, it, expect } from 'vitest'
import {
    CLOUD_DB_FILENAME,
    LOCAL_DB_FILENAME,
    resolveLocalDbFilename,
} from '../localDbFilename'

describe('localDbFilename', () => {
    it('routes local and cloud modes to separate database files', () => {
        expect(resolveLocalDbFilename('local')).toBe('kanegrowth-local.sqlite3')
        expect(resolveLocalDbFilename('cloud')).toBe('kanegrowth.sqlite3')
        expect(LOCAL_DB_FILENAME).not.toBe(CLOUD_DB_FILENAME)
    })
})
