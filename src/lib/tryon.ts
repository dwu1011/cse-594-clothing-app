// Virtual try-on through public Hugging Face Spaces (Gradio REST API).
// Runs in the side panel page: MV3 service workers can be stopped mid-request,
// while the panel lives exactly as long as the user is looking at it.
//
//   POST {prefix}/upload               → server-side file paths
//   POST {prefix}/call/{api}           → { event_id }
//   GET  {prefix}/call/{api}/{id}      → server-sent events ending in `complete` or `error`
// Gradio 5 Spaces use prefix "/gradio_api" (read from /config), Gradio 4 uses "".
// The HF token is sent on every request so ZeroGPU charges the user's (PRO) quota.

import type { Category } from './types'

export interface TryonInput {
  personDataUrl: string
  garmentDataUrl: string
  category: Category
  description: string
  token: string
  /** optional 768×1024 garment-area mask (white = repaint); IDM-VTON only */
  mask?: Mask
  signal?: AbortSignal
  onStatus?: (status: string) => void
}

/** Binary mask in the model's 768×1024 frame (1 = garment area). */
export interface Mask {
  w: number
  h: number
  data: Uint8Array
}

export interface TryonResult {
  /** JPEG data URL, cropped back to the original photo framing */
  image: string
  /** full 768×1024 model output (for client-side size warps) */
  padded: Blob
  /** garment area the model used, if it could be recovered */
  mask: Mask | null
  box: Box
}

interface Backend {
  space: string
  api: string
  /** builds the positional `data` array */
  data: (person: object, garment: object, input: TryonInput, maskFile: object | null) => unknown[]
  /** turns the model's second output into a mask */
  maskFrom: 'idm-gray' | 'leffa-mask'
}

const file = (path: string) => ({ path, meta: { _type: 'gradio.FileData' } })

const IDM_VTON: Backend = {
  space: 'yisol/IDM-VTON',
  api: 'tryon',
  data: (person, garment, input, maskFile) => [
    { background: person, layers: maskFile ? [maskFile] : [], composite: null }, // person (+ drawn mask layer)
    garment,
    input.description || 'a garment',
    !maskFile, // auto-generate mask unless we pass one
    false, // no auto-crop: person image is already padded to 3:4
    30, // denoising steps
    42, // seed
  ],
  maskFrom: 'idm-gray',
}

const LEFFA: Backend = {
  space: 'franciszzj/Leffa',
  api: 'leffa_predict_vt',
  data: (person, garment, input) => [
    person,
    garment,
    false, // accelerate reference UNet
    30, // steps
    2.5, // guidance scale
    42, // seed
    'dress_code', // model type (supports lower body + dresses)
    input.category === 'one-pieces' ? 'dresses' : 'lower_body',
    false, // repaint
  ],
  maskFrom: 'leffa-mask',
}

export function backendFor(category: Category): Backend {
  return category === 'bottoms' || category === 'one-pieces' ? LEFFA : IDM_VTON
}

export function supportsMask(category: Category): boolean {
  return backendFor(category) === IDM_VTON
}

function spaceBaseUrl(space: string): string {
  return `https://${space.toLowerCase().replace(/[/_.]/g, '-')}.hf.space`
}

interface SpaceInfo {
  prefix: string
  fnIndex: Map<string, number>
}
const infoCache = new Map<string, SpaceInfo>()

async function spaceInfo(base: string, auth: Record<string, string>, signal?: AbortSignal): Promise<SpaceInfo> {
  const hit = infoCache.get(base)
  if (hit) return hit
  const res = await fetch(`${base}/config`, { headers: auth, signal })
  if (!res.ok) throw new Error(`The try-on service is unavailable right now (${res.status}). It may be restarting — try again in a minute.`)
  const cfg = (await res.json()) as { api_prefix?: string; dependencies: { api_name?: string; id?: number }[] }
  const fnIndex = new Map<string, number>()
  cfg.dependencies.forEach((d, i) => d.api_name && fnIndex.set(d.api_name, d.id ?? i))
  const info = { prefix: cfg.api_prefix ?? '', fnIndex }
  infoCache.set(base, info)
  return info
}

