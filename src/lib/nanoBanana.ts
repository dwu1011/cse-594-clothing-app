// Virtual try-on with Nano Banana (Gemini image models, generateContent REST API) — docs/nano-banana.md.
// One call per fit: [prompt, the user's photo, the product photo] → one image. The fit comes only from a curated
// prompt per fit and garment category; the size recommendation (fit.ts) is not fed in.

import type { FitKey } from './fit'
import { blobToDataUrl, dataUrlToBlob, normalizeImage } from './tryon'
import type { Category } from './types'

export const NANO_BANANA_MODELS = [
  { id: 'gemini-nano-banana-2.1', label: 'Nano Banana 2.1 (default)' },
  { id: 'gemini-3.1-flash-image', label: 'Nano Banana 2' },
  { id: 'gemini-3-pro-image', label: 'Nano Banana Pro (slower, higher quality)' },
] as const
export const DEFAULT_MODEL = NANO_BANANA_MODELS[0].id

const API = 'https://generativelanguage.googleapis.com/v1/models'

// ─── prompts ─────────────────────────────────────────────────────────────────

type Kind = 'top' | 'bottom' | 'dress'

function kindOf(category: Category): Kind {
  return category === 'bottoms' ? 'bottom' : category === 'one-pieces' ? 'dress' : 'top'
}

const FIT_LOOK: Record<Kind, Record<FitKey, string>> = {
  top: {
    slim:
      'SLIM FIT: the garment is cut close to the body. Shoulder seams sit exactly on the edge of the shoulders. ' +
      'The fabric follows the chest, ribs and waist closely with only a little ease and tapers in at the waist, with no loose fabric hanging away from the body. ' +
      'Sleeves are narrow and follow the arms. The hem is slightly shorter, ending at the top of the hips.',
    regular:
      'REGULAR FIT: a classic true-to-size fit. Shoulder seams sit on the shoulders. ' +
      'The garment follows the body with a comfortable amount of ease through the chest and waist — neither tight nor baggy — and falls straight. ' +
      'Sleeves have a normal width. The hem ends at the hips.',
    oversized:
      'OVERSIZED FIT: the garment is cut much bigger than the body, as if two or three sizes up. Dropped shoulder seams sit partway down the upper arms. ' +
      'The body is wide and boxy, hanging straight down from the chest with visible empty space between the fabric and the waist on both sides and soft vertical folds. ' +
      'Sleeves are wide and loose. The hem is longer and covers the hips.',
  },
  bottom: {
    slim:
      'SLIM FIT: cut close to the body. The waistband sits snugly at the waist. The fabric follows the hips and thighs closely ' +
      'and tapers from the knee down to a narrow leg opening at the ankle, with no loose fabric.',
    regular:
      'REGULAR FIT: a classic straight, true-to-size fit. The waistband sits at the waist, with comfortable room through the hips and thighs ' +
      'and straight legs that fall to the ankle without bunching.',
    oversized:
      'OVERSIZED FIT: a baggy, relaxed cut, as if two sizes up. The waistband sits a little loose, there is plenty of extra room through the seat and thighs, ' +
      'and the legs are wide and hang straight down with visible space between the fabric and the legs and soft vertical folds. ' +
      'Longer hems break and gather over the shoes.',
  },
  dress: {
    slim:
      'SLIM FIT: a close, body-skimming fit. The garment follows the bust, waist and hips closely with only a little ease and no loose fabric; ' +
      'the shoulder straps or seams sit exactly on the shoulders.',
    regular:
      'REGULAR FIT: a classic true-to-size fit with a comfortable amount of ease through the bust, waist and hips — neither tight nor loose — ' +
      'falling naturally from the shoulders.',
    oversized:
      'OVERSIZED FIT: a loose, relaxed fit as if two sizes up. The garment hangs away from the body with extra fabric and soft folds, ' +
      'dropped shoulders, roomy through the waist and hips, and a slightly longer hem.',
  },
}

const KEEP_BELOW: Record<Kind, string> = {
  top: 'their own trousers or skirt, shoes',
  bottom: 'their own top, shoes',
  dress: 'shoes',
}

