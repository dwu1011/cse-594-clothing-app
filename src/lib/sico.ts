// SiCo-style size-accurate try-on for tops (docs/size-prototype-sico.md §6).
//
//  A. neutral base   FLUX.1 Kontext replaces the user's top with a plain sleeveless base layer
//  B. regular fit    IDM-VTON (auto mask) puts the product on the neutral base → garment outline
//  C. size mask      grow the garment's torso edges by the size-guide gap (true inches via pose scale);
//                    too-small sizes never shrink inside the body: the hem rides up instead
//  D. generate       IDM-VTON on the neutral base, constrained to the size mask
//  + composite       the user's original photo is pasted back outside the garment area (same face/background
//                    for every size), and the achieved width change is measured against the target.
import {
  MODEL_H,
  MODEL_W,
  blobToDataUrl,
  cleanMask,
  cropToBox,
  dataUrlToBlob,
  padToPortrait,
  pixels,
  runFitEdit,
  runTryon,
  type Box,
  type Mask,
  type TryonResult,
} from './tryon'
import { detectPose, LM, type PosePoint } from './pose'
import type { FitGap } from './fit'

const W = MODEL_W
const H = MODEL_H

export type SicoCategory = 'tops' | 'bottoms'

export interface SicoBase {
  category: SicoCategory
  neutral: string
  /** where the final image takes rendered pixels (old garment area + model area); the original photo elsewhere */
  keep: Mask | null
  regular: TryonResult
  /** regular-fit render composited onto the original photo */
  regularImage: string
  garment: Mask | null
  pose: PosePoint[] | null
  pxPerIn: number | null
  original: ImageData
  neutralPx: ImageData
  box: Box
  /** shown in the debug disclosure */
  debug: { neutral: string }
}

export interface Measure {
  label: string
  inches: number
}

export interface SicoSize {
  image: string
  measured: boolean
  note?: string
  target?: Measure[]
  achieved?: Measure[]
  approximate?: boolean
  debugMask?: string
}

// ─── A + B: per photo & product ───────────────────────────────────────────────
export async function isDark(dataUrl: string): Promise<boolean> {
  const bmp = await createImageBitmap(dataUrlToBlob(dataUrl))
  const c = new OffscreenCanvas(32, 32)
  const ctx = c.getContext('2d')!
  // centre half of the product photo ≈ the garment
  ctx.drawImage(bmp, bmp.width * 0.25, bmp.height * 0.25, bmp.width * 0.5, bmp.height * 0.5, 0, 0, 32, 32)
  bmp.close()
  const d = ctx.getImageData(0, 0, 32, 32).data
  let lum = 0
  for (let i = 0; i < d.length; i += 4) lum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]
  return lum / (d.length / 4) < 100
}

export function neutralPrompt(garmentIsDark: boolean, category: SicoCategory): string {
  const colour = garmentIsDark ? 'light grey' : 'charcoal grey'
  if (category === 'bottoms')
    return (
      `Replace the person's pants with plain, skin-tight ${colour} leggings that closely follow the legs and end at the ankles. ` +
      `Keep the person's face, hair, top, arms, hands, shoes, pose, body shape, the background and the lighting exactly the same.`
    )
  return (
    `Replace the person's top with a plain, sleeveless, skin-tight ${colour} tank top that closely follows the body, like a base layer. ` +
    `Keep the person's face, hair, arms, hands, pants, pose, body shape, the background and the lighting exactly the same.`
  )
}

/** Neutral base (A) only depends on the photo + garment darkness, so it is cached separately by the caller. */
export async function makeNeutral(
  photo: string,
  dark: boolean,
  category: SicoCategory,
  token: string,
  signal?: AbortSignal,
  onStatus?: (s: string) => void,
) {
  return runFitEdit({
    imageDataUrl: photo,
    prompt: neutralPrompt(dark, category),
    editor: 'flux-kontext',
    token,
    signal,
    onStatus,
    workingLabel: `Preparing your photo (swapping your ${category === 'bottoms' ? 'pants for plain leggings' : 'top for a plain base layer'})…`,
  })
}

