import { beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('react-hot-toast', () => ({ default: vi.fn() }))

vi.mock('./axios', () => ({
  API_BASE: 'http://api.test/api',
  getAccessToken: vi.fn(() => null),
  refreshSession: vi.fn(),
}))

vi.mock('./offlineCache', () => ({
  storeQueueItem: vi.fn(),
  listQueueItems: vi.fn(),
  deleteQueueItem: vi.fn(),
}))

import { enqueueMutation } from './syncQueue'
import { listQueueItems, storeQueueItem } from './offlineCache'

describe('enqueueMutation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    listQueueItems.mockResolvedValue([])
  })

  test('preserves the supplied client request id', async () => {
    await enqueueMutation({
      method: 'post',
      url: '/members/',
      data: { first_name: 'Test' },
      clientRequestId: 'request-123',
    })

    expect(storeQueueItem).toHaveBeenCalledWith(
      expect.objectContaining({ clientRequestId: 'request-123' })
    )
  })
})