/** The full prompt for one fit. Image 1 = the user's photo, image 2 = the product photo. */
export function fitPrompt(category: Category, fit: FitKey, title: string): string {
  const k = kindOf(category)
  const what = k === 'top' ? 'top' : k === 'bottom' ? 'bottoms' : 'dress or one-piece'
  return (
    `Virtual try-on. The first image is a photo of a person. The second image is a product photo of a ${what}: "${title}". ` +
    `Create a photorealistic image of the person from the first image wearing the garment from the second image, replacing their current ${what}. ` +
    `${FIT_LOOK[k][fit]} ` +
    `Copy the garment exactly from the second image: same colour, fabric, texture, pattern, print, logos, neckline, buttons, pockets and every other detail. ` +
    `The fit only changes how the garment sits on the body, never the person: keep the person's face, hair, skin tone, body shape and proportions, ` +
    `pose, hands, ${KEEP_BELOW[k]}, the background, the lighting and the camera framing exactly as in the first image. ` +
    `Output a single photo with the same framing as the first image.`
  )
}

const MANNEQUIN_OTHER: Record<Kind, string> = {
  top: 'plain, neutral grey straight trousers',
  bottom: 'a plain white fitted t-shirt',
  dress: 'nothing else',
}

/** Prompt when the user has no photo: the garment on a neutral mannequin. The only image is the product photo. */
export function mannequinPrompt(category: Category, fit: FitKey, title: string): string {
  const k = kindOf(category)
  const what = k === 'top' ? 'top' : k === 'bottom' ? 'bottoms' : 'dress or one-piece'
  return (
    `Product try-on on a mannequin. The image is a product photo of a ${what}: "${title}". ` +
    `Create a photorealistic full-body studio photo of a plain, faceless, matte light-grey mannequin with average adult proportions, ` +
    `standing straight and facing the camera, on a plain light-grey background with soft even lighting, wearing this garment. ` +
    `${FIT_LOOK[k][fit]} ` +
    `Copy the garment exactly from the image: same colour, fabric, texture, pattern, print, logos, neckline, buttons, pockets, ruffles, layers and every other detail, and its own length. ` +
    `The mannequin also wears ${MANNEQUIN_OTHER[k]}. No real person, no face, no text. Show the whole mannequin from head to feet in a 3:4 portrait frame.`
  )
}

// ─── API call ────────────────────────────────────────────────────────────────

const ASPECTS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9'] as const

async function inline(dataUrl: string): Promise<{ inline_data: { mime_type: string; data: string }; ratio: number }> {
  // normalizeImage uprights (EXIF) and downsizes, so the request stays small
  const blob = await normalizeImage(dataUrlToBlob(dataUrl))
  const bmp = await createImageBitmap(blob)
  const ratio = bmp.width / bmp.height
  bmp.close()
  const url = await blobToDataUrl(blob)
  return { inline_data: { mime_type: blob.type || 'image/jpeg', data: url.slice(url.indexOf(',') + 1) }, ratio }
}

function nearestAspect(ratio: number): string {
  let best: string = '3:4'
  let diff = Infinity
  for (const a of ASPECTS) {
    const [w, h] = a.split(':').map(Number)
    const d = Math.abs(Math.log(w / h / ratio))
    if (d < diff) [best, diff] = [a, d]
  }
  return best
}

export interface NanoBananaInput {
  apiKey: string
  model: string
  /** the user's photo; without one the garment is shown on a mannequin (see mannequinPrompt) */
  personDataUrl?: string
  garmentDataUrl: string
  prompt: string
  signal?: AbortSignal
}

interface GeminiPart {
  text?: string
  thought?: boolean
  inlineData?: { mimeType: string; data: string }
  inline_data?: { mime_type: string; data: string }
}

