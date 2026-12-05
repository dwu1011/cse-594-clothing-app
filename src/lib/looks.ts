// Two-step fit looks (docs/three-fits.md §8–9).
//
//  1. regular   IDM-VTON (tops) / Leffa (bottoms) puts the product photo on the user's own photo.
//               Tops use our own pose-drawn mask (collar → below the hips, both arms) instead of IDM's auto-mask,
//               which can stop at the chest when the user's top and bottoms read as one dark piece.
//  2. looks     FLUX.1 Kontext re-fits that render as Slim or Oversized from a detailed prompt. Its output is shown
//               whole: pasting the original photo back in pieces left seams wherever Kontext moved the body.
//
// Images are general looks, not exact sizes: the size range in the panel is the size advice.
import {
  MODEL_H,
  MODEL_W,
  blobToDataUrl,
  cropToBox,
  dataUrlToBlob,
  padToPortrait,
  pixels,
  runFitEdit,
  runTryon,
  type Box,
  type Mask,
} from './tryon'
import { detectPose, LM, type PosePoint } from './pose'
import { SEG, segmentPerson } from './segment'

const W = MODEL_W
const H = MODEL_H

export type LookCategory = 'tops' | 'bottoms'
export type Look = 'slim' | 'oversized'

export interface RegularBase {
  category: LookCategory
  title: string
  /** regular render composited onto the original photo (original outside the try-on area) */
  regularImage: string
  /** our pose-drawn try-on mask over the photo (tops), for the debug disclosure */
  maskPreview?: string
  /** shown under the image, e.g. when the pose mask couldn't be drawn */
  note?: string
  /** where the photo sits in the 768×1024 frame (the regular image has exactly this framing) */
  box: Box
  /** pose of the photo in the 768×1024 frame, used to limit the Slim / Oversized garment band */
  pose: PosePoint[] | null
}

export interface LookResult {
  image: string
  note?: string
  /** raw Kontext output (before the body is restored), for the debug disclosure */
  edited?: string
}

// ─── prompts ─────────────────────────────────────────────────────────────────
function topNoun(title: string): string {
  const t = title.toLowerCase()
  for (const n of ['t-shirt', 'tee', 'tank top', 'polo', 'blouse', 'shirt', 'sweatshirt', 'hoodie', 'sweater', 'cardigan', 'jacket', 'blazer', 'coat', 'top']) {
    if (t.includes(n)) return n === 'tee' ? 't-shirt' : n
  }
  return 'top'
}

function bottomNoun(title: string): string {
  const t = title.toLowerCase()
  for (const n of ['jeans', 'chinos', 'trousers', 'joggers', 'sweatpants', 'leggings', 'shorts', 'skirt']) if (t.includes(n.replace(/s$/, ''))) return n
  return 'pants'
}

/** Description for the try-on model (step 1). */
export function regularDescription(category: LookCategory, title: string): string {
  return category === 'tops'
    ? `${title}, regular true-to-size fit: shoulder seams on the shoulders, follows the body with a little ease, hem at the hips, worn untucked over the pants`
    : `${title}, regular true-to-size fit: sits at the waist, straight and comfortable through the hips and thighs`
}

/**
 * Kontext instruction for a Slim / Oversized look (step 2). Concrete visual cues so the change is obvious, phrased
 * positively as "more / less fabric" + "the body stays the same width as in the input": "wider silhouette" made Kontext
 * widen the person, and negations ("do not make the person bigger") still put "bigger" in the prompt.
 */