export async function makeBase(args: {
  category: SicoCategory
  photo: string
  neutral: string
  garment: string
  title: string
  heightIn?: number
  token: string
  signal?: AbortSignal
  onStatus?: (s: string) => void
}): Promise<SicoBase> {
  const { photo, neutral, garment, title, token, signal, onStatus } = args
  const { category } = args
  // tops: IDM-VTON (auto mask); bottoms: Leffa, the lower-body model
  const regular = await runTryon({
    personDataUrl: neutral,
    garmentDataUrl: garment,
    category,
    description: `${title}, regular fit${category === 'tops' ? ', worn untucked over the pants' : ''}`,
    token,
    signal,
    onStatus,
  })
  onStatus?.('Measuring your body in the photo…')
  const [origP, neutP] = await Promise.all([padToPortrait(dataUrlToBlob(photo)), padToPortrait(dataUrlToBlob(neutral))])
  const [original, neutralPx, regularPx] = await Promise.all([pixels(origP.blob), pixels(neutP.blob), pixels(regular.padded)])

  let pose: PosePoint[] | null = null
  try {
    pose = await detectPose(neutP.blob)
  } catch (e) {
    console.warn('[Spotlight] pose detection failed', e)
  }
  const pxPerIn = scaleFromPose(pose, args.heightIn ?? 68)

  // garment outline = where the regular render differs from the neutral base, inside IDM's area, connected to the torso
  let garmentMask: Mask | null = null
  if (regular.mask) {
    const data = new Uint8Array(W * H)
    for (let i = 0; i < data.length; i++) {
      if (!regular.mask.data[i]) continue
      const d =
        Math.abs(regularPx.data[i * 4] - neutralPx.data[i * 4]) +
        Math.abs(regularPx.data[i * 4 + 1] - neutralPx.data[i * 4 + 1]) +
        Math.abs(regularPx.data[i * 4 + 2] - neutralPx.data[i * 4 + 2])
      if (d > 60) data[i] = 1
    }
    const cleaned = cleanMask({ w: W, h: H, data })
    // tops: keep the garment pieces on the torso (both halves of an open shirt), drop stray diffs elsewhere
    garmentMask = category === 'tops' && poseOk(pose) ? keepTorsoComponents(cleaned, pose) : cleaned
  }

  // render pixels wherever the model worked or FLUX changed the old garment; original photo elsewhere
  const changed = diffMask(original, neutralPx)
  const area = regular.mask ? (changed ? union(changed, regular.mask) : regular.mask) : changed
  const keep = area ? dilate(area, 6) : null
  const regularImage = keep ? await composite(regularPx, original, keep, origP.box) : regular.image
  console.info('[Spotlight] sico base', { category, pxPerIn, posePoints: pose?.length ?? 0, garmentPx: count(garmentMask), keepPx: count(keep) })
  return { category, neutral, keep, regular, regularImage, garment: garmentMask, pose, pxPerIn, original, neutralPx, box: origP.box, debug: { neutral } }
}

// ─── C + D: per size ─────────────────────────────────────────────────────────
export function hemFromChest(chestGap: number): number {
  return Math.max(-2, Math.min(4, 0.5 * chestGap))
}

export async function renderSize(
  base: SicoBase,
  gaps: FitGap[],
  args: { garment: string; title: string; words: string; token: string; signal?: AbortSignal; onStatus?: (s: string) => void },
): Promise<SicoSize> {
  const chest = gaps.find((g) => g.area === 'chest')?.inches ?? gaps.find((g) => g.area === 'waist')?.inches ?? 0
  const waist = gaps.find((g) => g.area === 'waist')?.inches ?? chest
  const hemIn = hemFromChest(chest)
  const target: Measure[] = [
    { label: 'chest', inches: chest },
    { label: 'waist', inches: waist },
    { label: 'hem', inches: hemIn },
  ]

  if (Math.abs(chest) < 1 && Math.abs(waist) < 1 && Math.abs(hemIn) < 0.5) {
    return { image: base.regularImage, measured: true, target, note: 'Close to the regular fit — showing the regular image.' }
  }
  const sm = sizeMask(base, chest, waist, hemIn)
  if (!sm) {
    return { image: base.regularImage, measured: false, target, note: 'Couldn’t measure your body in the photo (need shoulders and hips visible), so this shows the regular fit.' }
  }

  args.onStatus?.('Generating this size…')
  const gen = dilate(sm, 4)
  const r = await runTryon({
    personDataUrl: base.neutral,
    garmentDataUrl: args.garment,
    category: 'tops',
    description: `${args.title}, ${args.words}`,
    token: args.token,
    signal: args.signal,
    mask: gen,
    onStatus: args.onStatus,
  })
  const outPx = await pixels(r.padded)
  const keep = dilate(union(base.keep, gen), 4)
  const image = await composite(outPx, base.original, keep, base.box)

  // how much wider did the garment actually get? (front-view width change × π ≈ circumference change)
  const achieved = measureAchieved(base, outPx)
  const approximate =
    !!achieved &&
    ((Math.abs(chest) >= 1 && chest > 0 && achieved.chestIn < 0.5 * chest) || (Math.abs(waist) >= 1 && waist > 0 && achieved.waistIn < 0.5 * waist))
  console.info('[Spotlight] sico size', { target, achieved, approximate, maskPx: count(sm) })
  return {
    image,
    measured: true,
    target,
    achieved: achieved ? [{ label: 'chest', inches: achieved.chestIn }, { label: 'waist', inches: achieved.waistIn }] : undefined,
    approximate,
    debugMask: await maskOverlay(base, gen),
  }
}

