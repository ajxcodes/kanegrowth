import { describe, expect, it, vi, beforeEach } from 'vitest'
import axiosInstance from '@lib/axiosInstance'
import { API_PATHS } from '@lib/apiPaths'
import { pushOutboxOps } from '../syncApi'
import type { OutboxOp } from '../outbox'

vi.mock('@lib/axiosInstance', () => ({
    default: {
        get: vi.fn(),
        post: vi.fn(),
        put: vi.fn(),
        patch: vi.fn(),
        delete: vi.fn(),
    },
}))

const op: OutboxOp = {
    opId: 'op-actor-1',
    entity: 'transaction:tx-1',
    operation: 'update',
    payload: { _id: 'tx-1', title: 'Groceries' },
    baseUpdatedAt: '2026-11-30T00:00:00.000Z',
    actorId: 'user-1',
    attempts: 0,
    lastError: null,
    enqueuedAt: '2026-11-30T00:00:00.000Z',
    nextAttemptAt: null,
}

describe('syncApi attribution (issue #23)', () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })

    it('sends the outbox actorId on every push op', async () => {
        vi.mocked(axiosInstance.post).mockResolvedValue({
            success: true,
            data: { results: [], checkpoint: '0|' },
        })

        await pushOutboxOps([op], 'ws-1')

        expect(axiosInstance.post).toHaveBeenCalledWith(API_PATHS.SYNC.PUSH, {
            workspaceId: 'ws-1',
            ops: [
                {
                    opId: 'op-actor-1',
                    entity: 'transaction',
                    operation: 'update',
                    baseUpdatedAt: '2026-11-30T00:00:00.000Z',
                    actorId: 'user-1',
                    payload: { _id: 'tx-1', title: 'Groceries' },
                },
            ],
        })
        const body = vi.mocked(axiosInstance.post).mock.calls[0][1] as {
            ops: Array<{ actorId?: string }>
        }
        expect(body.ops[0].actorId).toBe('user-1')
    })
})