/** Runs one try-on. Returns the cropped preview plus the padded output and mask for size warps. */
export async function runTryon(input: TryonInput): Promise<TryonResult> {
  const backend = backendFor(input.category)
  const base = spaceBaseUrl(backend.space)
  const auth: Record<string, string> = input.token ? { Authorization: `Bearer ${input.token}` } : {}
  const { signal, onStatus } = input

  onStatus?.('Connecting to the try-on model…')
  const info = await spaceInfo(base, auth, signal)
  const api = `${base}${info.prefix}`
  const fn = info.fnIndex.get(backend.api)
  if (fn == null) throw new Error('The try-on model changed its interface; Spotlight needs an update.')

  onStatus?.('Uploading your photo…')
  const person = await padToPortrait(dataUrlToBlob(input.personDataUrl))
  const garment = await normalizeImage(dataUrlToBlob(input.garmentDataUrl))
  const blobs = [person.blob, garment]
  if (input.mask && backend === IDM_VTON) blobs.push(await maskToPng(input.mask))
  const [personPath, garmentPath, maskPath] = await uploadFiles(api, auth, blobs, signal)

  const session = Math.random().toString(36).slice(2)
  const join = await fetch(`${api}/queue/join`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      data: backend.data(file(personPath), file(garmentPath), input, maskPath ? file(maskPath) : null),
      fn_index: fn,
      session_hash: session,
      event_data: null,
      trigger_id: null,
    }),
    signal,
  })
  if (!join.ok) throw new Error(`The try-on service rejected the request (${join.status}).`)

  onStatus?.('Waiting for a free GPU…')
  const output = await waitForResult(`${api}/queue/data?session_hash=${session}`, auth, signal, onStatus)
  const urlOf = (o: unknown) => {
    const f = o as { url?: string; path?: string } | null
    return f?.url ?? (f?.path ? `${api}/file=${f.path}` : null)
  }
  const fileUrl = urlOf(output[0])
  if (!fileUrl) throw new Error('The try-on model finished but returned no image.')

  onStatus?.('Finishing up…')
  const get = async (u: string) => {
    const res = await fetch(u, { headers: auth, signal })
    if (!res.ok) throw new Error(`Could not download the preview (${res.status}).`)
    return res.blob()
  }
  const padded = await toModelFrame(await get(fileUrl))
  let modelMask: Mask | null = null
  const maskUrl = urlOf(output[1])
  if (maskUrl) {
    try {
      modelMask = await maskFromImage(await get(maskUrl), backend.maskFrom)
    } catch (e) {
      console.warn('[Spotlight] could not read model mask', e)
    }
  }
  // what the model actually repainted: pixels that differ from the photo we sent
  const changed = await diffMask(person.blob, padded)
  // IDM's grey mask is precise (used to re-render bigger sizes); for warping, union with the changed pixels
  // prefer the model's own (smooth) mask; fall back to what changed
  const mask = modelMask ?? changed
  console.info('[Spotlight] try-on done', {
    backend: backend.space,
    modelMaskPx: count(modelMask),
    changedPx: count(changed),
    maskPx: count(mask),
  })
  return { image: await blobToDataUrl(await cropToBox(padded, person.box)), padded, mask, box: person.box }
}

// ─── prompt-based fit edit (FLUX.1 Kontext) ──────────────────────────────────
// Try-on models only know how to make a garment fit. To show "too big" / "too small" honestly,
// the try-on result is passed to an instruction-following image editor with a prompt built from
// the size guide (see fit.fitPrompt).

export type FitEditor = 'flux-kontext'

const EDITORS: Record<FitEditor, { space: string; api: string; data: (image: object, prompt: string, guidance?: number) => unknown[] }> = {
  'flux-kontext': {
    space: 'black-forest-labs/FLUX.1-Kontext-Dev',
    api: 'infer',
    // image, prompt, seed, randomize seed, guidance scale, steps
    data: (image, prompt, guidance = 2.5) => [image, prompt, 42, false, guidance, 28],
  },
}

export interface FitEditInput {
  imageDataUrl: string
  prompt: string
  editor: FitEditor
  token: string
  signal?: AbortSignal
  onStatus?: (status: string) => void
  /** prompt adherence (FLUX.1 Kontext guidance scale, default 2.5); higher = bigger changes */
  guidance?: number
  /** progress wording while the editor runs (default: "Adjusting the fit for this size…") */
  workingLabel?: string
}

