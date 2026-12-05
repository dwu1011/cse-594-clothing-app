import { StrictMode, useState, useEffect } from 'react'
import { createRoot } from 'react-dom/client'

function Options() {
  const [apiKey, setApiKey] = useState('')
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    chrome.storage.sync.get('fashnApiKey', (result) => {
      if (result.fashnApiKey) setApiKey(result.fashnApiKey as string)
    })
  }, [])

  const handleSave = () => {
    chrome.storage.sync.set({ fashnApiKey: apiKey }, () => {
      setSaved(true)
      setTimeout(() => setSaved(false), 2000)
    })
  }

  return (
    <div style={{ padding: '1.5rem', fontFamily: 'sans-serif', maxWidth: '480px' }}>
      <h1 style={{ marginBottom: '1rem' }}>Drape — Settings</h1>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
        <label htmlFor="apiKey" style={{ fontWeight: 600, fontSize: '0.9rem' }}>
          FASHN API Key
        </label>
        <input
          id="apiKey"
          type="text"
          value={apiKey}
          onChange={(e) => { setApiKey(e.target.value); setSaved(false) }}
          placeholder="fashn_..."
          style={{
            padding: '0.5rem 0.75rem',
            border: '1px solid #d1d5db',
            borderRadius: '6px',
            fontSize: '0.9rem',
          }}
        />
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginTop: '0.25rem' }}>
          <button
            onClick={handleSave}
            style={{
              padding: '0.5rem 1.25rem',
              background: '#4f46e5',
              color: 'white',
              border: 'none',
              borderRadius: '6px',
              cursor: 'pointer',
              fontWeight: 600,
            }}
          >
            Save
          </button>
          {saved && <span style={{ color: '#16a34a', fontSize: '0.875rem' }}>Saved!</span>}
        </div>
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Options />
  </StrictMode>
)
