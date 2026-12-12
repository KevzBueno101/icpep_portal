// Offline mutation queue.
//
// Mutations that fail with a network-level error (no HTTP response — offline,
// DNS failure, timeout) are stored in IndexedDB and replayed in order when
// connectivity returns. Every queued request carries an X-Client-Request-Id
// header so the backend can dedupe retries (see common.middleware.
// IdempotencyMiddleware).
//
// Only "safe to defer" API prefixes are queued — auth endpoints are excluded
// because login/refresh cannot work without the server anyway.

import axios from 'axios'
import toast from 'react-hot-toast'
import { API_BASE, getAccessToken, refreshSession } from './axios'
import {
  storeQueueItem,
  listQueueItems,
  deleteQueueItem,
} from './offlineCache'
import { CONTENT_UPDATED_EVENT, ALL_RESOURCES } from '../utils/realtime'

export const SYNC_STATUS_EVENT = 'icpep:sync-status'

const MAX_ATTEMPTS = 8
const REQUEST_TIMEOUT = 60000

// API path prefixes whose mutations may be deferred. Everything else
// (notably /auth/) fails fast with the original error.
const QUEUEABLE_PREFIXES = [
  '/members/',
  '/announcements/',
  '/about/',
  '/milestones/',
  '/certificates/',
  '/feedback/',
  '/users/',
  '/audit-logs/',
  '/partnership/',
]

export function shouldQueueMutation(url = '') {
  if (typeof url !== 'string' || !url.startsWith('/')) return false
  if (url.startsWith('/auth/')) return false
  return QUEUEABLE_PREFIXES.some((prefix) => url.startsWith(prefix))
}

export function newIdempotencyKey() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID()
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

const FORMDATA_MARKER = '__icpep_formdata__'

// IndexedDB structured-clones most payloads, but FormData itself is NOT
// cloneable — serialize it to an entries array (File/Blob values inside are
// cloneable) and rebuild it on replay. URLSearchParams and axios header
// objects don't round-trip cleanly either — normalize at enqueue time.
function normalizePayload(data) {
  if (data == null || typeof data === 'string') return data
  if (typeof FormData !== 'undefined' && data instanceof FormData) {
    return {
      [FORMDATA_MARKER]: true,
      entries: Array.from(data.entries()),
    }
  }
  if (typeof Blob !== 'undefined' && data instanceof Blob) return data
  if (typeof URLSearchParams !== 'undefined' && data instanceof URLSearchParams) {
    return Object.fromEntries(data.entries())
  }
  if (typeof ArrayBuffer !== 'undefined' && data instanceof ArrayBuffer) return data
  if (typeof data === 'object') return data
  return String(data)
}

function denormalizePayload(data) {
  if (
    data &&
    typeof data === 'object' &&
    data[FORMDATA_MARKER] &&
    Array.isArray(data.entries)
  ) {
    const fd = new FormData()
    for (const [name, value] of data.entries) {
      fd.append(name, value)
    }
    return fd
  }
  return data
}


function sanitizeHeaders(headers) {
  try {
    // AxiosHeaders supports forEach; plain objects don't.
    const entries =
      headers && typeof headers.forEach === 'function'
        ? Object.fromEntries(headers.entries ? headers.entries() : [])
        : { ...(headers || {}) }
    const out = {}
    for (const [k, v] of Object.entries(entries)) {
      if (k.toLowerCase() === 'content-type' && v) out['Content-Type'] = v
    }
    return out
  } catch {
    return {}
  }
}

export function urlWithParams(url, params) {
  if (!params || typeof params !== 'object') return url
  try {
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) {
      if (Array.isArray(v)) v.forEach((item) => qs.append(k, item))
      else if (v != null) qs.append(k, v)
    }
    const s = qs.toString()
    if (!s) return url
    return `${url}${url.includes('?') ? '&' : '?'}${s}`
  } catch {
    return url
  }
}

// ── Status reporting ─────────────────────────────────────────────────────────

const status = { pending: 0, failed: 0, syncing: false }