export function lookPrompt(category: LookCategory, look: Look, title: string): string {
  if (category === 'tops') {
    const n = topNoun(title)
    const buttoned = /shirt|blouse|cardigan|jacket|blazer|coat/.test(n) && n !== 't-shirt' && n !== 'sweatshirt'
    const keep =
      `The person's shoulders, arms, waist, hips and legs stay exactly the same width and shape as in the input image; all the change is in the fabric. ` +
      `Keep the ${n}'s exact colour, fabric texture, pattern, collar, buttons and other details, and keep it worn the same way ` +
      `(same sleeve length, same rolled or unrolled sleeves, open or closed the same). ` +
      `Keep everything else exactly the same: the person's face, hair, skin, hands, the clothes below the ${n}, shoes, pose, ` +
      `the background and the lighting.`
    return look === 'oversized'
      ? `Change only the ${n}: make it fit oversized, as if it were three sizes too big, by giving the garment much more fabric. ` +
          `The shoulder seams sit well below the shoulders, partway down the upper arms. ` +
          `The ${n} hangs straight down from the chest as a loose, boxy shape with extra fabric and soft vertical folds, ` +
          `leaving visible empty space between the fabric and the person's waist on both sides. ` +
          `The sleeves are loose, with extra fabric around the arms. ` +
          `The hem is longer and covers the hips, worn untucked. ${keep}`
      : `Change only the ${n}: make it a very tight, skin-tight fit, as if it were two sizes too small, by taking in the garment. ` +
          `The fabric clings to the chest, ribs, stomach and waist like a fitted base layer, so the outline of the torso is clearly visible, ` +
          `with no loose fabric anywhere. The sides of the ${n} follow the outline of the body exactly and taper in sharply at the waist. ` +
          `The fabric is visibly stretched, with horizontal tension wrinkles across the chest and stomach` +
          `${buttoned ? ' and the placket pulling open into small gaps between the buttons' : ''}. ` +
          `The shoulder seams sit slightly inside the edge of the shoulders. ` +
          `The sleeves are tight and hug the upper arms. ` +
          `The hem is shorter and rides up to sit right at the waistband, worn untucked. ${keep}`
  }
  const n = bottomNoun(title)
  const plural = /s$/.test(n)
  const it = plural ? 'them' : 'it'
  const keep =
    `The person's waist, hips, thighs and legs stay exactly the same width and shape as in the input image; all the change is in the fabric. ` +
    `Keep the ${n}${plural ? "'" : "'s"} exact colour, wash, fabric, pockets, seams and details. ` +
    `Keep everything else exactly the same: the person's face, hair, top, arms, hands, shoes, pose, the background and the lighting.`
  if (n === 'shorts' || n === 'skirt') {
    return look === 'oversized'
      ? `Change only the ${n}: make ${it} oversized and baggy, as if two sizes too big, by giving the garment much more fabric. ` +
          `The waistband sits loose with fabric gathered around it, there is extra room through the hips and seat, ` +
          `${n === 'shorts' ? 'the leg openings are very wide with empty space between the fabric and the thighs' : 'the skirt flares out with empty space between the fabric and the legs'}, ` +
          `and the hem is longer, reaching toward the knees, with soft vertical folds. ${keep}`
      : `Change only the ${n}: make ${it} a very tight, skin-tight fit, as if two sizes too small, by taking in the garment. ` +
          `The fabric clings to the hips and thighs with no extra fabric so their outline is clearly visible, ` +
          `${n === 'shorts' ? 'the leg openings grip the thighs tightly' : 'the skirt is a narrow pencil shape pulled tight against the legs'}, ` +
          `the fabric is visibly stretched with horizontal tension creases across the hips${n === 'shorts' ? ' and crotch' : ''}, and the hem rides up higher. ${keep}`
  }
  return look === 'oversized'
    ? `Change only the ${n}: make ${it} a baggy, oversized wide-leg fit, as if two sizes too big, by giving the garment much more fabric. ` +
        `The waistband sits loose with fabric gathered around the waist, there is extra room through the seat and thighs, ` +
        `the legs are very wide and hang straight down with empty space between the fabric and the person's legs on both sides and soft vertical folds, ` +
        `and the hems are long and pool and bunch over the shoes. ${keep}`
    : `Change only the ${n}: make ${it} a very tight, skin-tight skinny fit, as if two sizes too small, by taking in the garment. ` +
        `The fabric clings to the hips, thighs, knees and calves like leggings so the outline of the legs is clearly visible, with no loose fabric, ` +
        `tapers to narrow ankle openings that grip the ankles, and is visibly stretched with horizontal tension creases at the hips, crotch and thighs. ${keep}`
}