/** Returns a JPEG data URL with the same size as the input image. */
export async function runFitEdit(input: FitEditInput): Promise<string> {
  const ed = EDITORS[input.editor]
  const base = spaceBaseUrl(ed.space)
  const auth: Record<string, string> = input.token ? { Authorization: `Bearer ${input.token}` } : {}
  const { signal, onStatus } = input

  onStatus?.('Connecting to the fit editor…')
  const info = await spaceInfo(base, auth, signal)
  const api = `${base}${info.prefix}`
  const fn = info.fnIndex.get(ed.api)
  if (fn == null) throw new Error('The fit editor changed its interface; Spotlight needs an update.')

  const src = dataUrlToBlob(input.imageDataUrl)
  const srcBmp = await createImageBitmap(src)
  const [w, h] = [srcBmp.width, srcBmp.height]
  srcBmp.close()
  const [path] = await uploadFiles(api, auth, [src], signal)

  const session = Math.random().toString(36).slice(2)
  const join = await fetch(`${api}/queue/join`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ data: ed.data(file(path), input.prompt, input.guidance), fn_index: fn, session_hash: session, event_data: null, trigger_id: null }),
    signal,
  })
  if (!join.ok) throw new Error(`The fit editor rejected the request (${join.status}).`)
  onStatus?.('Waiting for a free GPU…')
  const output = await waitForResult(`${api}/queue/data?session_hash=${session}`, auth, signal, (m) =>
    onStatus?.(m.replace('Generating your preview…', input.workingLabel ?? 'Adjusting the fit for this size…')),
  )
  const f = output[0] as { url?: string; path?: string } | null
  const url = f?.url ?? (f?.path ? `${api}/file=${f.path}` : null)
  if (!url) throw new Error('The fit editor finished but returned no image.')
  const res = await fetch(url, { headers: auth, signal })
  if (!res.ok) throw new Error(`Could not download the edited preview (${res.status}).`)

  // the editor may resize (≈1 MP, multiples of 16): scale back to the original framing
  const bmp = await createImageBitmap(await res.blob())
  const c = new OffscreenCanvas(w, h)
  c.getContext('2d')!.drawImage(bmp, 0, 0, w, h)
  bmp.close()
  return blobToDataUrl(await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 }))
}

async function uploadFiles(api: string, auth: Record<string, string>, blobs: Blob[], signal?: AbortSignal): Promise<string[]> {
  const form = new FormData()
  blobs.forEach((blob, i) => form.append('files', blob, `image${i}.${blob.type === 'image/png' ? 'png' : 'jpg'}`))
  const res = await fetch(`${api}/upload`, { method: 'POST', headers: auth, body: form, signal })
  if (!res.ok) throw new Error(`Upload to the try-on service failed (${res.status}).`)
  return (await res.json()) as string[]
}

/** Reads the queue's server-sent events until the job completes. */
async function waitForResult(
  url: string,
  auth: Record<string, string>,
  signal?: AbortSignal,
  onStatus?: (s: string) => void,
): Promise<unknown[]> {
  const res = await fetch(url, { headers: auth, signal })
  if (!res.ok || !res.body) throw new Error(`Lost connection to the try-on service (${res.status}).`)
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += value
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      if (!line.startsWith('data:')) continue
      let msg: { msg?: string; rank?: number; success?: boolean; output?: { data?: unknown[]; error?: string | null }; title?: string; message?: string }
      try {
        msg = JSON.parse(line.slice(5))
      } catch {
        continue
      }
      if (msg.msg === 'estimation' && typeof msg.rank === 'number' && msg.rank > 0) onStatus?.(`Waiting for a free GPU… you’re #${msg.rank + 1} in line`)
      else if (msg.msg === 'process_starts') onStatus?.('Generating your preview…')
      else if (msg.msg === 'process_completed') {
        reader.cancel()
        if (msg.success && msg.output?.data) return msg.output.data
        throw new Error(friendlySpaceError(msg.title || msg.message || msg.output?.error || ''))
      }
    }
  }
  throw new Error('The try-on service closed the connection before returning a result.')
}

function friendlySpaceError(msg: string): string {
  if (/quota/i.test(msg))
    return 'Your Hugging Face GPU time is used up for now (ZeroGPU quota). Make sure your token is saved in Spotlight settings, or try again later.'
  return msg
    ? `Try-on failed: ${msg}`
    : 'The try-on model hit an error (it may be busy or restarting). Try again in a minute.'
}

// ─── masks & size warps (all in the 768×1024 model frame) ─────────────────────
async function toModelFrame(blob: Blob): Promise<Blob> {
  const bmp = await createImageBitmap(blob)
  if (bmp.width === MODEL_W && bmp.height === MODEL_H) {
    bmp.close()
    return blob
  }
  const c = new OffscreenCanvas(MODEL_W, MODEL_H)
  c.getContext('2d')!.drawImage(bmp, 0, 0, MODEL_W, MODEL_H)
  bmp.close()
  return c.convertToBlob({ type: 'image/png' })
}