// ─── geometry ────────────────────────────────────────────────────────────────
function mid(a: PosePoint, b: PosePoint) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}

function poseOk(pose: PosePoint[] | null): pose is PosePoint[] {
  return !!pose && [LM.lShoulder, LM.rShoulder, LM.lHip, LM.rHip].every((i) => pose[i].v > 0.5)
}

/** Torso length (shoulder line → hip line) is ≈ 0.30 × standing height. */
export function scaleFromPose(pose: PosePoint[] | null, heightIn: number): number | null {
  if (!poseOk(pose)) return null
  const sh = mid(pose[LM.lShoulder], pose[LM.rShoulder])
  const hip = mid(pose[LM.lHip], pose[LM.rHip])
  const torso = hip.y - sh.y
  return torso > 40 ? torso / (0.3 * heightIn) : null
}

/** Grows the garment's torso edges by the size-guide gap; moves the hem. Never trims inside the regular outline. */
export function sizeMask(base: SicoBase, chestGap: number, waistGap: number, hemIn: number): Mask | null {
  const { garment, pose, pxPerIn } = base
  if (!garment || !poseOk(pose) || !pxPerIn) return null
  const sh = mid(pose[LM.lShoulder], pose[LM.rShoulder])
  const hip = mid(pose[LM.lHip], pose[LM.rHip])
  const shoulderW = Math.abs(pose[LM.lShoulder].x - pose[LM.rShoulder].x)
  const chestRow = sh.y + 0.25 * (hip.y - sh.y)
  const cxAt = (y: number) => sh.x + ((hip.x - sh.x) * (y - sh.y)) / Math.max(1, hip.y - sh.y)
  const out = new Uint8Array(garment.data)

  // torso run of each row (the run that contains the centre line, clipped to ±0.8 shoulder widths)
  const runAt = (y: number): [number, number] | null => {
    const cx = Math.round(cxAt(y))
    const row = y * W
    if (cx < 0 || cx >= W) return null
    const lim = 0.8 * shoulderW
    if (!garment.data[row + cx]) return outerRun(garment, y, cx, lim) // open shirt: base layer shows down the middle
    let l = cx
    let r = cx
    while (l > 0 && garment.data[row + l - 1] && cx - (l - 1) <= lim) l--
    while (r < W - 1 && garment.data[row + r + 1] && r + 1 - cx <= lim) r++
    return [l, r]
  }

  let bottom = -1
  for (let y = Math.max(0, Math.floor(sh.y)); y < H; y++) {
    const run = runAt(y)
    if (!run) continue
    bottom = y
    const t = Math.min(1, Math.max(0, (y - chestRow) / Math.max(1, hip.y - chestRow)))
    const gap = chestGap + (waistGap - chestGap) * t
    const d = Math.round((Math.max(0, gap) / Math.PI / 2) * pxPerIn) // per side, only ever outward
    if (d <= 0) continue
    const [l, r] = run
    for (let x = Math.max(0, l - d); x < l; x++) out[y * W + x] = 1
    for (let x = r + 1; x <= Math.min(W - 1, r + d); x++) out[y * W + x] = 1
  }
  if (bottom < 0) return null

  const hemPx = Math.round(hemIn * pxPerIn)
  if (hemPx > 0) {
    // longer: repeat the (widened) bottom row's torso span downward
    const row = bottom * W
    for (let y = bottom + 1; y <= Math.min(H - 1, bottom + hemPx); y++) for (let x = 0; x < W; x++) if (out[row + x]) out[y * W + x] = 1
  } else if (hemPx < 0) {
    // too small: the hem rides up (torso span only, so sleeves/arms are untouched)
    for (let y = Math.max(0, bottom + hemPx + 1); y <= bottom; y++) {
      const run = runAt(y)
      if (run) for (let x = run[0]; x <= run[1]; x++) out[y * W + x] = 0
    }
  }
  return { w: W, h: H, data: out }
}