// ─── step 1: regular try-on on the user's own photo ──────────────────────────
export async function makeRegular(args: {
  category: LookCategory
  photo: string
  garment: string
  title: string
  token: string
  signal?: AbortSignal
  onStatus?: (s: string) => void
}): Promise<RegularBase> {
  const { category, photo, garment, title, token, signal, onStatus } = args
  // same padding runTryon applies, so pose, mask and model output share the 768×1024 frame
  const origP = await padToPortrait(dataUrlToBlob(photo))
  const original = await pixels(origP.blob)
  let topMask: Mask | null = null
  let note: string | undefined
  // pose + clothes segmentation on the unpadded photo (the padding is a blurred, enlarged copy of the person that
  // MediaPipe could pick instead), then mapped into the 768×1024 frame.
  // One after the other: creating two MediaPipe tasks at once can race on the shared WASM loader.
  onStatus?.('Finding you in the photo…')
  const pose = await poseInFrame(photo, origP.box).catch((e) => (console.warn('[Spotlight] pose detection failed', e), null))
  if (category === 'tops') {
    const labels = pose ? await labelsInFrame(photo, origP.box).catch((e) => (console.warn('[Spotlight] clothes segmentation failed', e), null)) : null
    topMask = pose ? topsMask(pose, title, labels) : null
    if (!topMask) note = 'Couldn’t find your shoulders in the photo, so the try-on model chose the shirt area itself — part of your own top may still show.'
  }
  const regular = await runTryon({
    personDataUrl: photo,
    garmentDataUrl: garment,
    category,
    description: regularDescription(category, title),
    token,
    signal,
    onStatus,
    mask: topMask ?? undefined,
  })
  const regularPx = await pixels(regular.padded)
  // paste the original back outside the try-on area (sharp face / background); IDM only repaints inside the mask anyway
  const area = topMask ?? regular.mask
  const regularImage = area ? await composite(regularPx, original, dilate(area, 6), origP.box) : regular.image
  console.info('[Spotlight] regular', { category, ownMaskPx: count(topMask), modelMaskPx: count(regular.mask) })
  return {
    category,
    title,
    regularImage,
    maskPreview: topMask ? await maskOverlay(original, topMask, origP.box) : undefined,
    note,
    box: origP.box,
    pose,
  }
}

/** Segmenter categories mapped into the 768×1024 frame (255 = padding). */
async function labelsInFrame(photo: string, box: Box): Promise<{ labels: Uint8Array; clothes: number } | null> {
  const seg = await segmentPerson(dataUrlToBlob(photo))
  if (!seg) return null
  const labels = new Uint8Array(W * H).fill(255)
  for (let y = Math.max(0, box.y); y < Math.min(H, box.y + box.h); y++) {
    const sy = Math.min(seg.h - 1, Math.floor(((y - box.y) / box.h) * seg.h))
    for (let x = Math.max(0, box.x); x < Math.min(W, box.x + box.w); x++) {
      const sx = Math.min(seg.w - 1, Math.floor(((x - box.x) / box.w) * seg.w))
      labels[y * W + x] = seg.labels[sy * seg.w + sx]
    }
  }
  return { labels, clothes: seg.clothes }
}

async function poseInFrame(photo: string, box: Box): Promise<PosePoint[] | null> {
  const blob = dataUrlToBlob(photo)
  const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' })
  const [w, h] = [bmp.width, bmp.height]
  bmp.close()
  const pose = await detectPose(blob)
  return pose ? pose.map((q) => ({ x: box.x + (q.x / w) * box.w, y: box.y + (q.y / h) * box.h, v: q.v })) : null
}

/**
 * Where a top goes = pose shape ∪ the user's own top, minus hands, face and hair.
 *  - pose shape: collar (just under the chin) → 0.35 torso below the hips (crop tops: above the hips), the torso widened
 *    past the body, plus both arms down to just short of the wrists (sleeves). Hips hidden → estimated from the shoulders.
 *  - own top (segmenter "clothes" pixels connected to the torso, between the mouth and 0.4 torso below the hips, grown
 *    6 px): covers a high collar, loose sleeves and a long hem that the pose shape misses.
 * Null when the shoulders aren't visible.
 */