export async function pixels(blob: Blob): Promise<ImageData> {
  const bmp = await createImageBitmap(blob)
  const c = new OffscreenCanvas(MODEL_W, MODEL_H)
  const ctx = c.getContext('2d')!
  ctx.drawImage(bmp, 0, 0, MODEL_W, MODEL_H)
  bmp.close()
  return ctx.getImageData(0, 0, MODEL_W, MODEL_H)
}

/**
 * IDM-VTON's 2nd output is the person with the garment area painted mid-grey (≈128,128,128);
 * Leffa's 2nd output is a white-on-black mask.
 */
async function maskFromImage(blob: Blob, kind: Backend['maskFrom']): Promise<Mask | null> {
  const img = await pixels(blob)
  const data = new Uint8Array(MODEL_W * MODEL_H)
  let n = 0
  for (let i = 0; i < data.length; i++) {
    const r = img.data[i * 4], g = img.data[i * 4 + 1], b = img.data[i * 4 + 2]
    const on = kind === 'idm-gray'
      ? Math.abs(r - 128) <= 6 && Math.abs(g - 128) <= 6 && Math.abs(b - 128) <= 6
      : r + g + b > 384
    if (on) {
      data[i] = 1
      n++
    }
  }
  return n > 2000 ? cleanMask({ w: MODEL_W, h: MODEL_H, data }) : null
}

/**
 * Removes speckles that happen to match the mask colour (background/clothes that are exactly mid-grey):
 * drops horizontal runs < 6 px and sparse rows, then keeps the tallest block of consecutive rows.
 * Without this, widening the mask turns stray pixels into full-width stripes.
 */
export function cleanMask(mask: Mask): Mask {
  const { w, h } = mask
  const data = new Uint8Array(mask.data)
  const rowOk = new Uint8Array(h)
  for (let y = 0; y < h; y++) {
    const row = y * w
    let count = 0
    let x = 0
    while (x < w) {
      if (!data[row + x]) { x++; continue }
      let r = x
      while (r + 1 < w && data[row + r + 1]) r++
      if (r - x + 1 < 6) for (let k = x; k <= r; k++) data[row + k] = 0
      else count += r - x + 1
      x = r + 1
    }
    rowOk[y] = count >= 20 ? 1 : 0
  }
  // tallest run of good rows (gaps of ≤ 3 rows allowed)
  let best = [0, -1], start = -1, gap = 0
  for (let y = 0; y <= h; y++) {
    if (y < h && rowOk[y]) {
      if (start < 0) start = y
      gap = 0
    } else if (start >= 0) {
      if (y < h && ++gap <= 3) continue
      const end = y - gap
      if (end - start > best[1] - best[0]) best = [start, end]
      start = -1
      gap = 0
    }
  }
  for (let y = 0; y < h; y++) if (y < best[0] || y > best[1] || !rowOk[y]) data.fill(0, y * w, (y + 1) * w)
  return { w, h, data }
}

function count(m: Mask | null): number {
  if (!m) return 0
  let n = 0
  for (let i = 0; i < m.data.length; i++) n += m.data[i]
  return n
}

/** Pixels the model changed (sum of RGB differences > 60), cleaned of JPEG noise. */
async function diffMask(before: Blob, after: Blob): Promise<Mask | null> {
  const [a, b] = await Promise.all([pixels(before), pixels(after)])
  const data = new Uint8Array(MODEL_W * MODEL_H)
  let n = 0
  for (let i = 0; i < data.length; i++) {
    const d = Math.abs(a.data[i * 4] - b.data[i * 4]) + Math.abs(a.data[i * 4 + 1] - b.data[i * 4 + 1]) + Math.abs(a.data[i * 4 + 2] - b.data[i * 4 + 2])
    if (d > 60) {
      data[i] = 1
      n++
    }
  }
  return n > 2000 ? cleanMask({ w: MODEL_W, h: MODEL_H, data }) : null
}

async function maskToPng(mask: Mask): Promise<Blob> {
  const c = new OffscreenCanvas(mask.w, mask.h)
  const ctx = c.getContext('2d')!
  const img = ctx.createImageData(mask.w, mask.h)
  for (let i = 0; i < mask.data.length; i++) {
    const v = mask.data[i] ? 255 : 0
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v
    img.data[i * 4 + 3] = mask.data[i] ? 255 : 0
  }
  ctx.putImageData(img, 0, 0)
  return c.convertToBlob({ type: 'image/png' })
}