/** Outermost garment pixels within ±lim of the centre line, when there are garment pixels on both sides (open front). */
function outerRun(m: Mask, y: number, cx: number, lim: number): [number, number] | null {
  const row = y * m.w
  let l = -1
  let r = -1
  for (let x = Math.max(0, Math.ceil(cx - lim)); x < cx; x++) if (m.data[row + x]) { l = x; break }
  for (let x = Math.min(m.w - 1, Math.floor(cx + lim)); x > cx; x--) if (m.data[row + x]) { r = x; break }
  return l >= 0 && r >= 0 ? [l, r] : null
}

function measureAchieved(base: SicoBase, outPx: ImageData): { chestIn: number; waistIn: number } | null {
  const { pose, pxPerIn, garment } = base
  if (!poseOk(pose) || !pxPerIn || !garment) return null
  const sh = mid(pose[LM.lShoulder], pose[LM.rShoulder])
  const hip = mid(pose[LM.lHip], pose[LM.rHip])
  const rows = { chest: Math.round(sh.y + 0.25 * (hip.y - sh.y)), waist: Math.round(hip.y - 0.1 * (hip.y - sh.y)) }
  const lim = 0.8 * Math.abs(pose[LM.lShoulder].x - pose[LM.rShoulder].x)
  const widthIn = (y: number, isGarment: (i: number) => boolean) => {
    const cx = Math.round(sh.x + ((hip.x - sh.x) * (y - sh.y)) / Math.max(1, hip.y - sh.y))
    if (!isGarment(y * W + cx)) {
      // open front: outer edges of the two halves
      const run = outerRun({ w: W, h: H, data: Uint8Array.from({ length: W }, (_, x) => (isGarment(y * W + x) ? 1 : 0)) }, 0, cx, lim * 1.5)
      return run ? (run[1] - run[0] + 1) / pxPerIn : 0
    }
    let l = cx
    let r = cx
    while (l > 0 && isGarment(y * W + l - 1)) l--
    while (r < W - 1 && isGarment(y * W + r + 1)) r++
    return (r - l + 1) / pxPerIn
  }
  const neutral = base.neutralPx.data
  const changed = (i: number) =>
    Math.abs(outPx.data[i * 4] - neutral[i * 4]) + Math.abs(outPx.data[i * 4 + 1] - neutral[i * 4 + 1]) + Math.abs(outPx.data[i * 4 + 2] - neutral[i * 4 + 2]) > 60
  const reg = (i: number) => !!garment.data[i]
  const circ = (y: number) => (widthIn(y, changed) - widthIn(y, reg)) * Math.PI
  return { chestIn: Math.round(circ(rows.chest) * 2) / 2, waistIn: Math.round(circ(rows.waist) * 2) / 2 }
}

// ─── mask utilities ──────────────────────────────────────────────────────────
function count(m: Mask | null): number {
  if (!m) return 0
  let n = 0
  for (let i = 0; i < m.data.length; i++) n += m.data[i]
  return n
}

function diffMask(a: ImageData, b: ImageData): Mask | null {
  const data = new Uint8Array(W * H)
  let n = 0
  for (let i = 0; i < data.length; i++) {
    const d = Math.abs(a.data[i * 4] - b.data[i * 4]) + Math.abs(a.data[i * 4 + 1] - b.data[i * 4 + 1]) + Math.abs(a.data[i * 4 + 2] - b.data[i * 4 + 2])
    if (d > 60) {
      data[i] = 1
      n++
    }
  }
  return n > 2000 ? cleanMask({ w: W, h: H, data }) : null
}

function union(a: Mask | null, b: Mask): Mask {
  if (!a) return b
  const data = new Uint8Array(b.data.length)
  for (let i = 0; i < data.length; i++) data[i] = a.data[i] | b.data[i]
  return { w: b.w, h: b.h, data }
}