function topsMask(p: PosePoint[], title: string, seg: { labels: Uint8Array; clothes: number } | null): Mask | null {
  const ok = (i: number) => !!p[i] && p[i].v >= 0.5
  if (![LM.lShoulder, LM.rShoulder].every(ok)) return null
  const [ls, rs] = [p[LM.lShoulder], p[LM.rShoulder]]
  const sw = Math.abs(ls.x - rs.x)
  const shY = (ls.y + rs.y) / 2
  // hips out of frame or covered: torso ≈ 1.6 shoulder widths, hips ≈ 0.7 shoulder widths apart
  const hipsOk = ok(LM.lHip) && ok(LM.rHip)
  const lh = hipsOk ? p[LM.lHip] : { x: ls.x + 0.15 * (rs.x - ls.x), y: shY + 1.6 * sw, v: 1 }
  const rh = hipsOk ? p[LM.rHip] : { x: rs.x - 0.15 * (rs.x - ls.x), y: shY + 1.6 * sw, v: 1 }
  const hipY = (lh.y + rh.y) / 2
  const torso = hipY - shY
  if (torso < 40 || sw < 20) return null
  const shCx = (ls.x + rs.x) / 2
  const hipCx = (lh.x + rh.x) / 2
  // image-left / image-right regardless of which way the person faces
  const [shL, shR] = ls.x < rs.x ? [ls, rs] : [rs, ls]
  const [hpL, hpR] = lh.x < rh.x ? [lh, rh] : [rh, lh]

  // collar: a little above the shoulder line, but never above halfway between mouth and shoulders
  let top = shY - 0.12 * torso
  if (ok(LM.mouthL) && ok(LM.mouthR)) top = Math.max(top, (p[LM.mouthL].y + p[LM.mouthR].y) / 2 + 0.5 * (shY - (p[LM.mouthL].y + p[LM.mouthR].y) / 2))
  const bottom = Math.min(H - 1, /\bcrop/i.test(title) ? hipY - 0.15 * torso : hipY + 0.35 * torso)
  const outShoulder = 0.12 * sw
  const hipHalf = Math.max(0.5 * Math.abs(hpR.x - hpL.x) + 0.25 * sw, 0.55 * sw)

  const c = new OffscreenCanvas(W, H)
  const ctx = c.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.strokeStyle = '#fff'
  ctx.beginPath()
  ctx.moveTo(shCx - 0.28 * sw, top)
  ctx.lineTo(shCx + 0.28 * sw, top)
  ctx.lineTo(shR.x + outShoulder, shY - 0.05 * torso)
  ctx.lineTo(hipCx + hipHalf, bottom)
  ctx.lineTo(hipCx - hipHalf, bottom)
  ctx.lineTo(shL.x - outShoulder, shY - 0.05 * torso)
  ctx.closePath()
  ctx.fill()

  // sleeves: shoulder → elbow → just short of the wrist
  ctx.lineWidth = 0.4 * sw
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  for (const [s, e, w] of [
    [LM.lShoulder, LM.lElbow, LM.lWrist],
    [LM.rShoulder, LM.rElbow, LM.rWrist],
  ] as const) {
    if (!ok(e)) continue
    ctx.beginPath()
    ctx.moveTo(p[s].x, p[s].y)
    ctx.lineTo(p[e].x, p[e].y)
    if (ok(w)) ctx.lineTo(p[e].x + 0.85 * (p[w].x - p[e].x), p[e].y + 0.85 * (p[w].y - p[e].y))
    ctx.stroke()
  }

  const img = ctx.getImageData(0, 0, W, H).data
  const data = new Uint8Array(W * H)
  for (let i = 0; i < data.length; i++) data[i] = img[i * 4 + 3] > 127 ? 1 : 0

  if (seg) {
    const crop = /\bcrop/i.test(title)
    const mouthY = ok(LM.mouthL) && ok(LM.mouthR) ? (p[LM.mouthL].y + p[LM.mouthR].y) / 2 : shY - 0.3 * torso
    const y0 = Math.max(0, Math.round(mouthY))
    const y1 = Math.min(H - 1, Math.round(crop ? hipY : hipY + 0.4 * torso))
    const own = new Uint8Array(W * H)
    for (let y = y0; y <= y1; y++) for (let x = 0; x < W; x++) if (seg.labels[y * W + x] === seg.clothes) own[y * W + x] = 1
    // only clothing attached to the torso (not a jacket on a chair behind the person)
    const torsoBox = { x0: Math.round(shL.x), x1: Math.round(shR.x), y0: Math.round(shY), y1: Math.round(hipY) }
    const grown = dilate(keepTouching({ w: W, h: H, data: own }, torsoBox), 6)
    for (let i = 0; i < data.length; i++) data[i] |= grown.data[i]
    // the face and hair stay untouched (hair over the shoulders stays in front of the new top)
    for (let i = 0; i < data.length; i++) {
      const l = seg.labels[i]
      if (l === SEG.faceSkin || l === SEG.hair) data[i] = 0
    }
  }

  // hands (and anything they hold, e.g. a phone) stay as they are, even in front of the torso
  ctx.clearRect(0, 0, W, H)
  for (const pts of [
    [LM.lWrist, LM.lPinky, LM.lIndex, LM.lThumb],
    [LM.rWrist, LM.rPinky, LM.rIndex, LM.rThumb],
  ]) {
    const seen = pts.filter(ok).map((i) => p[i])
    if (!seen.length) continue
    const cx = seen.reduce((a, q) => a + q.x, 0) / seen.length
    const cy = seen.reduce((a, q) => a + q.y, 0) / seen.length
    ctx.beginPath()
    ctx.arc(cx, cy, 0.25 * sw, 0, 2 * Math.PI)
    ctx.fill()
  }
  // with the segmenter, only the non-clothing part of each hand circle is kept (fabric beside the hand is still repainted)
  const hands = ctx.getImageData(0, 0, W, H).data
  for (let i = 0; i < data.length; i++) if (hands[i * 4 + 3] > 127 && (!seg || seg.labels[i] !== seg.clothes)) data[i] = 0
  return { w: W, h: H, data }
}

