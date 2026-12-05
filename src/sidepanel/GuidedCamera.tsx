// Guided full-body camera (Figma: Camera · Step back / Camera · Hold still).
// MediaPipe pose landmarks decide whether head and feet are inside the visible frame;
// when they are, a 3-second countdown takes the photo hands-free.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { PoseLandmarker } from '@mediapipe/tasks-vision'
import { BodyOutline, Banner, LinkButton, Spinner } from './ui'

export interface CapturedPhoto {
  dataUrl: string
  checks: { fullBody: boolean; facing: boolean; lighting: boolean } | null
}

type Guide = 'starting' | 'no-person' | 'step-back' | 'come-closer' | 'ready' | 'no-pose'
type CamError = { kind: 'prompt' | 'denied' | 'other'; message: string }

const PORTRAIT = 3 / 4

let landmarkerPromise: Promise<PoseLandmarker> | null = null
function loadLandmarker(): Promise<PoseLandmarker> {
  landmarkerPromise ??= (async () => {
    const { FilesetResolver, PoseLandmarker } = await import('@mediapipe/tasks-vision')
    const fileset = await FilesetResolver.forVisionTasks(chrome.runtime.getURL('mediapipe/wasm'))
    const opts = (delegate: 'GPU' | 'CPU') => ({
      baseOptions: { modelAssetPath: chrome.runtime.getURL('mediapipe/pose_landmarker_lite.task'), delegate },
      runningMode: 'VIDEO' as const,
      numPoses: 1,
    })
    try {
      return await PoseLandmarker.createFromOptions(fileset, opts('GPU'))
    } catch {
      return await PoseLandmarker.createFromOptions(fileset, opts('CPU'))
    }
  })()
  landmarkerPromise.catch(() => (landmarkerPromise = null))
  return landmarkerPromise
}

function beep(freq: number, ms = 120) {
  try {
    const ctx = new AudioContext()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.frequency.value = freq
    gain.gain.value = 0.08
    osc.connect(gain).connect(ctx.destination)
    osc.start()
    osc.stop(ctx.currentTime + ms / 1000)
    osc.onended = () => ctx.close()
  } catch {
    // audio not available
  }
}

