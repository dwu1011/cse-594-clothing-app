import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

const root = document.getElementById('root')!
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

if (window.self !== window.top) {
  const postHeight = () =>
    window.parent.postMessage({ type: 'DRAPE_HEIGHT', height: root.scrollHeight }, '*')
  new ResizeObserver(postHeight).observe(root)
}