/** Square dilation by r px (separable). */
function dilate(m: Mask, r: number): Mask {
  const tmp = new Uint8Array(m.data.length)
  const out = new Uint8Array(m.data.length)
  for (let y = 0; y < m.h; y++) {
    let last = -Infinity
    for (let x = 0; x < m.w; x++) if (m.data[y * m.w + x]) last = x; else if (x - last <= r) tmp[y * m.w + x] = 1
    let next = Infinity
    for (let x = m.w - 1; x >= 0; x--) {
      if (m.data[y * m.w + x]) { next = x; tmp[y * m.w + x] = 1 } else if (next - x <= r) tmp[y * m.w + x] = 1
    }
  }
  for (let x = 0; x < m.w; x++) {
    let last = -Infinity
    for (let y = 0; y < m.h; y++) if (tmp[y * m.w + x]) { last = y; out[y * m.w + x] = 1 } else if (y - last <= r) out[y * m.w + x] = 1
    let next = Infinity
    for (let y = m.h - 1; y >= 0; y--) if (tmp[y * m.w + x]) next = y; else if (next - y <= r) out[y * m.w + x] = 1
  }
  return { w: m.w, h: m.h, data: out }
}

/** Keeps every 4-connected component that touches the torso box (shoulders → hips); falls back to the whole mask. */
function keepTorsoComponents(m: Mask, pose: PosePoint[]): Mask {
  const sh = mid(pose[LM.lShoulder], pose[LM.rShoulder])
  const hip = mid(pose[LM.lHip], pose[LM.rHip])
  const half = 0.5 * Math.abs(pose[LM.lShoulder].x - pose[LM.rShoulder].x)
  const x0 = Math.max(0, Math.floor(Math.min(sh.x, hip.x) - half))
  const x1 = Math.min(m.w - 1, Math.ceil(Math.max(sh.x, hip.x) + half))
  const y0 = Math.max(0, Math.floor(sh.y))
  const y1 = Math.min(m.h - 1, Math.ceil(hip.y))
  const out = new Uint8Array(m.data.length)
  const stack: number[] = []
  for (let y = y0; y <= y1; y += 4) for (let x = x0; x <= x1; x += 4) {
    const i = y * m.w + x
    if (m.data[i] && !out[i]) { out[i] = 1; stack.push(i) }
  }
  if (!stack.length) return m
  while (stack.length) {
    const i = stack.pop()!
    const x = i % m.w
    for (const j of [i - 1, i + 1, i - m.w, i + m.w]) {
      if (j < 0 || j >= m.data.length || out[j] || !m.data[j]) continue
      if ((j === i - 1 && x === 0) || (j === i + 1 && x === m.w - 1)) continue
      out[j] = 1
      stack.push(j)
    }
  }
  return { w: m.w, h: m.h, data: out }
}

/** `inside` pixels from the render, the original photo elsewhere; cropped back to the photo framing. */
async function composite(render: ImageData, original: ImageData, inside: Mask, box: Box): Promise<string> {
  const out = new ImageData(new Uint8ClampedArray(original.data), W, H)
  for (let i = 0; i < inside.data.length; i++) {
    if (!inside.data[i]) continue
    out.data[i * 4] = render.data[i * 4]
    out.data[i * 4 + 1] = render.data[i * 4 + 1]
    out.data[i * 4 + 2] = render.data[i * 4 + 2]
  }
  const c = new OffscreenCanvas(W, H)
  c.getContext('2d')!.putImageData(out, 0, 0)
  return blobToDataUrl(await cropToBox(await c.convertToBlob({ type: 'image/png' }), box))
}

/** Neutral base with the size mask tinted, for the debug disclosure. */
async function maskOverlay(base: SicoBase, m: Mask): Promise<string> {
  const out = new ImageData(new Uint8ClampedArray(base.neutralPx.data), W, H)
  for (let i = 0; i < m.data.length; i++) {
    if (!m.data[i]) continue
    out.data[i * 4] = (out.data[i * 4] + 255) / 2
    out.data[i * 4 + 1] = out.data[i * 4 + 1] / 2
    out.data[i * 4 + 2] = out.data[i * 4 + 2] / 2
  }
  const c = new OffscreenCanvas(W, H)
  c.getContext('2d')!.putImageData(out, 0, 0)
  return blobToDataUrl(await cropToBox(await c.convertToBlob({ type: 'image/jpeg', quality: 0.85 }), base.box))
}

