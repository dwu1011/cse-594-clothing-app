import { useState, useEffect } from 'react'

export interface HistoryEntry {
  id: string
  resultUrl: string
  productName: string
  clothImageBase64: string
  timestamp: number
}

interface HistoryPanelProps {
  onSelectResult: (entry: HistoryEntry) => void
}

export function HistoryPanel({ onSelectResult }: HistoryPanelProps) {
  const [history, setHistory] = useState<HistoryEntry[]>([])

  useEffect(() => {
    chrome.storage.local.get('tryonHistory', (result) => {
      if (result.tryonHistory) setHistory(result.tryonHistory as HistoryEntry[])
    })

    const listener = (changes: Record<string, chrome.storage.StorageChange>) => {
      if (changes.tryonHistory?.newValue) {
        setHistory(changes.tryonHistory.newValue as HistoryEntry[])
      }
    }
    chrome.storage.local.onChanged.addListener(listener)
    return () => chrome.storage.local.onChanged.removeListener(listener)
  }, [])

  if (history.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-64 text-gray-400 gap-2">
        <svg xmlns="http://www.w3.org/2000/svg" className="w-10 h-10" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
        </svg>
        <p className="text-sm">No try-ons yet</p>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3 p-4">
      <p className="text-xs text-gray-400">Recent try-ons</p>
      <div className="grid grid-cols-3 gap-2">
        {history.map((entry) => (
          <button
            key={entry.id}
            onClick={() => onSelectResult(entry)}
            className="flex flex-col items-center gap-1 p-2 rounded-xl border border-gray-200 bg-gray-50 hover:border-indigo-300 hover:bg-indigo-50 transition-colors text-left"
          >
            <img
              src={entry.resultUrl}
              alt={entry.productName}
              className="w-full h-20 object-cover rounded-lg"
            />
            <span className="text-[10px] text-gray-500 text-center leading-tight line-clamp-2 w-full">
              {entry.productName}
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}