/** Keeps the 4-connected components of `m` that have a pixel inside the box (sampled every 3 px). */
function keepTouching(m: Mask, b: { x0: number; x1: number; y0: number; y1: number }): Mask {
  const out = new Uint8Array(m.data.length)
  const stack: number[] = []
  for (let y = Math.max(0, b.y0); y <= Math.min(m.h - 1, b.y1); y += 3)
    for (let x = Math.max(0, b.x0); x <= Math.min(m.w - 1, b.x1); x += 3) {
      const i = y * m.w + x
      if (m.data[i] && !out[i]) {
        out[i] = 1
        stack.push(i)
      }
    }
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

// ─── step 2: Slim / Oversized as a Kontext re-fit of the regular render ──────
export async function renderLook(
  base: RegularBase,
  look: Look,
  args: { token: string; signal?: AbortSignal; onStatus?: (s: string) => void },
): Promise<LookResult> {
  const edited = await runFitEdit({
    imageDataUrl: base.regularImage,
    prompt: lookPrompt(base.category, look, base.title),
    editor: 'flux-kontext',
    // Oversized: 3 (4 also widened the person). Slim: 4 — a mild prompt barely changed it, and keepBody stops any body shrinking
    guidance: look === 'slim' ? 4 : 3,
    token: args.token,
    signal: args.signal,
    onStatus: args.onStatus,
    workingLabel: `Re-fitting the ${base.category === 'tops' ? 'top' : 'pants'} as ${look}…`,
  })
  args.onStatus?.('Keeping your body the same…')
  try {
    const image = await keepBody(base, edited, look)
    if (image) return { image, edited }
  } catch (e) {
    console.warn('[Spotlight] keeping the body failed', e)
  }
  return {
    image: edited,
    edited,
    note: 'Couldn’t separate the clothes from your body in this image, so the whole AI edit is shown — your body may look different from your photo.',
  }
}

/**
 * Kontext tends to resize the whole person along with the clothes ("oversized" → a bigger person). So only the garment
 * is taken from the edit: inside the garment band, pixels the segmenter calls clothes in the edit, plus pixels that were
 * clothes in the regular image and are background in the edit (so a Slim top can get narrower). Face, hair, skin, the
 * forearms and hands (always in front), legs and background all come from the regular image. Null when the band or the
 * segmentation isn't available.
 */
async function keepBody(base: RegularBase, edited: string, look: Look): Promise<string | null> {
  const band = garmentBand(base)
  if (!band) return null
  // one after the other (MediaPipe loader), both in the regular image's framing (= base.box)
  const reg = await labelsInFrame(base.regularImage, base.box)
  const ed = reg ? await labelsInFrame(edited, base.box) : null
  if (!reg || !ed) return null
  // the user's own arms stay in front of the (wider) garment below where the edit's sleeves end; above, the sleeve wins
  const edPose = await poseInFrame(edited, base.box).catch(() => null)
  const sleeveEnd = sleeveEndRows(base.pose, edPose, ed)
  const midX = base.pose ? (base.pose[LM.lShoulder].x + base.pose[LM.rShoulder].x) / 2 : W / 2
  const leftIsL = base.pose ? base.pose[LM.lShoulder].x < base.pose[LM.rShoulder].x : true
  const take = new Uint8Array(W * H)
  for (let y = band[0]; y <= band[1]; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x
      const e = ed.labels[i]
      const r = reg.labels[i]
      if (e === 255) continue // padding
      if (r === SEG.bodySkin && y > ((x < midX) === leftIsL ? sleeveEnd.l : sleeveEnd.r)) continue // arms below the sleeves
      // the garment from the edit, or (Slim) where the regular garment was and the edit now shows background
      // where the regular garment was and the edit no longer has clothes: background (both looks), or — Slim only — skin
      // that a tighter sleeve / side seam now shows (Oversized never reveals skin there; it would be a resized arm)
      const revealed = e === SEG.background || e === SEG.others || (look === 'slim' && e === SEG.bodySkin)
      if (e === ed.clothes || (r === reg.clothes && revealed)) take[i] = 1
    }
  }
  const [edP, regP] = await Promise.all([padToPortrait(dataUrlToBlob(edited)), padToPortrait(dataUrlToBlob(base.regularImage))])
  const [edPx, regPx] = await Promise.all([pixels(edP.blob), pixels(regP.blob)])
  console.info('[Spotlight] look keeps body', { band, takePx: count({ w: W, h: H, data: take }) })
  return composite(edPx, regPx, { w: W, h: H, data: take }, base.box)
}

