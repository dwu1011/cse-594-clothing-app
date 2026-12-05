import { useEffect, useRef, useState } from 'react'

interface CameraCaptureProps {
  onCapture: (base64: string) => void
  onCancel: () => void
}

export function CameraCapture({ onCapture, onCancel }: CameraCaptureProps) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [error, setError] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const streamRef = useRef<MediaStream | null>(null)

  useEffect(() => {
    let cancelled = false

    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: 'user' }, audio: false })
      .then((stream) => {
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        streamRef.current = stream
        if (videoRef.current) {
          videoRef.current.srcObject = stream
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return
        const msg = err instanceof Error ? err.message : 'Camera unavailable'
        setError(msg)
      })

    return () => {
      cancelled = true
      streamRef.current?.getTracks().forEach((t) => t.stop())
      streamRef.current = null
    }
  }, [])

  const handleCapture = () => {
    const video = videoRef.current
    if (!video) return

    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    canvas.getContext('2d')!.drawImage(video, 0, 0)

    streamRef.current?.getTracks().forEach((t) => t.stop())
    onCapture(canvas.toDataURL('image/jpeg', 0.92))
  }

  return (
    <div className="fixed inset-0 z-50 bg-black flex flex-col">
      {error ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-3 px-6 text-center">
          <svg xmlns="http://www.w3.org/2000/svg" className="w-10 h-10 text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M15 10l4.553-2.069A1 1 0 0121 8.82v6.36a1 1 0 01-1.447.894L15 14M3 8a2 2 0 012-2h10a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V8z" />
          </svg>
          <p className="text-white text-sm">{error}</p>
          <button
            onClick={onCancel}
            className="mt-2 px-4 py-2 bg-white text-black text-sm rounded-lg"
          >
            Go back
          </button>
        </div>
      ) : (
        <>
          <div className="relative flex-1 overflow-hidden">
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              onCanPlay={() => setReady(true)}
              className="absolute inset-0 w-full h-full object-cover scale-x-[-1]"
            />
            {!ready && (
              <div className="absolute inset-0 flex items-center justify-center">
                <div className="w-6 h-6 border-2 border-white border-t-transparent rounded-full animate-spin" />
              </div>
            )}
          </div>

          <div className="flex items-center justify-between px-6 py-4 bg-black">
            <button
              onClick={onCancel}
              className="text-sm text-gray-300 hover:text-white transition-colors"
            >
              Cancel
            </button>

            <button
              onClick={handleCapture}
              disabled={!ready}
              className="w-14 h-14 rounded-full bg-white disabled:opacity-40 flex items-center justify-center hover:bg-gray-100 transition-colors"
              title="Take photo"
            >
              <div className="w-11 h-11 rounded-full border-2 border-gray-400" />
            </button>

            {/* Spacer to keep shutter button centred */}
            <div className="w-10" />
          </div>
        </>
      )}
    </div>
  )
}