function maskBounds(mask: Mask) {
  let top = mask.h, bottom = -1
  for (let y = 0; y < mask.h; y++) {
    const row = y * mask.w
    for (let x = 0; x < mask.w; x++) if (mask.data[row + x]) {
      if (y < top) top = y
      bottom = y
      break
    }
  }
  return { top, bottom }
}

/** Grows the garment area: wider by fx around each row's centre, longer by fy below the top edge. */
export function scaleMask(mask: Mask, fx: number, fy: number): Mask {
  const { w, h } = mask
  const out = new Uint8Array(w * h)
  const { top, bottom } = maskBounds(mask)
  if (bottom < 0) return mask
  const newBottom = Math.min(h - 1, Math.round(top + (bottom - top) * fy))
  for (let y = top; y <= newBottom; y++) {
    const srcY = Math.min(bottom, Math.round(top + (y - top) / fy))
    const row = srcY * w
    let l = -1, r = -1
    for (let x = 0; x < w; x++) if (mask.data[row + x]) { if (l < 0) l = x; r = x }
    if (l < 0) continue
    const c = (l + r) / 2
    const half = ((r - l) / 2) * fx
    const x0 = Math.max(0, Math.floor(c - half)), x1 = Math.min(w - 1, Math.ceil(c + half))
    // keep the original shape and add the widened span around it
    for (let x = 0; x < w; x++) if (mask.data[row + x] || (fx > 1 && x >= x0 && x <= x1)) out[y * w + x] = 1
  }
  return { w, h, data: out }
}

/**
 * Client-side size preview for models without mask input (Leffa): a smooth "liquify" warp.
 * Per row, the garment's outer edges (smoothed over neighbouring rows) are scaled by fx around their centre;
 * the background just outside bends back to normal over a margin, the effect ramps in below the waistband,
 * and pixels are linearly resampled — so nothing is smeared or duplicated.
 */
export async function warpBySize(result: TryonResult, fxRaw: number): Promise<string> {
  if (!result.mask) {
    console.warn('[Spotlight] no garment mask — cannot show size difference')
    return result.image
  }
  const fx = Math.min(1.3, Math.max(0.88, fxRaw))
  if (Math.abs(fx - 1) < 0.02) return result.image
  const W = MODEL_W, H = MODEL_H
  const src = await pixels(result.padded)
  const out = new ImageData(new Uint8ClampedArray(src.data), W, H)
  const m = result.mask.data

  // outer garment edges per row
  const L = new Float32Array(H).fill(-1), R = new Float32Array(H).fill(-1)
  let top = -1, bottom = -1
  for (let y = 0; y < H; y++) {
    let l = -1, r = -1
    for (let x = 0; x < W; x++) if (m[y * W + x]) { if (l < 0) l = x; r = x }
    if (l >= 0 && r - l > 10) {
      L[y] = l
      R[y] = r
      if (top < 0) top = y
      bottom = y
    }
  }
  if (top < 0) return result.image

  // smooth edges over ±12 rows so the outline doesn't jitter
  const SL = new Float32Array(H), SR = new Float32Array(H)
  for (let y = top; y <= bottom; y++) {
    let sl = 0, sr = 0, n = 0
    for (let k = Math.max(top, y - 12); k <= Math.min(bottom, y + 12); k++) if (L[k] >= 0) { sl += L[k]; sr += R[k]; n++ }
    SL[y] = n ? sl / n : L[y]
    SR[y] = n ? sr / n : R[y]
  }

  const RAMP = 70 // rows over which the effect fades in below the garment's top edge
  for (let y = top; y <= bottom; y++) {
    if (L[y] < 0 && (y === top || y === bottom)) continue
    const t = Math.min(1, (y - top) / RAMP)
    const ease = t * t * (3 - 2 * t)
    const f = 1 + (fx - 1) * ease
    const c = (SL[y] + SR[y]) / 2
    const half = (SR[y] - SL[y]) / 2
    const halfOut = half * f
    const margin = Math.max(60, Math.abs(halfOut - half) * 3)
    const row = y * W
    for (let x = 0; x < W; x++) {
      const d = x - c
      const ad = Math.abs(d)
      let sx: number
      if (ad <= halfOut) sx = c + d / f
      else if (ad <= halfOut + margin) {
        // map [halfOut, halfOut+margin] (output) → [half, halfOut+margin] (source)
        const u = (ad - halfOut) / margin
        sx = c + Math.sign(d) * (half + u * (halfOut + margin - half))
      } else continue
      sx = Math.min(W - 1, Math.max(0, sx))
      const x0 = Math.floor(sx), x1 = Math.min(W - 1, x0 + 1), a = sx - x0
      for (let ch = 0; ch < 3; ch++) {
        out.data[(row + x) * 4 + ch] = src.data[(row + x0) * 4 + ch] * (1 - a) + src.data[(row + x1) * 4 + ch] * a
      }
    }
  }
  const canvas = new OffscreenCanvas(W, H)
  canvas.getContext('2d')!.putImageData(out, 0, 0)
  return blobToDataUrl(await cropToBox(await canvas.convertToBlob({ type: 'image/png' }), result.box))
}