/**
 * Per arm (the person's left / right), the row in the regular image where the edit's sleeve ends: walk down the edit's
 * shoulder → elbow → wrist until the segmenter sees skin, then put that fraction of the arm on the regular pose.
 * Unknown → the elbow (or no limit when the regular pose has no elbows).
 */
function sleeveEndRows(reg: PosePoint[] | null, ed: PosePoint[] | null, edSeg: { labels: Uint8Array }): { l: number; r: number } {
  const vis = (p: PosePoint[] | null, i: number) => !!p && !!p[i] && p[i].v >= 0.5
  const along = (p: PosePoint[], s: number, e: number, w: number, t: number) => {
    // t in [0, 2]: 0 shoulder, 1 elbow, 2 wrist
    const [a, b] = t <= 1 ? [p[s], p[e]] : [p[e], vis(p, w) ? p[w] : p[e]]
    const f = t <= 1 ? t : t - 1
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f }
  }
  const row = (s: number, e: number, w: number): number => {
    if (!vis(reg, s) || !vis(reg, e)) return H
    let t = 1
    if (vis(ed, s) && vis(ed, e)) {
      const maxT = vis(ed, w) ? 2 : 1
      t = maxT
      for (let k = 0.15; k <= maxT; k += 0.025) {
        const q = along(ed!, s, e, w, k)
        const l = edSeg.labels[Math.round(q.y) * W + Math.round(q.x)]
        if (l === SEG.bodySkin) {
          t = k
          break
        }
      }
    }
    return along(reg!, s, e, w, Math.min(t, vis(reg, w) ? 2 : 1)).y
  }
  return { l: row(LM.lShoulder, LM.lElbow, LM.lWrist), r: row(LM.rShoulder, LM.rElbow, LM.rWrist) }
}

