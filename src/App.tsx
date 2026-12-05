import { useState, useEffect } from 'react'
import { Header } from './components/Header'
import { PhotoPanel } from './components/PhotoPanel'
import { ClothingPanel } from './components/ClothingPanel'
import { ResultPanel } from './components/ResultPanel'
import { HistoryPanel, type HistoryEntry } from './components/HistoryPanel'

type Tab = 'tryon' | 'history'

interface PendingClothing {
  base64: string
  productName: string
  url: string
  fashnParams?: { garment_photo_type: string; category: string }
}

function App() {
  const [activeTab, setActiveTab] = useState<Tab>('tryon')
  const [photoBase64, setPhotoBase64] = useState<string | null>(null)
  const [clothing, setClothing] = useState<PendingClothing | null>(null)
  const [tryonState, setTryonState] = useState<'idle' | 'loading' | 'done' | 'error'>('idle')
  const [resultUrl, setResultUrl] = useState<string | null>(null)
  const [tryonError, setTryonError] = useState<string | null>(null)

  // Restore persisted photo on mount
  useEffect(() => {
    chrome.storage.local.get('userPhoto', (result) => {
      if (result.userPhoto) setPhotoBase64(result.userPhoto as string)
    })
  }, [])

  // Persist photo to storage on every change
  const handlePhotoChange = (base64: string) => {
    setPhotoBase64(base64)
    chrome.storage.local.set({ userPhoto: base64 })
  }

  // Load clothing image stored by the background CORS proxy; watch for tryon results
  useEffect(() => {
    chrome.storage.local.get(['pendingClothing', 'tryonResult'], (result) => {
      if (result.pendingClothing) {
        setClothing(result.pendingClothing as PendingClothing)
      }
      if (result.tryonResult) {
        applyTryonResult(result.tryonResult as { url?: string; error?: string })
      }
    })

    const listener = (changes: Record<string, chrome.storage.StorageChange>) => {
      if (changes.pendingClothing?.newValue) {
        setClothing(changes.pendingClothing.newValue as PendingClothing)
        setActiveTab('tryon')
      }
      if (changes.tryonResult?.newValue) {
        applyTryonResult(changes.tryonResult.newValue as { url?: string; error?: string })
      }
    }
    chrome.storage.local.onChanged.addListener(listener)
    return () => chrome.storage.local.onChanged.removeListener(listener)
  }, [])

  function applyTryonResult(result: { url?: string; error?: string }) {
    if (result.url) {
      setResultUrl(result.url)
      setTryonError(null)
      setTryonState('done')
    } else if (result.error) {
      setTryonError(result.error)
      setResultUrl(null)
      setTryonState('error')
    }
  }

  const handleTryOn = () => {
    if (!photoBase64 || !clothing?.base64) return
    chrome.storage.local.remove('tryonResult')
    setTryonState('loading')
    setResultUrl(null)
    setTryonError(null)
    chrome.runtime.sendMessage({
      type: 'RUN_TRYON',
      modelImageBase64: photoBase64,
      clothingImageBase64: clothing.base64,
      productName: clothing.productName,
      fashnParams: clothing.fashnParams,
    })
  }

  const handleHistorySelect = (entry: HistoryEntry) => {
    setResultUrl(entry.resultUrl)
    setClothing({ base64: entry.clothImageBase64, productName: entry.productName, url: '' })
    setTryonState('done')
    setTryonError(null)
    setActiveTab('tryon')
  }

  const handleOpenSettings = () => {
    chrome.runtime.openOptionsPage()
  }

  const canTryOn = photoBase64 !== null && clothing?.base64 != null && tryonState !== 'loading'

  return (
    <div className="w-[400px] min-h-[500px] flex flex-col bg-white font-sans">
      <Header onOpenSettings={handleOpenSettings} />

      {/* Tab bar */}
      <div className="flex border-b border-gray-200">
        <button
          onClick={() => setActiveTab('tryon')}
          className={`flex-1 py-2 text-sm font-medium transition-colors ${
            activeTab === 'tryon'
              ? 'text-indigo-600 border-b-2 border-indigo-600'
              : 'text-gray-500 hover:text-gray-700'
          }`}
        >
          Try On
        </button>
        <button
          onClick={() => setActiveTab('history')}
          className={`flex-1 py-2 text-sm font-medium transition-colors ${
            activeTab === 'history'
              ? 'text-indigo-600 border-b-2 border-indigo-600'
              : 'text-gray-500 hover:text-gray-700'
          }`}
        >
          History
        </button>
      </div>

      {/* Tab content */}
      {activeTab === 'tryon' ? (
        <div className="flex flex-col gap-4 p-4 flex-1">
          <div className="grid grid-cols-2 gap-3">
            <PhotoPanel photoBase64={photoBase64} onPhotoChange={handlePhotoChange} />
            <ClothingPanel imageBase64={clothing?.base64} productName={clothing?.productName} />
          </div>

          <ResultPanel
            resultUrl={resultUrl}
            photoBase64={photoBase64}
            isLoading={tryonState === 'loading'}
            error={tryonError}
          />

          <button
            disabled={!canTryOn}
            onClick={handleTryOn}
            className={`w-full py-2.5 bg-indigo-600 text-white text-sm font-semibold rounded-xl transition-opacity ${
              canTryOn ? 'opacity-100 cursor-pointer hover:bg-indigo-700' : 'opacity-40 cursor-not-allowed'
            }`}
          >
            {tryonState === 'loading' ? 'Generating…' : 'Try On'}
          </button>
        </div>
      ) : (
        <HistoryPanel onSelectResult={handleHistorySelect} />
      )}
    </div>
  )
}

export default App
