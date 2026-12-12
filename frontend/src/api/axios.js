import axios from 'axios'
import {
  enqueueMutation,
  shouldQueueMutation,
  newIdempotencyKey,
  urlWithParams,
} from './syncQueue'
import { readCachedGet, writeCachedGet, getOfflineUid } from './offlineCache'

export const API_BASE = import.meta.env.VITE_API_URL || 'http://127.0.0.1:8000/api'

// Render's free tier spins down when idle and can take ~50s to wake up, so a
// 15s timeout turned cold starts into "Network Error" failures.
const REQUEST_TIMEOUT = 60000

function isIdempotent(config) {
  return ['get', 'head', 'options'].includes((config?.method || 'get').toLowerCase())
}

function isImmediateNetworkFailure(error) {
  // Only retry failures that come back right away (502/503 from the edge,
  // proxy/network hiccups). Timeouts already waited the full REQUEST_TIMEOUT.
  if (error.response || error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
    return false
  }
  return (
    error.code === 'ERR_NETWORK' ||
    error.message === 'Network Error' ||
    error.message?.includes('timeout')
  )
}

// One retry for safe requests so a transient upstream error (e.g. Cloudflare
// returning a 502 while Render restarts) doesn't blank out the landing page.
function addNetworkRetry(client) {
  client.interceptors.response.use(
    (response) => response,
    async (error) => {
      const original = error.config
      if (
        original &&
        !original._networkRetry &&
        isIdempotent(original) &&
        isImmediateNetworkFailure(error)
      ) {
        original._networkRetry = true
        await new Promise((resolve) => setTimeout(resolve, 1500))
        return client(original)
      }
      return Promise.reject(error)
    }
  )
}

// ─── Token key constants ──────────────────────────────────────────────────────
// Use separate keys so admin and member sessions never overwrite each other.
export const MEMBER_ACCESS_KEY = 'member_access_token'
export const MEMBER_REFRESH_KEY = 'member_refresh_token'
export const ADMIN_ACCESS_KEY = 'admin_access_token'
export const ADMIN_REFRESH_KEY = 'admin_refresh_token'

export const getAccessToken = () =>
  localStorage.getItem(ADMIN_ACCESS_KEY) ||
  localStorage.getItem(MEMBER_ACCESS_KEY) ||
  null

export const getRefreshToken = () =>
  localStorage.getItem(ADMIN_REFRESH_KEY) ||
  localStorage.getItem(MEMBER_REFRESH_KEY) ||
  null

const GET_METHODS = ['get', 'head', 'options']

function isGet(config) {
  return GET_METHODS.includes((config?.method || 'get').toLowerCase())
}

// Stable cache key for a GET: url + serialized query params.
function cacheKeyFor(config) {
  let key = config.url || ''
  if (config.params && typeof config.params === 'object') {
    try {
      const qs = new URLSearchParams()
      for (const [k, v] of Object.entries(config.params)) {
        if (Array.isArray(v)) v.forEach((item) => qs.append(k, item))
        else if (v != null) qs.append(k, v)
      }
      const s = qs.toString()
      if (s) key += `?${s}`
    } catch {
      // fall through with the bare url
    }
  }
  return key
}

// 'u' → per-user namespace (member/admin sessions), 'pub' → shared public data.
function cacheNamespace(kind) {
  return kind === 'pub' ? 'pub' : `u:${getOfflineUid() || 'anon'}`
}

function offlineGetResponse(config, cached) {
  return {
    data: cached.data,
    status: 200,
    statusText: 'Offline',
    headers: {},
    config,
    __offline: true,
    __cachedAt: cached.cachedAt,
  }
}

function queuedMutationResponse(config, item) {
  return {
    data: {
      detail: 'Saved offline — will sync when you are back online.',
      queued: true,
    },
    status: 202,
    statusText: 'Queued',
    headers: {},
    config,
    __queued: true,
    queueId: item.id,
  }
}

// Serves the last-known-good GET response when the network is unreachable,
// and write-through caches successful GETs. Real HTTP errors (4xx/5xx) are
// never masked by the cache.
function addOfflineGetCache(client, kind) {
  client.interceptors.response.use(
    (response) => {
      const cfg = response.config
      if (
        cfg &&
        isGet(cfg) &&
        response.status === 200 &&
        !cfg.skipOfflineCache
      ) {
        writeCachedGet(
          `${cacheNamespace(kind)}:${cacheKeyFor(cfg)}`,
          response.data
        ).catch(() => {})
      }
      return response
    },
    async (error) => {
      const cfg = error.config
      if (!cfg || cfg.skipOfflineCache) return Promise.reject(error)
      // Only network-level failures (no HTTP response at all) may fall back
      // to the cache — a real 4xx/5xx must surface to the caller.
      if (error.response || !isGet(cfg)) return Promise.reject(error)
      const cached = await readCachedGet(
        `${cacheNamespace(kind)}:${cacheKeyFor(cfg)}`
      )
      if (cached) return offlineGetResponse(cfg, cached)
      return Promise.reject(error)
    }
  )
}

