import { useState, useEffect } from 'react'
import { WifiOff, RefreshCw, AlertTriangle } from 'lucide-react'
import { SYNC_STATUS_EVENT, getSyncStatus } from '../api/syncQueue'

export default function NetworkStatus() {
  const [online, setOnline] = useState(navigator.onLine)
  const [sync, setSync] = useState(getSyncStatus)

  useEffect(() => {
    const goOnline = () => setOnline(true)
    const goOffline = () => setOnline(false)
    const onSyncStatus = (event) => {
      if (event.detail) setSync(event.detail)
    }
    window.addEventListener('online', goOnline)
    window.addEventListener('offline', goOffline)
    window.addEventListener(SYNC_STATUS_EVENT, onSyncStatus)
    return () => {
      window.removeEventListener('online', goOnline)
      window.removeEventListener('offline', goOffline)
      window.removeEventListener(SYNC_STATUS_EVENT, onSyncStatus)
    }
  }, [])

  const pending = sync.pending || 0
  const failed = sync.failed || 0

  if (!online) {
    return (
      <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[9999] animate-slide-up">
        <div className="flex items-center gap-2 rounded-xl bg-amber-500/90 px-4 py-2.5 text-sm font-semibold text-white shadow-lg backdrop-blur-sm">
          <WifiOff className="h-4 w-4" />
          You are offline — showing cached data
          {pending > 0 && ` · ${pending} change${pending === 1 ? '' : 's'} will sync automatically`}
        </div>
      </div>
    )
  }

  if (sync.syncing || pending > 0 || failed > 0) {
    return (
      <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[9999] animate-slide-up">
        <div
          className={`flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-white shadow-lg backdrop-blur-sm ${
            failed > 0 ? 'bg-red-500/90' : 'bg-sky-600/90'
          }`}
        >
          {failed > 0 ? (
            <AlertTriangle className="h-4 w-4" />
          ) : (
            <RefreshCw className={`h-4 w-4 ${sync.syncing ? 'animate-spin' : ''}`} />
          )}
          {failed > 0
            ? `${failed} change${failed === 1 ? '' : 's'} failed to sync — will retry automatically`
            : pending > 0
              ? `${pending} offline change${pending === 1 ? '' : 's'} pending sync`
              : 'Syncing offline changes…'}
        </div>
      </div>
    )
  }

  return null
}
