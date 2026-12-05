// Picks the garment-only product photo (flat-lay / ghost mannequin) instead of the on-model shot.
// Try-on models work much better from a photo of just the garment.
import { detectPose } from './pose'

export interface PickResult {
  url: string
  reason: string
  /** true when no product-only photo exists and a photo of the model is used instead */
  modelPhoto: boolean
}

interface Check {
  person: boolean
  clean: boolean
  /** background uniformity (lower = plainer studio background) */
  sd: number
}

async function check(url: string): Promise<Check | null> {
  try {
    const res = await fetch(url)
    if (!res.ok) return null
    const blob = await res.blob()
    // 1) is there a person? (nose or both shoulders clearly visible)
    const pose = await detectPose(blob)
    const v = (i: number) => (pose ? pose[i].v : 0)
    // any clearly visible head, shoulder pair, elbow/wrist pair, or hip+knee pair means the garment is being worn
    const posePerson =
      !!pose &&
      (v(0) > 0.5 ||
        (v(11) > 0.5 && v(12) > 0.5) ||
        (v(13) > 0.5 && v(15) > 0.5) ||
        (v(14) > 0.5 && v(16) > 0.5) ||
        (v(23) > 0.6 && v(24) > 0.6 && (v(25) > 0.6 || v(26) > 0.6)))
    // 2) one object on a plain background? (uniform border, different centre) — rejects fabric close-ups
    const bmp = await createImageBitmap(blob)
    const c = new OffscreenCanvas(48, 64)
    const ctx = c.getContext('2d')!
    ctx.drawImage(bmp, 0, 0, 48, 64)
    bmp.close()
    const d = ctx.getImageData(0, 0, 48, 64).data
    const px = (x: number, y: number) => {
      const i = (y * 48 + x) * 4
      return [d[i], d[i + 1], d[i + 2]]
    }
    const border: number[][] = []
    for (let x = 0; x < 48; x++) border.push(px(x, 1), px(x, 62))
    for (let y = 0; y < 64; y++) border.push(px(1, y), px(46, y))
    const mean = [0, 1, 2].map((k) => border.reduce((s, p) => s + p[k], 0) / border.length)
    const sd = Math.sqrt(border.reduce((s, p) => s + (p[0] - mean[0]) ** 2 + (p[1] - mean[1]) ** 2 + (p[2] - mean[2]) ** 2, 0) / border.length / 3)
    let diff = 0
    let n = 0
    for (let y = 20; y < 44; y++)
      for (let x = 14; x < 34; x++) {
        const p = px(x, y)
        diff += Math.abs(p[0] - mean[0]) + Math.abs(p[1] - mean[1]) + Math.abs(p[2] - mean[2])
        n++
      }
    const clean = sd < 22 && diff / n > 45
    // visible skin (arms, hands, neck, legs) also means a model — a flat garment photo has none
    let skin = 0
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2]
      if (r > 95 && g > 40 && b > 20 && r > g && r > b && r - g > 15 && Math.max(r, g, b) - Math.min(r, g, b) > 15) skin++
    }
    const skinFrac = skin / (d.length / 4)
    // 4–40 %: limbs/face; above that it's more likely a beige/brown garment filling the frame
    const person = posePerson || (skinFrac > 0.04 && skinFrac < 0.4)
    return { person, clean, sd }
  } catch {
    return null
  }
}

const cache = new Map<string, Promise<PickResult>>()

/** First image (in page order) with no person and a clean background; falls back to the first image. */
export function pickGarmentImage(pageUrl: string, urls: string[]): Promise<PickResult> {
  const key = `${pageUrl}|${urls.length}`
  let p = cache.get(key)
  if (!p) {
    p = (async () => {
      let best: { url: string; sd: number } | null = null
      let noPerson: string | null = null
      const checks = await Promise.all(urls.slice(0, 12).map(check))
      checks.forEach((c, i) => {
        if (!c || c.person) return
        noPerson ??= urls[i]
        // flat-lay / ghost shots usually sit on the plainest background
        if (c.clean && (!best || c.sd < best.sd)) best = { url: urls[i], sd: c.sd }
      })
      const chosen = best as { url: string; sd: number } | null
      if (chosen) return { url: chosen.url, reason: 'garment-only product photo', modelPhoto: false }
      if (noPerson) return { url: noPerson, reason: 'product photo without a model', modelPhoto: false }
      // backup: the page's main photo of the model (the try-on may copy how the model wears it)
      return { url: urls[0], reason: 'no product-only photo on this page — using the model photo', modelPhoto: true }
    })()
    cache.set(key, p)
  }
  return p
}
