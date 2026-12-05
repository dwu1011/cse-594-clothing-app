import { useState, useEffect } from 'react'

interface ResultPanelProps {
  resultUrl: string | null
  photoBase64: string | null
  isLoading: boolean
  error: string | null
}

export function ResultPanel({ resultUrl, photoBase64, isLoading, error }: ResultPanelProps) {
  const [view, setView] = useState<'result' | 'original'>('result')
  const [downloading, setDownloading] = useState(false)

  // Reset to result view whenever a new result arrives
  useEffect(() => {
    if (resultUrl) setView('result')
  }, [resultUrl])

  const handleDownload = async () => {
    if (!resultUrl || downloading) return
    setDownloading(true)
    try {
      const res = await fetch(resultUrl)
      const blob = await res.blob()
      const blobUrl = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = blobUrl
      a.download = `tryon-${Date.now()}.png`
      a.click()
      URL.revokeObjectURL(blobUrl)
    } finally {
      setDownloading(false)
    }
  }

  const displaySrc = view === 'original' ? photoBase64 : resultUrl

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <h2 className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Try-On Result</h2>

        {resultUrl && !isLoading && (
          <div className="flex items-center gap-2">
            {/* Before/after toggle */}
            <div className="flex rounded-lg border border-gray-200 overflow-hidden text-[10px] font-medium">
              <button
                onClick={() => setView('result')}
                className={`px-2 py-0.5 transition-colors ${view === 'result' ? 'bg-indigo-600 text-white' : 'text-gray-500 hover:bg-gray-100'}`}
              >
                Result
              </button>
              <button
                onClick={() => setView('original')}
                className={`px-2 py-0.5 transition-colors ${view === 'original' ? 'bg-indigo-600 text-white' : 'text-gray-500 hover:bg-gray-100'}`}
              >
                Original
              </button>
            </div>

            {/* Download button */}
            <button
              onClick={handleDownload}
              disabled={downloading}
              title="Save as PNG"
              className="text-gray-400 hover:text-indigo-600 disabled:opacity-40 transition-colors"
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
              </svg>
            </button>
          </div>
        )}
      </div>

      <div className="bg-gray-50 border border-gray-200 rounded-xl flex flex-col items-center justify-center h-56 gap-2 overflow-hidden">
        {isLoading ? (
          <>
            <div className="w-8 h-8 border-4 border-indigo-200 border-t-indigo-600 rounded-full animate-spin" />
            <p className="text-xs text-gray-400">Generating try-on…</p>
          </>
        ) : error ? (
          <div className="flex flex-col items-center gap-1 px-4 text-center">
            <svg xmlns="http://www.w3.org/2000/svg" className="w-8 h-8 text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
            </svg>
            <p className="text-xs text-red-500">{error}</p>
          </div>
        ) : displaySrc ? (
          <img src={displaySrc} className="w-full h-full object-contain" alt={view === 'original' ? 'Original photo' : 'Try-on result'} />
        ) : (
          <>
            <svg xmlns="http://www.w3.org/2000/svg" className="w-10 h-10 text-gray-300" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
            </svg>
            <p className="text-xs text-gray-400">Your result will appear here</p>
          </>
        )}
      </div>
    </div>
  )
}