/** Returns the generated image as a data URL. */
export async function runNanoBanana(input: NanoBananaInput): Promise<string> {
  const person = input.personDataUrl ? await inline(input.personDataUrl) : null
  const garment = await inline(input.garmentDataUrl)
  const images = person ? [{ inline_data: person.inline_data }, { inline_data: garment.inline_data }] : [{ inline_data: garment.inline_data }]
  const res = await fetch(`${API}/${encodeURIComponent(input.model)}:generateContent`, {
    method: 'POST',
    headers: { 'x-goog-api-key': input.apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: input.prompt }, ...images] }],
      generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: person ? nearestAspect(person.ratio) : '3:4' } },
    }),
    signal: input.signal,
  })
  const body = (await res.json().catch(() => null)) as {
    error?: { message?: string; status?: string }
    candidates?: { content?: { parts?: GeminiPart[] }; finishReason?: string }[]
    promptFeedback?: { blockReason?: string }
  } | null
  if (!res.ok) throw new Error(friendlyError(res.status, body?.error?.message ?? '', input.model))
  if (body?.promptFeedback?.blockReason) throw new Error(`Gemini blocked the request (${body.promptFeedback.blockReason}). Try a different photo.`)
  const cand = body?.candidates?.[0]
  const parts = (cand?.content?.parts ?? []).filter((p) => !p.thought)
  const img = parts.map((p) => p.inlineData ?? (p.inline_data && { mimeType: p.inline_data.mime_type, data: p.inline_data.data })).filter(Boolean).pop()
  if (!img) {
    const why = cand?.finishReason && cand.finishReason !== 'STOP' ? ` (${cand.finishReason})` : ''
    const text = parts.map((p) => p.text).filter(Boolean).join(' ').slice(0, 200)
    throw new Error(`Gemini returned no image${why}.${text ? ` It said: “${text}”` : ''}`)
  }
  return `data:${img.mimeType || 'image/png'};base64,${img.data}`
}

function friendlyError(status: number, msg: string, model: string): string {
  if (status === 400 && /api key/i.test(msg)) return 'Your Gemini API key is not valid. Check it in Spotlight Settings.'
  if (status === 402)
    return 'Your Gemini API credit is used up. Add prepaid credit (or enable billing) for this key’s project at ai.studio/projects, then try again.'
  if (status === 403) return `Gemini refused the request (403): ${msg || 'check that your API key has the Gemini API enabled.'}`
  if (status === 404) return `The model “${model}” isn’t available to your key. Pick another model in Spotlight Settings.`
  if (status === 429) return 'Gemini rate limit or quota reached. Wait a minute, or check billing for your API key.'
  return `Gemini error ${status}${msg ? `: ${msg}` : ''}`
}

// ─── "Something look wrong?" feedback ────────────────────────────────────────

export type Issue = 'colour' | 'details' | 'length' | 'fit' | 'old-clothes' | 'body'

export interface Feedback {
  issues: Issue[]
  /** what the user typed (optional) */
  note: string
}

export function issueLabel(issue: Issue, fit: FitKey): string {
  const labels: Record<Issue, string> = {
    colour: 'Wrong colour',
    details: 'Missing details',
    length: 'Wrong length',
    fit: `Doesn’t look ${fit}`,
    'old-clothes': 'Old clothes still showing',
    body: 'My face or body changed',
  }
  return labels[issue]
}
export const ISSUES: Issue[] = ['colour', 'details', 'length', 'fit', 'old-clothes', 'body']

/** Adds what went wrong last time to the prompt. */
export function withFeedback(prompt: string, category: Category, fit: FitKey, fb: Feedback | undefined): string {
  if (!fb || (!fb.issues.length && !fb.note.trim())) return prompt
  const k = kindOf(category)
  const what = k === 'top' ? 'top' : k === 'bottom' ? 'bottoms' : 'dress or one-piece'
  const fixes: Record<Issue, string> = {
    colour: 'Match the garment’s colour and shade exactly to the second image.',
    details: 'Include every design detail of the garment from the second image: ruffles, layers, tiers, pleats, pockets, buttons, prints and trims.',
    length: 'Keep the garment’s own length exactly as shown in the second image.',
    fit: `Make the ${fit} fit clearly visible, exactly as described above.`,
    'old-clothes': `Fully replace the person’s current ${what}: no part of it may remain visible.`,
    body: 'Do not change the person’s face, body shape, proportions or pose at all.',
  }
  const lines = fb.issues.map((i) => fixes[i])
  const note = fb.note.trim().slice(0, 300)
  if (note) lines.push(`The user also said: "${note}"`)
  return `${prompt} A previous attempt had problems. Fix them in this image: ${lines.join(' ')}`
}