// Queues allowlisted mutations that fail without an HTTP response, then
// returns a synthetic "queued" response so callers can show pending-sync UI.
function addOfflineMutationQueue(client) {
  client.interceptors.response.use(
    (response) => response,
    async (error) => {
      const cfg = error.config
      if (!cfg || error.response || cfg.skipOfflineQueue) {
        return Promise.reject(error)
      }
      if (isGet(cfg) || !shouldQueueMutation(cfg.url)) {
        return Promise.reject(error)
      }
      try {
        const item = await enqueueMutation({
          method: cfg.method,
          url: urlWithParams(cfg.url, cfg.params),
          data: cfg.data,
          headers: cfg.headers,
          clientRequestId: cfg.__clientRequestId,
        })
        return queuedMutationResponse(cfg, item)
      } catch {
        return Promise.reject(error)
      }
    }
  )
}

const api = axios.create({
  baseURL: API_BASE,
  timeout: REQUEST_TIMEOUT,
})

function stampIdempotencyKey(config) {
  const method = (config.method || 'get').toLowerCase()
  if (!GET_METHODS.includes(method) && shouldQueueMutation(config.url)) {
    config.headers['X-Client-Request-Id'] =
      config.__clientRequestId || (config.__clientRequestId = newIdempotencyKey())
  }
  return config
}

api.interceptors.request.use((config) => {
  const token = getAccessToken()
  if (token) config.headers.Authorization = `Bearer ${token}`
  // Stamp queueable mutations with an idempotency key up front: if this
  // attempt times out but the server actually processed it, the queued
  // replay (and the backend) can dedupe on the same key.
  return stampIdempotencyKey(config)
})

addNetworkRetry(api)
addOfflineGetCache(api, 'u')
addOfflineMutationQueue(api)

// Shared in-flight refresh so concurrent 401s (e.g. dashboard parallel fetches)
// reuse ONE refresh call instead of each posting the same refresh token — the
// first rotation succeeds, the duplicate calls would get a blacklisted token
// and force an unwanted logout.
let refreshPromise = null

export function refreshSession() {
  if (!refreshPromise) {
    refreshPromise = (async () => {
      const refresh = getRefreshToken()
      if (!refresh) throw new Error('No refresh token available')

      // Use the same timeout as the clients: a bare axios call has no timeout
      // by default and could leave AuthContext stuck on `loading` forever.
      const res = await axios.post(
        `${API_BASE}/auth/refresh/`,
        { refresh },
        { timeout: REQUEST_TIMEOUT }
      )

      // SimpleJWT rotates the refresh token on every call, so persist the NEW
      // pair. Which bucket (admin vs member) owns it is decided by the refresh
      // token we actually used, so stale keys from the other session are never
      // overwritten.
      const isAdminBucket = refresh === localStorage.getItem(ADMIN_REFRESH_KEY)

      if (isAdminBucket) {
        localStorage.setItem(ADMIN_ACCESS_KEY, res.data.access)
        localStorage.setItem(ADMIN_REFRESH_KEY, res.data.refresh)
      } else {
        localStorage.setItem(MEMBER_ACCESS_KEY, res.data.access)
        localStorage.setItem(MEMBER_REFRESH_KEY, res.data.refresh)
      }

      return res.data
    })()
    // Silence the rejection on this bookkeeping chain; the original promise is
    // still returned to (and rejected for) the real callers below.
    refreshPromise
      .finally(() => {
        refreshPromise = null
      })
      .catch(() => {})
  }
  return refreshPromise
}

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const original = error.config

    const status = error.response?.status

    if (
      status === 401 &&
      original &&
      !original._retry
    ) {
      original._retry = true
      const refresh = getRefreshToken()

      if (refresh) {
        try {
          const res = await refreshSession()

          original.headers.Authorization = `Bearer ${res.access}`
          return api(original)
        } catch {
          // Refresh failed; fall through and clear the stale session below.
        }
      }

      localStorage.removeItem(MEMBER_ACCESS_KEY)
      localStorage.removeItem(MEMBER_REFRESH_KEY)
      localStorage.removeItem(ADMIN_ACCESS_KEY)
      localStorage.removeItem(ADMIN_REFRESH_KEY)

      if (!window.location.pathname.includes('/login')) {
        const isAdminPath = window.location.pathname.startsWith('/admin')
        window.location.href = isAdminPath
          ? '/admin-portal/login'
          : '/login'
      }
    }

    return Promise.reject(error)
  }
)

// Render free tier sleeps after ~15 min idle (~50s cold start). Firing a
// best-effort ping when a page loads wakes the service while the user is
// still typing, so the real request usually lands on a warm backend.
export const warmupApi = () => {
  const origin = API_BASE.replace(/\/api\/?$/, '')
  fetch(`${origin}/`, { mode: 'no-cors' }).catch(() => {})
}

export const publicApi = axios.create({
  baseURL: API_BASE,
  timeout: REQUEST_TIMEOUT,
})

publicApi.interceptors.request.use(stampIdempotencyKey)

addNetworkRetry(publicApi)
addOfflineGetCache(publicApi, 'pub')
addOfflineMutationQueue(publicApi)

export default api