/**
 * Rows where the Slim / Oversized garment may differ from the regular image (768×1024 frame).
 * Tops: mouth → 0.45 torso below the hips (a longer hem); bottoms: a little above the hips → the feet.
 */
function garmentBand(base: RegularBase): [number, number] | null {
  const p = base.pose
  const ok = (i: number) => !!p && !!p[i] && p[i].v >= 0.5
  if (!p || !ok(LM.lShoulder) || !ok(LM.rShoulder)) return null
  const shY = (p[LM.lShoulder].y + p[LM.rShoulder].y) / 2
  const sw = Math.abs(p[LM.lShoulder].x - p[LM.rShoulder].x)
  const hipY = ok(LM.lHip) && ok(LM.rHip) ? (p[LM.lHip].y + p[LM.rHip].y) / 2 : shY + 1.6 * sw
  const torso = hipY - shY
  if (torso < 40) return null
  if (base.category === 'bottoms') return [Math.max(0, Math.round(hipY - 0.25 * torso)), H - 1]
  const mouthY = ok(LM.mouthL) && ok(LM.mouthR) ? (p[LM.mouthL].y + p[LM.mouthR].y) / 2 : shY - 0.3 * torso
  return [Math.max(0, Math.round(mouthY)), Math.min(H - 1, Math.round(hipY + 0.45 * torso))]
}

// ─── mask utilities ──────────────────────────────────────────────────────────
function count(m: Mask | null): number {
  if (!m) return 0
  let n = 0
  for (let i = 0; i < m.data.length; i++) n += m.data[i]
  return n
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

/** `inside` pixels from the render, the original photo elsewhere (6 px soft edge); cropped back to the photo framing. */
async function composite(render: ImageData, original: ImageData, inside: Mask, box: Box): Promise<string> {
  const alpha = featherAlpha(inside, 4)
  const out = new ImageData(new Uint8ClampedArray(original.data), W, H)
  for (let i = 0; i < alpha.length; i++) {
    const a = alpha[i] / 255
    if (!a) continue
    for (let k = 0; k < 3; k++) out.data[i * 4 + k] = render.data[i * 4 + k] * a + original.data[i * 4 + k] * (1 - a)
  }
  const c = new OffscreenCanvas(W, H)
  c.getContext('2d')!.putImageData(out, 0, 0)
  return blobToDataUrl(await cropToBox(await c.convertToBlob({ type: 'image/png' }), box))
}

/** Mask → 0..255 weights: 255 everywhere inside the mask, fading out over ~blurPx outside it (never inward). */
function featherAlpha(m: Mask, blurPx: number): Uint8ClampedArray {
  const src = new OffscreenCanvas(W, H)
  const sctx = src.getContext('2d')!
  const img = sctx.createImageData(W, H)
  for (let i = 0; i < m.data.length; i++) img.data[i * 4 + 3] = m.data[i] ? 255 : 0
  sctx.putImageData(img, 0, 0)
  const dst = new OffscreenCanvas(W, H)
  const dctx = dst.getContext('2d')!
  dctx.filter = `blur(${blurPx}px)`
  dctx.drawImage(src, 0, 0)
  const d = dctx.getImageData(0, 0, W, H).data
  const out = new Uint8ClampedArray(W * H)
  for (let i = 0; i < out.length; i++) out[i] = m.data[i] ? 255 : d[i * 4 + 3]
  return out
}

/** The photo with the try-on mask tinted, for the debug disclosure. */
async function maskOverlay(original: ImageData, m: Mask, box: Box): Promise<string> {
  const out = new ImageData(new Uint8ClampedArray(original.data), W, H)
  for (let i = 0; i < m.data.length; i++) {
    if (!m.data[i]) continue
    out.data[i * 4] = (out.data[i * 4] + 255) / 2
    out.data[i * 4 + 1] = out.data[i * 4 + 1] / 2
    out.data[i * 4 + 2] = out.data[i * 4 + 2] / 2
  }
  const c = new OffscreenCanvas(W, H)
  c.getContext('2d')!.putImageData(out, 0, 0)
  return blobToDataUrl(await cropToBox(await c.convertToBlob({ type: 'image/jpeg', quality: 0.85 }), box))
}