const MAX_UPLOAD_SIDE = 1536

/**
 * Re-encodes an image upright and at most MAX_UPLOAD_SIDE px on its long side.
 * Phone photos are often stored sideways with an EXIF orientation tag; browsers honor
 * the tag when displaying, but the Space's Python code ignores it and would see the
 * person lying sideways (breaking pose detection and the garment mask).
 * createImageBitmap applies the EXIF rotation, and re-encoding drops the tag.
 */
export async function normalizeImage(blob: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' })
  const scale = Math.min(1, MAX_UPLOAD_SIDE / Math.max(bitmap.width, bitmap.height))
  const width = Math.round(bitmap.width * scale)
  const height = Math.round(bitmap.height * scale)
  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Could not process image (no 2D canvas)')
  ctx.fillStyle = '#ffffff' // flatten transparent PNGs onto white
  ctx.fillRect(0, 0, width, height)
  ctx.drawImage(bitmap, 0, 0, width, height)
  bitmap.close()
  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 })
}

export const MODEL_W = 768
export const MODEL_H = 1024

export interface Box { x: number; y: number; w: number; h: number }

/**
 * Fits the photo (upright, see normalizeImage) inside a 768×1024 canvas, filling the
 * leftover space with a blurred, zoomed copy so the model doesn't see hard bars.
 * Returns where the photo sits so the result can be cropped back.
 */
export async function padToPortrait(blob: Blob): Promise<{ blob: Blob; box: Box }> {
  const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' })
  const canvas = new OffscreenCanvas(MODEL_W, MODEL_H)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Could not process image (no 2D canvas)')

  // Background: cover-scaled + blurred
  const cover = Math.max(MODEL_W / bitmap.width, MODEL_H / bitmap.height)
  const cw = bitmap.width * cover
  const ch = bitmap.height * cover
  ctx.filter = 'blur(24px)'
  ctx.drawImage(bitmap, (MODEL_W - cw) / 2, (MODEL_H - ch) / 2, cw, ch)
  ctx.filter = 'none'

  // Foreground: the whole photo, contain-scaled
  const fit = Math.min(MODEL_W / bitmap.width, MODEL_H / bitmap.height)
  const box: Box = {
    w: Math.round(bitmap.width * fit),
    h: Math.round(bitmap.height * fit),
    x: 0,
    y: 0,
  }
  box.x = Math.round((MODEL_W - box.w) / 2)
  box.y = Math.round((MODEL_H - box.h) / 2)
  ctx.drawImage(bitmap, box.x, box.y, box.w, box.h)
  bitmap.close()

  return { blob: await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 }), box }
}

/** Cuts the padded area back off the model output (box is in 768×1024 coordinates). */
export async function cropToBox(blob: Blob, box: Box): Promise<Blob> {
  const bitmap = await createImageBitmap(blob)
  const sx = bitmap.width / MODEL_W
  const sy = bitmap.height / MODEL_H
  const w = Math.round(box.w * sx)
  const h = Math.round(box.h * sy)
  const canvas = new OffscreenCanvas(w, h)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Could not process image (no 2D canvas)')
  ctx.drawImage(bitmap, box.x * sx, box.y * sy, box.w * sx, box.h * sy, 0, 0, w, h)
  bitmap.close()
  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 })
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onloadend = () => resolve(reader.result as string)
    reader.onerror = reject
    reader.readAsDataURL(blob)
  })
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const [header, b64] = dataUrl.split(',')
  const mime = /data:([^;]+)/.exec(header)?.[1] ?? 'image/png'
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
  return new Blob([bytes], { type: mime })
}