export function GuidedCamera({ onCapture, onCancel }: { onCapture: (p: CapturedPhoto) => void; onCancel: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const [error, setError] = useState<CamError | null>(null)
  const [guide, setGuide] = useState<Guide>('starting')
  const [count, setCount] = useState<number | null>(null)
  const [attempt, setAttempt] = useState(0)
  const lastChecks = useRef<CapturedPhoto['checks']>(null)
  const bodyCenter = useRef(0.5)

  // ── start camera ──
  useEffect(() => {
    let cancelled = false
    setError(null)
    setGuide('starting')
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: 'user', width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
      .then((stream) => {
        if (cancelled) return stream.getTracks().forEach((t) => t.stop())
        streamRef.current = stream
        if (videoRef.current) videoRef.current.srcObject = stream
      })
      .catch(async (err: unknown) => {
        if (cancelled) return
        const name = err instanceof DOMException ? err.name : ''
        if (name === 'NotAllowedError' || name === 'SecurityError') {
          let state: PermissionState = 'prompt'
          try {
            state = (await navigator.permissions.query({ name: 'camera' as PermissionName })).state
          } catch {
            // permissions API unavailable
          }
          setError(
            state === 'denied'
              ? { kind: 'denied', message: 'Camera access is blocked for Spotlight.' }
              : { kind: 'prompt', message: 'Chrome needs your OK to use the camera. It can only ask in a normal tab, so we’ll open one for a second.' },
          )
        } else if (name === 'NotFoundError') {
          setError({ kind: 'other', message: 'No camera found. You can upload a photo instead.' })
        } else {
          setError({ kind: 'other', message: err instanceof Error ? err.message : 'Camera unavailable' })
        }
      })
    return () => {
      cancelled = true
      streamRef.current?.getTracks().forEach((t) => t.stop())
      streamRef.current = null
    }
  }, [attempt])

  // retry automatically after permission is granted in the helper tab
  useEffect(() => {
    const onMsg = (m: unknown) => {
      if ((m as { type?: string })?.type === 'CAMERA_GRANTED') setAttempt((a) => a + 1)
    }
    chrome.runtime.onMessage.addListener(onMsg)
    return () => chrome.runtime.onMessage.removeListener(onMsg)
  }, [])

  // ── capture: the visible portrait strip, unmirrored ──
  const capture = useCallback(() => {
    const video = videoRef.current
    if (!video || !video.videoWidth) return
    const vw = video.videoWidth
    const vh = video.videoHeight
    const cw = Math.min(vw, Math.round(vh * PORTRAIT))
    const center = guide === 'no-pose' ? 0.5 : bodyCenter.current
    const sx = Math.max(0, Math.min(vw - cw, Math.round(center * vw - cw / 2)))
    const canvas = document.createElement('canvas')
    canvas.width = cw
    canvas.height = vh
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(video, sx, 0, cw, vh, 0, 0, cw, vh)
    // lighting: mean luminance of a downscaled copy
    const small = document.createElement('canvas')
    small.width = 32
    small.height = 42
    const sctx = small.getContext('2d')!
    sctx.drawImage(canvas, 0, 0, 32, 42)
    const px = sctx.getImageData(0, 0, 32, 42).data
    let lum = 0
    for (let i = 0; i < px.length; i += 4) lum += 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]
    lum /= px.length / 4
    const checks = lastChecks.current ? { ...lastChecks.current, lighting: lum > 60 && lum < 210 } : null
    streamRef.current?.getTracks().forEach((t) => t.stop())
    beep(1320, 200)
    onCapture({ dataUrl: canvas.toDataURL('image/jpeg', 0.92), checks })
  }, [guide, onCapture])

  // ── pose loop ──
  useEffect(() => {
    if (error) return
    let raf = 0
    let stopped = false
    let lastRun = 0
    let landmarker: PoseLandmarker | null = null
    loadLandmarker()
      .then((l) => (landmarker = l))
      .catch((e) => {
        console.warn('[Spotlight] pose model unavailable, manual capture only', e)
        setGuide('no-pose')
      })

    const tick = (now: number) => {
      if (stopped) return
      raf = requestAnimationFrame(tick)
      const video = videoRef.current
      if (!landmarker || !video || video.readyState < 2 || now - lastRun < 120) return
      lastRun = now
      const res = landmarker.detectForVideo(video, now)
      const lm = res.landmarks?.[0]
      if (!lm) return setGuide('no-person')
      // visible strip (object-cover crops a landscape video to 3:4 around the centre)
      const stripW = Math.min(1, (video.videoHeight * PORTRAIT) / video.videoWidth)
      const left = 0.5 - stripW / 2
      const right = 0.5 + stripW / 2
      const inFrame = (i: number) => {
        const p = lm[i]
        return (p.visibility ?? 1) > 0.5 && p.x > left + 0.01 && p.x < right - 0.01 && p.y > 0.01 && p.y < 0.985
      }
      const head = inFrame(0)
      const feet = (inFrame(27) || inFrame(29)) && (inFrame(28) || inFrame(30))
      const shoulders = inFrame(11) && inFrame(12)
      bodyCenter.current = (lm[11].x + lm[12].x + lm[23].x + lm[24].x) / 4
      const bodyH = Math.max(lm[29].y, lm[30].y) - lm[0].y
      lastChecks.current = {
        fullBody: head && feet,
        facing: shoulders && Math.abs(lm[11].x - lm[12].x) > 0.04,
        lighting: true,
      }
      if (!head && !feet) setGuide(shoulders ? 'step-back' : 'no-person')
      else if (!feet || !head) setGuide('step-back')
      else if (bodyH < 0.45) setGuide('come-closer')
      else setGuide('ready')
    }
    raf = requestAnimationFrame(tick)
    return () => {
      stopped = true
      cancelAnimationFrame(raf)
    }
  }, [error, attempt])

  // ── countdown while ready ──
  useEffect(() => {
    if (guide !== 'ready') {
      setCount(null)
      return
    }
    setCount(3)
    beep(880)
    let n = 3
    const id = setInterval(() => {
      n -= 1
      if (n <= 0) {
        clearInterval(id)
        capture()
      } else {
        setCount(n)
        beep(880)
      }
    }, 1000)
    return () => clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guide])

  // manual timer (no pose model, or user prefers)
  const [manual, setManual] = useState<number | null>(null)
  useEffect(() => {
    if (manual == null) return
    if (manual <= 0) {
      capture()
      return
    }
    beep(880)
    const id = setTimeout(() => setManual(manual - 1), 1000)
    return () => clearTimeout(id)
  }, [manual, capture])

  if (error) {
    return (
      <div className="space-y-3">
        <h1 className="text-[22px] font-semibold text-slate-800">Camera access</h1>
        <Banner tone={error.kind === 'other' ? 'red' : 'amber'}>{error.message}</Banner>
        {error.kind === 'prompt' && (
          <button
            className="w-full rounded-lg py-2.5 text-white font-semibold"
            style={{ background: '#27496d' }}
            onClick={() => chrome.tabs.create({ url: chrome.runtime.getURL('options.html#camera') })}
          >
            Allow camera access
          </button>
        )}
        {error.kind === 'denied' && (
          <ol className="text-[13px] text-slate-700 list-decimal pl-5 space-y-1">
            <li>Open <code className="text-[12px]">chrome://settings/content/camera</code></li>
            <li>Under “Not allowed”, remove Spotlight</li>
            <li>On a Mac, also check System Settings → Privacy &amp; Security → Camera → Google Chrome</li>
          </ol>
        )}
        <div className="flex gap-4">
          <LinkButton onClick={() => setAttempt((a) => a + 1)}>Try again</LinkButton>
          <LinkButton onClick={onCancel}>Back</LinkButton>
        </div>
      </div>
    )
  }

  const text: Record<Guide, { title: string; sub: string; banner: string; tone: 'amber' | 'green' | 'blue' }> = {
    starting: { title: 'Starting camera…', sub: 'Loading the body guide.', banner: 'One moment…', tone: 'blue' },
    'no-person': { title: 'Stand in front of the camera', sub: 'Put your laptop at about waist height, then step into view.', banner: 'We can’t see you yet', tone: 'amber' },
    'step-back': { title: 'Walk back from your laptop', sub: 'Keep going until your head and feet are both inside the outline.', banner: 'Step back — we can only see part of your body', tone: 'amber' },
    'come-closer': { title: 'Come a little closer', sub: 'You’re fully in frame but quite small.', banner: 'Take a step forward', tone: 'amber' },
    ready: { title: 'You’re in the outline', sub: 'Stay where you are and look at the camera.', banner: `Perfect, hold still. Taking your photo in ${count ?? 3}…`, tone: 'green' },
    'no-pose': { title: 'Take your photo', sub: 'Stand back so your whole body fits in the frame, then use the 3-second timer.', banner: 'Automatic guide unavailable — use the timer', tone: 'blue' },
  }
  const t = text[guide]
  const stroke = guide === 'ready' ? '#22c55e' : guide === 'starting' || guide === 'no-pose' ? '#cbd5e1' : '#f59e0b'

  return (
    <div className="space-y-3">
      <div>
        <h1 className="text-[22px] font-semibold text-slate-800">{t.title}</h1>
        <p className="text-[13px] text-slate-600 mt-1">{t.sub}</p>
      </div>
      <div className="relative rounded-xl overflow-hidden bg-slate-900 mx-auto" style={{ aspectRatio: '3 / 4', maxHeight: '58vh' }}>
        <video ref={videoRef} autoPlay playsInline muted className="absolute inset-0 w-full h-full object-cover -scale-x-100" />
        <span className="absolute top-2 left-2 text-[11px] bg-slate-800/80 text-white rounded-full px-2 py-0.5 flex items-center gap-1">
          <span className="w-1.5 h-1.5 rounded-full bg-red-500" /> Live
        </span>
        <BodyOutline className="absolute inset-x-0 mx-auto top-[3%] h-[94%] pointer-events-none" stroke={stroke} />
        {(count ?? manual) != null && (count ?? manual)! > 0 && (
          <div className="absolute top-3 right-4 text-6xl font-bold text-white drop-shadow-lg">{count ?? manual}</div>
        )}
        {guide === 'starting' && (
          <div className="absolute inset-0 flex items-center justify-center">
            <Spinner className="w-7 h-7" />
          </div>
        )}
      </div>
      <Banner tone={t.tone}>{t.banner}</Banner>
      <div className="flex items-center justify-between">
        <LinkButton onClick={onCancel}>Cancel</LinkButton>
        {guide !== 'ready' && manual == null && (
          <LinkButton onClick={() => setManual(3)}>{guide === 'no-pose' ? 'Start 3-second timer' : 'Take photo anyway (3 s)'}</LinkButton>
        )}
      </div>
    </div>
  )
}
