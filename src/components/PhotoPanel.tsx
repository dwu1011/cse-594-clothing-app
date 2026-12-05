import { useRef, useEffect, useState } from 'react'
import { CameraCapture } from './CameraCapture'

interface PhotoPanelProps {
  photoBase64: string | null
  onPhotoChange: (base64: string) => void
}

export function PhotoPanel({ photoBase64, onPhotoChange }: PhotoPanelProps) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [cameraOpen, setCameraOpen] = useState(false)

  // Draw image onto canvas whenever photoBase64 changes
  useEffect(() => {
    if (!photoBase64 || !canvasRef.current) return
    const canvas = canvasRef.current
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const img = new Image()
    img.onload = () => {
      const { width: cw, height: ch } = canvas
      const scale = Math.min(cw / img.width, ch / img.height)
      const x = (cw - img.width * scale) / 2
      const y = (ch - img.height * scale) / 2
      ctx.clearRect(0, 0, cw, ch)
      ctx.drawImage(img, x, y, img.width * scale, img.height * scale)
    }
    img.src = photoBase64
  }, [photoBase64])

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => onPhotoChange(reader.result as string)
    reader.readAsDataURL(file)
    e.target.value = ''
  }

  const handleCapture = (base64: string) => {
    onPhotoChange(base64)
    setCameraOpen(false)
  }

  return (
    <>
      {cameraOpen && (
        <CameraCapture
          onCapture={handleCapture}
          onCancel={() => setCameraOpen(false)}
        />
      )}

      <div className="flex flex-col gap-2">
        <h2 className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Your Photo</h2>

        <div className="relative bg-gray-50 border-2 border-dashed border-gray-200 rounded-xl overflow-hidden h-44 flex flex-col items-center justify-center">
          {photoBase64 ? (
            <canvas
              ref={canvasRef}
              width={176}
              height={176}
              className="w-full h-full"
            />
          ) : (
            <div className="flex flex-col items-center gap-2 text-gray-400 px-4">
              <svg xmlns="http://www.w3.org/2000/svg" className="w-8 h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
              </svg>
              <p className="text-xs text-center">Upload a photo or use your camera</p>
            </div>
          )}
        </div>

        <div className="flex gap-2">
          <button
            onClick={() => fileInputRef.current?.click()}
            className="flex-1 text-xs px-3 py-1.5 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors"
          >
            {photoBase64 ? 'Change' : 'Upload'}
          </button>
          <button
            onClick={() => setCameraOpen(true)}
            className="flex-1 text-xs px-3 py-1.5 border border-gray-300 text-gray-600 rounded-lg hover:bg-gray-50 transition-colors"
          >
            Camera
          </button>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={handleFileChange}
        />
      </div>
    </>
  )
}
