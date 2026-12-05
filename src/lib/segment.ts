// MediaPipe multiclass selfie segmenter (IMAGE mode): labels every pixel as background / hair / body-skin /
// face-skin / clothes / others. Used to find the user's own clothes so the try-on area covers all of their top
// (collar, loose sleeves, hem), not just a pose-drawn shape. Model bundled in public/mediapipe/.
import type { ImageSegmenter } from '@mediapipe/tasks-vision'

/** Category indices of selfie_multiclass_256x256 (also read from the model's labels when it has them). */
export const SEG = { background: 0, hair: 1, bodySkin: 2, faceSkin: 3, clothes: 4, others: 5 } as const

export interface Segmentation {
  w: number
  h: number
  /** one category index per pixel, row-major, in the analysed image's pixels */
  labels: Uint8Array
  clothes: number
}

let segmenter: Promise<ImageSegmenter> | null = null

function load(): Promise<ImageSegmenter> {
  segmenter ??= (async () => {
    const { FilesetResolver, ImageSegmenter } = await import('@mediapipe/tasks-vision')
    const fileset = await FilesetResolver.forVisionTasks(chrome.runtime.getURL('mediapipe/wasm'))
    const opts = (delegate: 'GPU' | 'CPU') => ({
      baseOptions: { modelAssetPath: chrome.runtime.getURL('mediapipe/selfie_multiclass_256x256.tflite'), delegate },
      runningMode: 'IMAGE' as const,
      outputCategoryMask: true,
      outputConfidenceMasks: false,
    })
    try {
      return await ImageSegmenter.createFromOptions(fileset, opts('GPU'))
    } catch {
      return await ImageSegmenter.createFromOptions(fileset, opts('CPU'))
    }
  })()
  segmenter.catch(() => (segmenter = null))
  return segmenter
}

/** Per-pixel categories for `img` (EXIF-uprighted), or null if the model gave no mask. */
export async function segmentPerson(img: Blob): Promise<Segmentation | null> {
  const seg = await load()
  const bmp = await createImageBitmap(img, { imageOrientation: 'from-image' })
  try {
    const res = seg.segment(bmp)
    const mask = res.categoryMask
    if (!mask) return null
    try {
      const labels = new Uint8Array(mask.getAsUint8Array()) // copy: the mask's memory is freed on close
      const names = seg.getLabels().map((l) => l.toLowerCase())
      const clothes = names.indexOf('clothes')
      return { w: mask.width, h: mask.height, labels, clothes: clothes >= 0 ? clothes : SEG.clothes }
    } finally {
      mask.close()
    }
  } finally {
    bmp.close()
  }
}