async function refreshStatus() {
  try {
    const items = await listQueueItems()
    status.pending = items.filter((i) => !i.failed).length
    status.failed = items.filter((i) => i.failed).length
  } catch {
    // keep last known counts
  }
  status.syncing = flushing
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent(SYNC_STATUS_EVENT, { detail: { ...status } })
    )
  }
}

export function getSyncStatus() {
  return { ...status }
}

// ── Enqueue ──────────────────────────────────────────────────────────────────

export async function enqueueMutation({ method = 'post', url, data = null, headers, clientRequestId }) {
  const item = {
    id: newIdempotencyKey(),
    clientRequestId: clientRequestId || newIdempotencyKey(),
    method: String(method || 'post').toLowerCase(),
    url: String(url || ''),
    data: normalizePayload(data),
    headers: sanitizeHeaders(headers),
    attempts: 0,
    failed: false,
    lastError: null,
    createdAt: Date.now(),
  }
  await storeQueueItem(item)
  toast('You are offline — this will be submitted automatically when you are back online.')
  await refreshStatus()
  return item
}

// ── Replay ───────────────────────────────────────────────────────────────────

let flushing = false

function isNetworkError(err) {
  return !err || !err.response
}

async function replay(item) {
  const headers = { ...(item.headers || {}) }
  const body = denormalizePayload(item.data)
  // For multipart bodies axios must generate the boundary itself — a stale
  // Content-Type without boundary corrupts the upload.
  if (typeof FormData !== 'undefined' && body instanceof FormData) {
    delete headers['Content-Type']
    delete headers['content-type']
  }

  const target =
    typeof item.url === 'string' && item.url.startsWith('http')
      ? item.url
      : `${API_BASE}${item.url}`

  const doRequest = async () => {
    const token = getAccessToken()
    if (token) headers.Authorization = `Bearer ${token}`
    headers['X-Client-Request-Id'] = item.clientRequestId
    return axios.request({
      method: item.method,
      url: target,
      data: body,
      headers,
      timeout: REQUEST_TIMEOUT,
    })
  }

  try {
    return await doRequest()
  } catch (err) {
    // Access tokens live 15 min — a queued item flushed long after login may
    // 401. Try one refresh before giving up on the item.
    if (err.response?.status === 401) {
      await refreshSession()
      return await doRequest()
    }
    throw err
  }
}

// ── Flush ────────────────────────────────────────────────────────────────────

export async function flushQueue() {
  if (flushing) return { flushed: 0 }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    await refreshStatus()
    return { flushed: 0 }
  }

  flushing = true
  await refreshStatus()
  let succeeded = 0

  try {
    const items = (await listQueueItems()).filter((i) => !i.failed)
    for (const item of items) {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) break
      try {
        await replay(item)
        await deleteQueueItem(item.id)
        succeeded += 1
      } catch (err) {
        // Still offline (or the server is unreachable): stop — remaining
        // items keep their place for the next flush.
        if (isNetworkError(err)) break
        // 409 = backend reports an identical request already in flight
        // (e.g. another tab). Leave the item untouched and retry later.
        if (err.response?.status === 409) break
        const attempts = (item.attempts || 0) + 1
        const updated = {
          ...item,
          attempts,
          lastError: String(err?.message || err).slice(0, 300),
          failed: attempts >= MAX_ATTEMPTS,
        }
        await storeQueueItem(updated)
      }
    }

    if (succeeded > 0 && typeof window !== 'undefined') {
      // Let every data hook refetch so the UI reflects the synced writes.
      window.dispatchEvent(
        new CustomEvent(CONTENT_UPDATED_EVENT, { detail: { resources: ALL_RESOURCES } })
      )
    }
  } finally {
    flushing = false
    await refreshStatus()
  }

  return { flushed: succeeded }
}

// ── Lifecycle ────────────────────────────────────────────────────────────────

let initialized = false

export function initSyncQueue() {
  if (initialized || typeof window === 'undefined') return
  initialized = true

  window.addEventListener('online', () => {
    flushQueue()
  })
  window.addEventListener('offline', () => {
    refreshStatus()
  })

  // Catch up on anything left over from a previous session.
  if (typeof navigator === 'undefined' || navigator.onLine !== false) {
    flushQueue()
  }
  refreshStatus()
}
