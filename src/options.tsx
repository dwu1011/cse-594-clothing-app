/* eslint-disable react-refresh/only-export-components -- extension page entry, no HMR boundary */
import { StrictMode, useState, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { DEFAULT_MODEL, NANO_BANANA_MODELS } from './lib/nanoBanana'

const inputStyle = {
  padding: '0.5rem 0.75rem',
  border: '1px solid #d1d5db',
  borderRadius: '6px',
  fontSize: '0.9rem',
}
const labelStyle = { fontWeight: 600, fontSize: '0.9rem', marginTop: '0.5rem' }
const hintStyle = { fontSize: '0.8rem', color: '#6b7280', margin: 0 }

function Options() {
  const [key, setKey] = useState('')
  const [model, setModel] = useState<string>(DEFAULT_MODEL)
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    chrome.storage.sync.get(['geminiKey', 'geminiModel'], (result) => {
      if (result.geminiKey) setKey(result.geminiKey as string)
      if (result.geminiModel) setModel(result.geminiModel as string)
    })
  }, [])

  const handleSave = () => {
    chrome.storage.sync.set({ geminiKey: key.trim(), geminiModel: model }, () => {
      setSaved(true)
      setTimeout(() => setSaved(false), 2000)
    })
  }

  return (
    <div style={{ padding: '1.5rem', fontFamily: 'sans-serif', maxWidth: '480px' }}>
      <h1 style={{ marginBottom: '1rem', fontSize: '1.75rem', fontWeight: 700 }}>Spotlight — Settings</h1>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
        <label htmlFor="geminiKey" style={labelStyle}>
          Gemini API key
        </label>
        <input
          id="geminiKey"
          type="password"
          value={key}
          onChange={(e) => { setKey(e.target.value); setSaved(false) }}
          placeholder="AIza..."
          autoComplete="off"
          style={inputStyle}
        />
        <p style={hintStyle}>
          Create one at aistudio.google.com → Get API key. Try-on images use Nano Banana (Gemini image generation), which is billed per image on
          your Google account.
        </p>

        <label htmlFor="geminiModel" style={labelStyle}>
          Image model
        </label>
        <select id="geminiModel" value={model} onChange={(e) => { setModel(e.target.value); setSaved(false) }} style={inputStyle}>
          {NANO_BANANA_MODELS.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginTop: '0.5rem' }}>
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

// options.html#camera — camera permission helper. Side panels can't show Chrome's permission
// prompt, so the panel opens this tab once; permission is granted for the extension's origin,
// we tell the panel, and close.
function CameraPermissionPage() {
  const [state, setState] = useState<'asking' | 'granted' | 'denied'>('asking')

  useEffect(() => {
    navigator.mediaDevices
      .getUserMedia({ video: true, audio: false })
      .then((stream) => {
        stream.getTracks().forEach((t) => t.stop())
        setState('granted')
        chrome.runtime.sendMessage({ type: 'CAMERA_GRANTED' }).catch(() => {})
        setTimeout(() => window.close(), 1200)
      })
      .catch(() => setState('denied'))
  }, [])

  return (
    <div className="min-h-screen flex items-center justify-center text-center px-6">
      <div className="max-w-sm space-y-2">
        <h1 className="text-xl font-semibold text-slate-800">Spotlight camera access</h1>
        {state === 'asking' && <p className="text-slate-600">Click <b>Allow</b> in Chrome’s prompt to let Spotlight use your camera.</p>}
        {state === 'granted' && <p className="text-emerald-700">Camera allowed — head back to the Spotlight panel. This tab will close.</p>}
        {state === 'denied' && (
          <p className="text-red-700">
            Camera access was blocked. Allow it from the camera icon in the address bar (or chrome://settings/content/camera), then reload this tab.
          </p>
        )}
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {location.hash === '#camera' ? <CameraPermissionPage /> : <Options />}
  </StrictMode>
)