/** Fit words for IDM-VTON's garment description, from the chest gap in inches. */
export function sicoWords(gap: number, category: SicoCategory = 'tops'): string {
  if (category === 'bottoms') {
    if (gap >= 4) return 'baggy, oversized, loose waist and wide legs'
    if (gap >= 2) return 'relaxed fit'
    if (gap <= -4) return 'too small, skin-tight, stretched across the hips and thighs'
    if (gap <= -2) return 'slim, snug fit'
    return 'regular fit'
  }
  if (gap >= 4) return 'oversized, dropped shoulders, boxy loose fit'
  if (gap >= 2) return 'relaxed fit'
  if (gap <= -4) return 'too small, tight, stretched across the chest, short hem'
  if (gap <= -2) return 'snug fitted'
  return 'regular fit'
}

// ─── pants (Leffa): resize the product photo, not a mask ──────────────────────
// Leffa takes no mask, but try-on models keep the garment's cut from the product photo (wide-leg in →
// wide-leg out). So each size is rendered from the flat product photo stretched by the size guide:
// width by (size measurement ÷ your measurement), length by (product inseam ÷ your inseam).

/** Stretches the garment in its photo around the horizontal centre, anchored at the waistband (top). */
export async function stretchGarment(dataUrl: string, fx: number, fy: number): Promise<string> {
  const bmp = await createImageBitmap(dataUrlToBlob(dataUrl))
  const w = bmp.width
  const h = Math.round(bmp.height * Math.max(1, fy))
  const c = new OffscreenCanvas(w, h)
  const ctx = c.getContext('2d')!
  // background = the photo's own corner colour
  const probe = new OffscreenCanvas(1, 1)
  const pctx = probe.getContext('2d')!
  pctx.drawImage(bmp, 0, 0, 1, 1, 0, 0, 1, 1)
  const [r, g, b] = pctx.getImageData(0, 0, 1, 1).data
  ctx.fillStyle = `rgb(${r},${g},${b})`
  ctx.fillRect(0, 0, w, h)
  const dw = bmp.width * fx
  const dh = bmp.height * fy
  ctx.drawImage(bmp, (w - dw) / 2, 0, dw, dh)
  bmp.close()
  return blobToDataUrl(await c.convertToBlob({ type: 'image/jpeg', quality: 0.92 }))
}

export async function renderPantsSize(
  base: SicoBase,
  scale: { fx: number; fy: number; target: Measure[] },
  args: { garment: string; title: string; words: string; token: string; signal?: AbortSignal; onStatus?: (s: string) => void },
): Promise<SicoSize> {
  const { fx, fy, target } = scale
  if (Math.abs(fx - 1) < 0.03 && Math.abs(fy - 1) < 0.05) {
    return { image: base.regularImage, measured: true, target, note: 'Close to the regular fit — showing the regular image.' }
  }
  args.onStatus?.('Generating this size…')
  const stretched = await stretchGarment(args.garment, fx, fy)
  const r = await runTryon({
    personDataUrl: base.neutral,
    garmentDataUrl: stretched,
    category: 'bottoms',
    description: `${args.title}, ${args.words}`,
    token: args.token,
    signal: args.signal,
    onStatus: args.onStatus,
  })
  const outPx = await pixels(r.padded)
  const area = r.mask ? union(base.keep, r.mask) : base.keep
  const image = area ? await composite(outPx, base.original, dilate(area, 4), base.box) : r.image
  const achieved = measureThighs(base, outPx)
  const thighTarget = target.find((t) => t.label === 'hips')?.inches ?? target.find((t) => t.label === 'waist')?.inches ?? 0
  const approximate = achieved != null && thighTarget >= 1 && achieved < 0.5 * thighTarget
  console.info('[Spotlight] sico pants size', { fx, fy, target, achievedThighIn: achieved, approximate })
  return {
    image,
    measured: true,
    target,
    achieved: achieved != null ? [{ label: 'thighs/hips', inches: achieved }] : undefined,
    approximate,
    debugMask: stretched,
  }
}

