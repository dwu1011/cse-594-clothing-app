// MediaPipe Pose for still images (IMAGE mode), used to measure the body in the try-on frame.
// The live camera (GuidedCamera) keeps its own VIDEO-mode instance.
import type { PoseLandmarker } from '@mediapipe/tasks-vision'

export interface PosePoint {
  x: number // pixels in the analysed image
  y: number
  v: number // visibility 0..1
}

let landmarker: Promise<PoseLandmarker> | null = null

function load(): Promise<PoseLandmarker> {
  landmarker ??= (async () => {
    const { FilesetResolver, PoseLandmarker } = await import('@mediapipe/tasks-vision')
    const fileset = await FilesetResolver.forVisionTasks(chrome.runtime.getURL('mediapipe/wasm'))
    const opts = (delegate: 'GPU' | 'CPU') => ({
      baseOptions: { modelAssetPath: chrome.runtime.getURL('mediapipe/pose_landmarker_lite.task'), delegate },
      runningMode: 'IMAGE' as const,
      numPoses: 1,
    })
    try {
      return await PoseLandmarker.createFromOptions(fileset, opts('GPU'))
    } catch {
      return await PoseLandmarker.createFromOptions(fileset, opts('CPU'))
    }
  })()
  landmarker.catch(() => (landmarker = null))
  return landmarker
}

/** 33 BlazePose landmarks in pixel coordinates of `img`, or null if no person was found. */
export async function detectPose(img: Blob): Promise<PosePoint[] | null> {
  const lm = await load()
  const bmp = await createImageBitmap(img, { imageOrientation: 'from-image' })
  try {
    const res = lm.detect(bmp)
    const pts = res.landmarks?.[0]
    if (!pts) return null
    return pts.map((p) => ({ x: p.x * bmp.width, y: p.y * bmp.height, v: p.visibility ?? 1 }))
  } finally {
    bmp.close()
  }
}

export const LM = { nose: 0, mouthL: 9, mouthR: 10, lShoulder: 11, rShoulder: 12, lElbow: 13, rElbow: 14, lWrist: 15, rWrist: 16, lPinky: 17, rPinky: 18, lIndex: 19, rIndex: 20, lThumb: 21, rThumb: 22, lHip: 23, rHip: 24 } as const
