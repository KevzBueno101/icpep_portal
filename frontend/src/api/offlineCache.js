// Minimal IndexedDB persistence for offline support.
//
// Two stores:
//   - get-cache:        last-known-good GET responses, namespaced per user
//   - mutation-queue:   failed mutations waiting to be replayed on reconnect
//
// No external dependency — the app only needs these two stores, and a
// hand-rolled wrapper keeps the bundle small.

const DB_NAME = 'icpep-offline'
const DB_VERSION = 1
const GET_STORE = 'get-cache'
const QUEUE_STORE = 'mutation-queue'
const MAX_GET_ENTRIES = 300

const UID_KEY = 'icpep_offline_uid'

let dbPromise = null

function openDB() {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available'))
      return
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(GET_STORE)) {
        const store = db.createObjectStore(GET_STORE, { keyPath: 'key' })
        store.createIndex('cachedAt', 'cachedAt')
      }
      if (!db.objectStoreNames.contains(QUEUE_STORE)) {
        db.createObjectStore(QUEUE_STORE, { keyPath: 'id' })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => {
      dbPromise = null
      reject(req.error)
    }
    req.onblocked = () => {
      dbPromise = null
      reject(new Error('IndexedDB open blocked'))
    }
  })
  return dbPromise
}

// Runs `op(store)` inside a transaction and resolves with the request result
// once the transaction completes.
function run(storeName, mode, op) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, mode)
        const store = tx.objectStore(storeName)
        const req = op(store)
        // The shared connection stays open for the page lifetime — closing
        // it here would break the cached dbPromise for subsequent calls.
        tx.oncomplete = () => resolve(req && 'result' in req ? req.result : undefined)
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'))
      })
  )
}

// ── Offline user id ──────────────────────────────────────────────────────────
// GET responses are cached per user so a shared device never leaks one
// member's data to another. The id is persisted at login and cleared on
// logout (see AuthContext).

export function getOfflineUid() {
  try {
    return localStorage.getItem(UID_KEY)
  } catch {
    return null
  }
}

export function setOfflineUid(id) {
  try {
    if (id == null) localStorage.removeItem(UID_KEY)
    else localStorage.setItem(UID_KEY, String(id))
  } catch {
    // storage unavailable — caching falls back to the 'anon' namespace
  }
}

export function clearOfflineUid() {
  setOfflineUid(null)
}

// ── GET response cache ───────────────────────────────────────────────────────

export async function readCachedGet(key) {
  try {
    const rec = await run(GET_STORE, 'readonly', (store) => store.get(key))
    return rec || null
  } catch {
    return null
  }
}

export async function writeCachedGet(key, data) {
  const db = await openDB()
  await new Promise((resolve, reject) => {
    const tx = db.transaction(GET_STORE, 'readwrite')
    const store = tx.objectStore(GET_STORE)
    store.put({ key, data, cachedAt: Date.now() })

    // Evict oldest entries once we exceed the cap.
    const countReq = store.count()
    countReq.onsuccess = () => {
      const extra = countReq.result - MAX_GET_ENTRIES
      if (extra <= 0) return
      const cursorReq = store.index('cachedAt').openCursor()
      let removed = 0
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result
        if (!cursor || removed >= extra) return
        cursor.delete()
        removed += 1
        cursor.continue()
      }
    }

    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'))
  })
}

export function clearAllCachedGets() {
  return run(GET_STORE, 'readwrite', (store) => store.clear()).catch(() => {})
}

// ── Mutation queue ───────────────────────────────────────────────────────────

export function storeQueueItem(item) {
  return run(QUEUE_STORE, 'readwrite', (store) => store.put(item))
}

export async function listQueueItems() {
  try {
    const items = await run(QUEUE_STORE, 'readonly', (store) => store.getAll())
    return Array.isArray(items)
      ? items.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
      : []
  } catch {
    return []
  }
}

export function deleteQueueItem(id) {
  return run(QUEUE_STORE, 'readwrite', (store) => store.delete(id)).catch(() => {})
}

export function clearMutationQueue() {
  return run(QUEUE_STORE, 'readwrite', (store) => store.clear()).catch(() => {})
}