/** Width change of both legs at mid-thigh (vs the regular render), as circumference inches (≈ Δwidth × π / 2 per leg, summed). */
function measureThighs(base: SicoBase, outPx: ImageData): number | null {
  const { pose, pxPerIn, garment } = base
  if (!pose || !pxPerIn || !garment) return null
  const legs: [number, number][] = [
    [LM.lHip, 25],
    [LM.rHip, 26],
  ]
  if (legs.some(([h, k]) => pose[h].v < 0.5 || pose[k].v < 0.5)) return null
  const neutral = base.neutralPx.data
  const changed = (i: number) =>
    Math.abs(outPx.data[i * 4] - neutral[i * 4]) + Math.abs(outPx.data[i * 4 + 1] - neutral[i * 4 + 1]) + Math.abs(outPx.data[i * 4 + 2] - neutral[i * 4 + 2]) > 60
  const reg = (i: number) => !!garment.data[i]
  let delta = 0
  for (const [h, k] of legs) {
    const x = Math.round((pose[h].x + pose[k].x) / 2)
    const y = Math.round((pose[h].y + pose[k].y) / 2)
    const width = (isG: (i: number) => boolean) => {
      if (!isG(y * W + x)) return 0
      let l = x
      let r = x
      while (l > 0 && isG(y * W + l - 1)) l--
      while (r < W - 1 && isG(y * W + r + 1)) r++
      return r - l + 1
    }
    delta += ((width(changed) - width(reg)) / pxPerIn) * Math.PI
  }
  return Math.round(delta * 2) / 2
}

// ─── pants looks (FLUX.1 Kontext on the regular render) ───────────────────────
// Leffa always fits pants to the legs, so a resized product photo doesn't change the shape.
// Slim / Oversized pants are a style edit of the regular try-on, then the original photo is pasted back
// outside the lower body so the face, top and background stay identical.

function pantsNoun(title: string): string {
  const t = title.toLowerCase()
  for (const n of ['jeans', 'chinos', 'trousers', 'joggers', 'sweatpants', 'leggings', 'shorts', 'skirt']) if (t.includes(n.replace(/s$/, ''))) return n
  return 'pants'
}

export function pantsLookPrompt(look: 'slim' | 'oversized', title: string): string {
  const n = pantsNoun(title)
  const keep = `Keep the ${n}' colour, wash, fabric and details, and keep the person's face, hair, top, hands, shoes, pose, body and the background exactly the same.`
  return look === 'oversized'
    ? `Make the ${n} a much looser, baggy wide-leg fit: wide legs that hang straight and loose from the hips with lots of extra room through the thighs and knees, and the hems bunching over the shoes. ${keep}`
    : `Make the ${n} a skinny, slim fit that closely hugs the hips, thighs and calves and tapers to narrow ankle openings. ${keep}`
}

export async function renderPantsLook(
  base: SicoBase,
  look: 'slim' | 'oversized',
  args: { title: string; token: string; signal?: AbortSignal; onStatus?: (s: string) => void },
): Promise<SicoSize> {
  const prompt = pantsLookPrompt(look, args.title)
  const edited = await runFitEdit({
    imageDataUrl: base.regularImage,
    prompt,
    editor: 'flux-kontext',
    token: args.token,
    signal: args.signal,
    onStatus: args.onStatus,
    workingLabel: `Reshaping the pants into a ${look} fit…`,
  })
  const [edP, regP] = await Promise.all([padToPortrait(dataUrlToBlob(edited)), padToPortrait(dataUrlToBlob(base.regularImage))])
  const [edPx, regPx] = await Promise.all([pixels(edP.blob), pixels(regP.blob)])
  // keep the edit only around the lower body: what changed below the waist + the pants area
  const changed = diffMask(edPx, regPx)
  const top = waistLine(base)
  if (changed) for (let y = 0; y < Math.min(H, top); y++) changed.data.fill(0, y * W, (y + 1) * W)
  const area = changed ? union(base.keep, changed) : base.keep
  const image = area ? await composite(edPx, base.original, dilate(area, 6), base.box) : edited
  console.info('[Spotlight] pants look', { look, changedPx: count(changed) })
  return { image, measured: false, debugMask: edited }
}

/** y of the waistband in the model frame (a bit above the hips), or 0 if unknown. */
function waistLine(base: SicoBase): number {
  const p = base.pose
  if (!p || p[LM.lHip].v < 0.5 || p[LM.rHip].v < 0.5 || p[LM.lShoulder].v < 0.5) return 0
  const hipY = (p[LM.lHip].y + p[LM.rHip].y) / 2
  const shY = (p[LM.lShoulder].y + p[LM.rShoulder].y) / 2
  return Math.max(0, Math.round(hipY - 0.25 * (hipY - shY)))
}
