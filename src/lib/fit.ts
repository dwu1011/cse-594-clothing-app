// Size recommendation — pure functions, no DOM / chrome APIs.
//
// Retailer size charts almost always list BODY measurements per size ("fits waist 29–30 in"),
// so for body charts we check where the user's measurement falls in each size's range.
// Garment charts (laid-flat / product measurements) are compared by ease = garment − body.
// Without a chart we start from the user's usual size and shift by what shoppers say about fit.

import type { Area, Category, FitLabel, PreferredFit, ProductInfo, SizeChart } from './types'
import { lengthOf, normalizeSize, sameSize, sizeRank, sizeSystem } from './sizes'

export interface Measurements {
  chest?: number
  waist?: number
  hips?: number
  inseam?: number
}

export interface Correction {
  id: string
  area: Area
  /** inches added to the user's body measurement for this area (+ = "my body is bigger than the preview") */
  delta: number
  label: string
}

export interface Profile {
  heightIn?: number
  usualSize: { tops?: string; bottoms?: string }
  measurements: Measurements
  preferredFit: PreferredFit
  photo?: string
  photoSource?: 'camera' | 'upload'
  corrections: Correction[]
}

export type RowLabel = FitLabel | 'Short' | 'Long'

export interface FitRow {
  area: Area
  label: RowLabel | null
  estimated: boolean
}

export interface SizeFit {
  label: string
  available: boolean
  rows: FitRow[]
  /** lower is better */
  score: number
}

export interface Recommendation {
  size: string | null
  confidence: 'Very sure' | 'Fairly sure' | 'Not sure'
  basis: 'chart' | 'usual-size' | 'none'
  why: string
  sizes: SizeFit[]
  /** one-line "what to expect", e.g. "More room at the hips, looser waist" */
  expect: string
}

export const EMPTY_PROFILE: Profile = {
  usualSize: {},
  measurements: {},
  preferredFit: 'Regular',
  corrections: [],
}

const ORDER: FitLabel[] = ['Tight', 'Snug', 'Regular', 'Relaxed', 'Loose']
const PREF_INDEX: Record<PreferredFit, number> = { Snug: 1, Regular: 2, Relaxed: 3 }

export function areasFor(category: Category): Area[] {
  if (category === 'tops') return ['chest', 'waist', 'length']
  if (category === 'one-pieces') return ['chest', 'waist', 'hips']
  return ['waist', 'hips', 'inseam']
}

export function areaName(a: Area): string {
  return { chest: 'Chest', waist: 'Waist', hips: 'Hips', inseam: 'Length', length: 'Length', shoulders: 'Shoulders', sleeve: 'Sleeve' }[a]
}

function effective(profile: Profile, area: Area): number | undefined {
  const base = profile.measurements[area as keyof Measurements]
  if (base == null) return undefined
  const delta = profile.corrections.filter((c) => c.area === area).reduce((s, c) => s + c.delta, 0)
  return base + delta
}

function correctionShift(profile: Profile, area: Area): number {
  return profile.corrections.filter((c) => c.area === area).reduce((s, c) => s + Math.sign(c.delta), 0)
}

/** Body chart: where does the user's measurement sit in the size's range? */
function labelBody(m: number, [lo, hi]: [number, number]): FitLabel {
  if (hi - lo < 0.3) {
    // single value per size ("29 in") → treat as ±0.5 in
    lo -= 0.5
    hi += 0.5
  }
  if (m > hi) return m - hi > 1 ? 'Tight' : 'Snug'
  if (m < lo) return lo - m > 2 ? 'Loose' : 'Relaxed'
  return 'Regular'
}

/** Garment chart: ease = garment − body. */
function labelGarment(m: number, [lo, hi]: [number, number]): FitLabel {
  const ease = (lo + hi) / 2 - m
  if (ease < 0) return 'Tight'
  if (ease < 1.5) return 'Snug'
  if (ease < 4) return 'Regular'
  if (ease < 7) return 'Relaxed'
  return 'Loose'
}

function lengthLabel(garmentInseam: number, userInseam: number): RowLabel {
  const d = garmentInseam - userInseam
  if (d > 1.5) return 'Long'
  if (d < -1) return 'Short'
  return 'Regular'
}

/** Product-level inseam from the title ("31\" Inseam") or from a waist×length size. */
function productInseam(product: ProductInfo, size: string): number | null {
  const fromSize = lengthOf(size)
  if (fromSize) return fromSize
  const m = /(\d{2}(?:\.\d)?)\s*(?:"|″|in(?:ch)?)?\s*inseam/i.exec(product.title)
  return m ? Number(m[1]) : null
}

/** Waist in inches for waist-numbered sizes ("31", "31 in", "31x32"); null for alpha or small numeric sizes (0–20). */
function waistSizeOf(label: string): number | null {
  const m = /^(\d{2})(?:X\d{2})?$/.exec(normalizeSize(label))
  const n = m ? Number(m[1]) : NaN
  return n >= 23 && n <= 48 ? n : null
}

function chartRowFor(chart: SizeChart, size: string) {
  const key = Object.keys(chart.rows).find((k) => sameSize(k, size))
  return key ? chart.rows[key] : undefined
}

function scoreRows(rows: FitRow[], pref: PreferredFit): number {
  const target = PREF_INDEX[pref]
  let s = 0
  for (const r of rows) {
    if (!r.label) continue
    if (r.label === 'Short' || r.label === 'Long') {
      s += 0.5
      continue
    }
    const i = ORDER.indexOf(r.label)
    s += Math.abs(i - target)
    if (r.label === 'Tight') s += 3 // never recommend something tight
  }
  return s
}

const OFFSET_LABEL = (o: number): FitLabel => (o <= -2 ? 'Tight' : o === -1 ? 'Snug' : o === 0 ? 'Regular' : o === 1 ? 'Relaxed' : 'Loose')

function sortedSizes(product: ProductInfo) {
  const list = product.sizes.length
    ? product.sizes
    : Object.keys(product.sizeChart?.rows ?? {}).map((label) => ({ label, available: true }))
  return [...list].sort((a, b) => (sizeRank(a.label) ?? 0) - (sizeRank(b.label) ?? 0))
}

/** Map the user's usual size onto this product's size list. */
function matchUsualSize(profile: Profile, product: ProductInfo, sizes: { label: string }[]): string | null {
  const usual = product.category === 'tops' ? profile.usualSize.tops : profile.usualSize.bottoms ?? profile.usualSize.tops
  if (sizes.length === 0) return null
  if (usual) {
    const exact = sizes.find((s) => sameSize(s.label, usual))
    if (exact) return exact.label
    // alpha usual size on a numeric (US women's 00–20) size list: XS≈0–2, S≈2–4, M≈6–8, L≈10–12, XL≈14–16
    const ALPHA_TO_NUM: Record<string, number> = { XXS: 0, XS: 1, S: 3, M: 7, L: 11, XL: 15, XXL: 19, '3XL': 22 }
    const nu = ALPHA_TO_NUM[normalizeSize(usual)]
    const numeric = sizes.filter((s) => /^\d{1,2}$/.test(normalizeSize(s.label)) && Number(normalizeSize(s.label)) <= 24)
    if (nu != null && numeric.length >= 3 && numeric.length === sizes.length) {
      return numeric.reduce((best, s) => (Math.abs(Number(normalizeSize(s.label)) - nu) < Math.abs(Number(normalizeSize(best.label)) - nu) ? s : best)).label
    }
    const sys = sizeSystem(usual)
    const ur = sizeRank(usual)
    const same = sizes.filter((s) => sizeSystem(s.label) === sys)
    if (sys && ur != null && same.length) {
      return same.reduce((best, s) => (Math.abs((sizeRank(s.label) ?? 0) - ur) < Math.abs((sizeRank(best.label) ?? 0) - ur) ? s : best)).label
    }
  }
  // waist-numbered bottoms (23–43): denim size ≈ body waist − 1
  const waist = effective(profile, 'waist')
  if (waist && product.category !== 'tops' && sizes.every((s) => /^\d{2}(X\d{2})?$/.test(normalizeSize(s.label)))) {
    const target = Math.round(waist) - 1
    return sizes.reduce((best, s) => (Math.abs((sizeRank(s.label) ?? 0) - target) < Math.abs((sizeRank(best.label) ?? 0) - target) ? s : best)).label
  }
  return null
}

export function recommend(profile: Profile, product: ProductInfo): Recommendation {
  const sizes = sortedSizes(product)
  const areas = areasFor(product.category)
  const chart = product.sizeChart?.kind === 'body' ? product.sizeChart : undefined // body measurements ↔ body chart only

  // ── chart path ──
  const chartAreas = chart
    ? areas.filter((a) => a !== 'inseam' && effective(profile, a) != null && sizes.some((s) => chartRowFor(chart, s.label)?.[a]))
    : []
  if (chart && chartAreas.length) {
    const fits: SizeFit[] = sizes.map((s) => {
      const row = chartRowFor(chart, s.label)
      const rows: FitRow[] = areas.map((a) => {
        if (a === 'inseam') {
          const gi = productInseam(product, s.label)
          const ui = effective(profile, 'inseam')
          return { area: a, label: gi && ui ? lengthLabel(gi, ui) : null, estimated: false }
        }
        const m = effective(profile, a)
        const range = row?.[a]
        if (m == null || !range) return { area: a, label: null, estimated: false }
        return { area: a, label: chart.kind === 'garment' ? labelGarment(m, range) : labelBody(m, range), estimated: false }
      })
      const known = rows.filter((r) => r.label).length
      const score = row ? scoreRows(rows, profile.preferredFit) + (s.available ? 0 : 0.5) + (known ? 0 : 99) : 99
      return { label: s.label, available: s.available, rows, score }
    })
    const ranked = fits.filter((f) => f.score < 99).sort((a, b) => a.score - b.score || Number(b.available) - Number(a.available))
    const best = ranked[0]
    if (best) {
      const dev = best.score - (best.available ? 0 : 0.5)
      const confidence = dev === 0 ? 'Very sure' : dev <= 1.5 ? 'Fairly sure' : 'Not sure'
      const parts = chartAreas.map((a) => {
        const r = chartRowFor(chart, best.label)?.[a]
        return r ? `your ${fmt(effective(profile, a)!)} in ${areaName(a).toLowerCase()} ${r[0] === r[1] ? `vs ${fmt(r[0])} in` : `fits its ${fmt(r[0])}–${fmt(r[1])} in range`}` : ''
      }).filter(Boolean)
      const fitNote = product.fitSummary ? ` ${product.fitSummary.detail}.` : ''
      return {
        size: best.label,
        confidence,
        basis: 'chart',
        why: `Based on ${product.site}'s size chart: ${parts.join('; ')}, matching your ${profile.preferredFit.toLowerCase()} fit preference.${fitNote}`,
        sizes: fits,
        expect: expectText(best.rows),
      }
    }
  }

  // ── usual-size path ──
  const usual = matchUsualSize(profile, product, sizes)
  if (usual) {
    const runsShift = product.fitSummary && product.fitSummary.strength >= 0.5 ? (product.fitSummary.runs === 'small' ? 1 : product.fitSummary.runs === 'large' ? -1 : 0) : 0
    const ui = sizes.findIndex((s) => s.label === usual)
    const target = Math.min(sizes.length - 1, Math.max(0, ui + runsShift))
    const fits: SizeFit[] = sizes.map((s, i) => {
      const offset = i - target
      const rows: FitRow[] = areas.map((a) => {
        if (a === 'inseam') {
          const gi = productInseam(product, s.label)
          const u = effective(profile, 'inseam')
          return { area: a, label: gi && u ? lengthLabel(gi, u) : null, estimated: false }
        }
        if (a === 'length') return { area: a, label: null, estimated: true }
        return { area: a, label: OFFSET_LABEL(offset - correctionShift(profile, a)), estimated: true }
      })
      return { label: s.label, available: s.available, rows, score: scoreRows(rows, profile.preferredFit) + (s.available ? 0 : 0.5) }
    })
    let pick = fits[target]
    if (!pick.available) {
      const alt = fits.filter((f) => f.available).sort((a, b) => a.score - b.score)[0]
      if (alt) pick = alt
    }
    const shiftNote =
      runsShift > 0 ? ` Shoppers say it runs small, so we went one size up.` : runsShift < 0 ? ` Shoppers say it runs large, so we went one size down.` : product.fitSummary ? ` ${product.fitSummary.detail}.` : ''
    return {
      size: pick.label,
      confidence: product.fitSummary ? 'Fairly sure' : 'Not sure',
      basis: 'usual-size',
      why: `No size chart on this page, so this is based on your usual size (${usual}).${shiftNote}`,
      sizes: fits,
      expect: expectText(pick.rows),
    }
  }

  return {
    size: null,
    confidence: 'Not sure',
    basis: 'none',
    why: sizes.length
      ? 'We couldn’t match your usual size to this product’s sizes and there’s no size chart on the page.'
      : 'We couldn’t find this product’s sizes on the page.',
    sizes: sizes.map((s) => ({ label: s.label, available: s.available, rows: areas.map((a) => ({ area: a, label: null, estimated: true })), score: 0 })),
    expect: '',
  }
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1)
}

function expectText(rows: FitRow[]): string {
  const bits = rows
    .filter((r) => r.label && r.label !== 'Regular')
    .map((r) => {
      const name = areaName(r.area).toLowerCase()
      switch (r.label) {
        case 'Tight': return `tight ${name}`
        case 'Snug': return `snug ${name}`
        case 'Relaxed': return `more room at the ${name}`
        case 'Loose': return `loose ${name}`
        case 'Short': return 'runs short on you'
        case 'Long': return 'runs long on you'
        default: return ''
      }
    })
    .filter(Boolean)
  if (!bits.length) return 'A regular fit all over'
  const s = bits.join(', ')
  return s[0].toUpperCase() + s.slice(1)
}

/** Fit words for the try-on model's garment description. */
export function fitDescription(rows: FitRow[]): string {
  const labels = rows.map((r) => r.label).filter(Boolean)
  if (labels.includes('Tight') || labels.includes('Snug')) return 'snug fit'
  if (labels.includes('Loose')) return 'loose oversized fit'
  if (labels.includes('Relaxed')) return 'relaxed fit'
  return 'regular fit'
}

// ─── Size → how big the garment should look in the preview ─────────────────────
export interface SizeScale {
  /** horizontal scale of the garment area (1 = fits like the person's current clothes) */
  fx: number
  /** vertical scale of the garment's length below its top edge */
  fy: number
  /** short human description used in captions and the try-on prompt */
  words: string
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/**
 * How much bigger/smaller this size should look on the user, from the size guide when there is one
 * (size's measurement midpoint vs the user's body), otherwise one step ≈ 6% per size.
 * Differences are exaggerated ×2.5 so a 1–2 inch change is visible in a small preview.
 */
export function sizeScale(profile: Profile, product: ProductInfo, size: string): SizeScale {
  const sizes = sortedSizes(product)
  const idx = sizes.findIndex((s) => s.label === size)
  const areas: Area[] = product.category === 'tops' ? ['chest', 'waist'] : product.category === 'one-pieces' ? ['chest', 'waist', 'hips'] : ['waist', 'hips']
  const chart = product.sizeChart
  let fx: number | null = null

  if (chart) {
    const row = chartRowFor(chart, size)
    const ratios: number[] = []
    for (const a of areas) {
      const m = effective(profile, a)
      const r = row?.[a]
      if (m == null || !r) continue
      const mid = (r[0] + r[1]) / 2
      // body chart: the size is meant for a body of `mid`; garment chart: subtract typical ease (~3 in)
      const meantFor = chart.kind === 'garment' ? mid - 3 : mid
      ratios.push(meantFor / m)
    }
    if (ratios.length) {
      const avg = ratios.reduce((s, x) => s + x, 0) / ratios.length
      fx = 1 + (avg - 1) * 2.5
    }
  }
  if (fx == null) {
    // no usable chart/measurements: count size steps from the recommended size, or — if there is no
    // recommendation yet (no usual size entered) — from a middle size (M, or the middle of the list)
    const rec = recommend(profile, product)
    let ri = sizes.findIndex((s) => s.label === rec.size)
    if (ri < 0) ri = sizes.findIndex((s) => normalizeSize(s.label) === 'M')
    if (ri < 0) ri = Math.floor((sizes.length - 1) / 2)
    const steps = idx >= 0 ? idx - ri : 0
    fx = 1 + steps * 0.07
  }
  fx = clamp(fx, 0.86, 1.45)
  // bigger sizes are also a little longer (tops/dresses); trousers keep their stated inseam
  const fy = product.category === 'bottoms' ? 1 : clamp(1 + (fx - 1) * 0.35, 0.95, 1.15)
  const words = fx >= 1.25 ? 'very loose oversized fit' : fx >= 1.08 ? 'loose relaxed fit' : fx <= 0.93 ? 'tight fit, fabric stretched across the body' : fx <= 0.97 ? 'snug fitted' : 'regular fit'
  return { fx: Math.round(fx * 100) / 100, fy: Math.round(fy * 100) / 100, words }
}

// ─── Size → fit-edit prompt (for prompt-based image editors) ──────────────────
export interface FitGap {
  area: Area
  /** inches: + = the size is bigger than your body there, − = smaller */
  inches: number
  source: 'chart' | 'size steps' | 'title'
}

export interface FitPrompt {
  /** null when the size fits — the try-on render is shown unchanged */
  prompt: string | null
  gaps: FitGap[]
  /** short human summary, e.g. "waist +4 in · length +2 in" */
  summary: string
}

const r1 = (n: number) => Math.round(n * 2) / 2 // nearest half inch

/** How much bigger/smaller this size is than the user, per area, from the size guide (or size steps). */
export function fitGaps(profile: Profile, product: ProductInfo, size: string): FitGap[] {
  const sizes = sortedSizes(product)
  const areas: Area[] = product.category === 'tops' ? ['chest', 'waist'] : product.category === 'one-pieces' ? ['chest', 'waist', 'hips'] : ['waist', 'hips']
  const gaps: FitGap[] = []
  const chart = product.sizeChart
  const row = chart ? chartRowFor(chart, size) : undefined
  for (const a of areas) {
    const m = effective(profile, a)
    const range = row?.[a]
    if (m == null || !range || !chart) continue
    const mid = (range[0] + range[1]) / 2
    // body chart: the size is made for a body of `mid`; garment chart: remove ~3 in of normal ease
    gaps.push({ area: a, inches: r1((chart.kind === 'garment' ? mid - 3 : mid) - m), source: 'chart' })
  }
  if (!gaps.length) {
    // no chart or no measurements: ~2 in of circumference per size step from the recommended (or middle) size
    const rec = recommend(profile, product)
    let ri = sizes.findIndex((s) => s.label === rec.size)
    if (ri < 0) ri = sizes.findIndex((s) => normalizeSize(s.label) === 'M')
    if (ri < 0) ri = Math.floor((sizes.length - 1) / 2)
    const idx = sizes.findIndex((s) => s.label === size)
    const steps = idx >= 0 ? idx - ri : 0
    if (steps) gaps.push({ area: product.category === 'tops' ? 'chest' : 'waist', inches: steps * 2, source: 'size steps' })
  }
  if (product.category === 'bottoms') {
    const gi = productInseam(product, size)
    const ui = effective(profile, 'inseam')
    if (gi && ui) gaps.push({ area: 'inseam', inches: r1(gi - ui), source: 'title' })
  }
  return gaps
}

function garmentNoun(product: ProductInfo): string {
  const t = product.title.toLowerCase()
  for (const n of ['jeans', 'shorts', 'skirt', 'leggings', 'joggers', 'trousers', 'chinos', 'dress', 'jumpsuit', 'hoodie', 'sweater', 'sweatshirt', 'jacket', 'blouse', 'polo', 'tank top', 't-shirt', 'tee', 'shirt']) {
    if (t.includes(n.replace(/s$/, '')) || t.includes(n)) return n === 'tee' ? 't-shirt' : n
  }
  return product.category === 'bottoms' ? 'pants' : product.category === 'one-pieces' ? 'dress' : 'top'
}

function clause(category: Category, g: FitGap): string | null {
  const d = g.inches
  const n = Math.abs(d)
  if (g.area === 'inseam') {
    if (d >= 2) return `the legs are about ${n} inches too long, so the hems pile up and pool over the shoes`
    if (d <= -2) return `the legs are about ${n} inches too short, so the hems end above the ankles`
    return null
  }
  if (category === 'tops' && (g.area === 'chest' || g.area === 'waist')) {
    if (g.area === 'waist') return null // chest drives how a top fits
    if (d >= 4) return `it is about ${n} inches too wide in the chest: the shoulder seams drop down onto the upper arms, the sleeves hang long and loose, the body is boxy and baggy with extra fabric, and the hem hangs low over the hips`
    if (d >= 2) return `it is about ${n} inches roomy in the chest: relaxed through the body with slightly dropped shoulders`
    if (d <= -4) return `it is about ${n} inches too small in the chest: the fabric is stretched tight across the chest and shoulders with pulling creases, the sleeves squeeze the upper arms, and the hem rides up above the waistband`
    if (d <= -2) return `it is about ${n} inches tight in the chest: the fabric stretches across the chest and the sleeves hug the arms`
    return null
  }
  if (g.area === 'waist') {
    if (d >= 4) return `the waistband is about ${n} inches too big, so it gapes away from the body and the fabric bunches and gathers under the belt`
    if (d >= 2) return `the waist is about ${n} inches loose, with a small gap at the back of the waistband`
    if (d <= -4) return `the waist is about ${n} inches too small: the button strains to close, the waistband digs in, and the fabric pulls into tight horizontal creases`
    if (d <= -2) return `the waist is about ${n} inches too small, so the waistband pulls tight and digs in slightly`
    return null
  }
  if (g.area === 'hips') {
    if (d >= 3) return `the hips and thighs are about ${n} inches too big, so the seat and legs hang loose and baggy with extra fabric`
    if (d <= -3) return `the hips are about ${n} inches too small, so the fabric is stretched tight across the hips and thighs with strain creases`
    return null
  }
  if (g.area === 'chest') {
    if (d >= 4) return `the bodice is about ${n} inches too big and hangs loose and shapeless`
    if (d <= -4) return `the bodice is about ${n} inches too small and pulls tight across the chest`
    return null
  }
  return null
}

export function fitPrompt(profile: Profile, product: ProductInfo, size: string): FitPrompt {
  const gaps = fitGaps(profile, product, size)
  const noun = garmentNoun(product)
  const clauses = gaps.map((g) => clause(product.category, g)).filter((c): c is string => !!c)
  const summary = gaps.length
    ? gaps.map((g) => `${areaName(g.area).toLowerCase()} ${g.inches > 0 ? '+' : ''}${g.inches} in`).join(' · ') + (gaps[0].source === 'size steps' ? ' (estimated from size steps)' : '')
    : 'no size-guide data'
  if (!clauses.length) return { prompt: null, gaps, summary }
  const plural = /s$/.test(noun) // jeans, pants, shorts…
  const prompt =
    `Change only how the ${noun} ${plural ? 'fit' : 'fits'} the person: ${clauses.join('; ')}. ` +
    `Keep the person's face, hair, body shape, pose, the background, the lighting, and the ${noun}${plural ? "'" : "'s"} color, fabric, print and details exactly the same.`
  return { prompt, gaps, summary }
}

/**
 * Pants: how much to stretch the product photo for this size (Leffa copies the garment's cut).
 * Width = average of (size's waist/hips ÷ yours); length = product inseam ÷ yours. No exaggeration.
 */
export function pantsScale(profile: Profile, product: ProductInfo, size: string): { fx: number; fy: number; target: { label: string; inches: number }[] } {
  const gaps = fitGaps(profile, product, size)
  const ratios: number[] = []
  for (const g of gaps) {
    if (g.area !== 'waist' && g.area !== 'hips') continue
    const m = effective(profile, g.area) ?? (g.area === 'waist' ? 32 : 40) // size-step estimates: assume an average body
    ratios.push(1 + g.inches / m)
  }
  const fx = ratios.length ? clamp(ratios.reduce((s, r) => s + r, 0) / ratios.length, 0.8, 1.4) : 1
  const inseam = gaps.find((g) => g.area === 'inseam')
  const userInseam = effective(profile, 'inseam') ?? 30
  const fy = inseam ? clamp(1 + inseam.inches / userInseam, 0.85, 1.2) : 1
  return {
    fx: Math.round(fx * 1000) / 1000,
    fy: Math.round(fy * 1000) / 1000,
    target: gaps.map((g) => ({ label: g.area === 'inseam' ? 'length' : g.area, inches: g.inches })),
  }
}

// ─── Three fits: Slim / Regular / Oversized size ranges (docs/three-fits.md §6) ──
export type FitKey = 'slim' | 'regular' | 'oversized'
export const FIT_KEYS: FitKey[] = ['slim', 'regular', 'oversized']
export const FIT_LABEL: Record<FitKey, string> = { slim: 'Slim', regular: 'Regular', oversized: 'Oversized' }
/** room (inches) the image aims for when choosing the representative size */
export const FIT_TARGET: Record<FitKey, number> = { slim: -1.5, regular: 0, oversized: 4 }
export const FIT_FOR_PREF: Record<PreferredFit, FitKey> = { Snug: 'slim', Regular: 'regular', Relaxed: 'oversized' }

export interface FitBands {
  slim: [number, number]
  regular: [number, number]
  oversized: [number, number]
}

export function fitBands(category: Category): FitBands {
  return { slim: [-3, -0.5], regular: [-0.5, 1], oversized: [1, category === 'bottoms' ? 6 : 8] }
}

export interface FitSizeRow {
  size: string
  available: boolean
  chart?: Partial<Record<Area, [number, number]>>
  /** inches of room per area (+ = the size is bigger than you), after the review shift */
  room: Partial<Record<Area, number>>
  /** the room that decides the fit (tops: chest; bottoms: tightest of waist/hips once the waist is wearable; dresses: tightest area) */
  deciding: number | null
  fit: FitKey | null
  note?: string
}

export interface FitRange {
  sizes: string[]
  label: string
  empty: boolean
  caveat?: string
  /** why no size gives this fit (only when empty) */
  whyEmpty?: string
  /** representative size shown in the image (null = illustration at the target room) */
  rep: string | null
  repRoom: Partial<Record<Area, number>>
}

export interface FitRanges {
  slim: FitRange
  regular: FitRange
  oversized: FitRange
  basis: 'chart' | 'usual-size' | 'none'
  estimated: boolean
  chartKind?: 'body' | 'garment'
  areas: Area[]
  measurements: Partial<Record<Area, number>>
  measurementSource: 'you' | 'usual size' | 'none'
  usual?: string
  step: number
  reviewShiftIn: number
  rows: FitSizeRow[]
  unranked: string[]
  bands: FitBands
}

const r2 = (n: number) => Math.round(n * 2) / 2

function fitAreas(category: Category): Area[] {
  return category === 'tops' ? ['chest', 'waist'] : category === 'one-pieces' ? ['chest', 'waist', 'hips'] : ['waist', 'hips']
}

/** Edge-based room: 0 inside the size's body range, else distance to the nearest edge (+ = size is bigger). */
function bodyRoom(m: number, [lo, hi]: [number, number]): number {
  if (hi - lo < 0.3) {
    lo -= 0.5
    hi += 0.5
  }
  if (m > hi) return hi - m
  if (m < lo) return lo - m
  return 0
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b)
  return s.length ? s[Math.floor(s.length / 2)] : 0
}

function stepFallback(label: string | undefined): number {
  const sys = label ? sizeSystem(label) : null
  if (sys === 'alpha') return 2.5
  if (label && /^\d{2}(X\d{2})?$/.test(normalizeSize(label)) && Number(normalizeSize(label).slice(0, 2)) >= 23) return 1 // waist sizes
  return 1.5
}

function rangeLabel(all: { label: string }[], picked: string[]): string {
  if (!picked.length) return ''
  if (picked.length === 1) return picked[0]
  const idx = picked.map((p) => all.findIndex((s) => s.label === p))
  const contiguous = idx.every((v, i) => i === 0 || v === idx[i - 1] + 1)
  return contiguous ? `${picked[0]}–${picked[picked.length - 1]}` : picked.join(', ')
}

export function fitRanges(profile: Profile, product: ProductInfo): FitRanges {
  const areas = fitAreas(product.category)
  const bands = fitBands(product.category)
  const all = sortedSizes(product)
  const ranked = all.filter((s) => sizeRank(s.label) != null)
  const unranked = all.filter((s) => sizeRank(s.label) == null).map((s) => s.label)
  // body measurements are only ever compared with a BODY-measurement chart
  const chart = product.sizeChart?.kind === 'body' ? product.sizeChart : undefined
  const usualLabel = product.category === 'tops' ? profile.usualSize.tops : (profile.usualSize.bottoms ?? profile.usualSize.tops)

  // your measurements (raw; corrections are not applied)
  const measurements: Partial<Record<Area, number>> = {}
  for (const a of areas) {
    const v = profile.measurements[a as keyof Measurements]
    if (v != null) measurements[a] = v
  }
  let measurementSource: FitRanges['measurementSource'] = Object.keys(measurements).length ? 'you' : 'none'
  const usual = ranked.length ? matchUsualSize({ ...profile, corrections: [] }, product, ranked) ?? undefined : undefined
  if (measurementSource === 'none' && chart && usual) {
    // estimate your body from the chart row of your usual size
    const row = chartRowFor(chart, usual)
    for (const a of areas) if (row?.[a]) measurements[a] = (row[a]![0] + row[a]![1]) / 2
    if (Object.keys(measurements).length) measurementSource = 'usual size'
  }

  // review shift: half a size step × how strongly shoppers agree
  const primary = areas[product.category === 'bottoms' ? 1 : 0]
  let step = stepFallback(ranked[0]?.label)
  if (chart) {
    const mids = ranked.map((s) => chartRowFor(chart, s.label)?.[primary] ?? chartRowFor(chart, s.label)?.[areas[0]]).filter(Boolean) as [number, number][]
    const diffs = mids.slice(1).map((r, i) => (r[0] + r[1]) / 2 - (mids[i][0] + mids[i][1]) / 2).filter((d) => d > 0)
    if (diffs.length) step = median(diffs)
  }
  const fs = product.fitSummary
  const reviewShiftIn = fs && fs.runs !== 'true' ? r2((fs.runs === 'small' ? -0.5 : 0.5) * step * fs.strength) : 0

  const chartUsable = !!chart && areas.some((a) => measurements[a] != null && ranked.some((s) => chartRowFor(chart, s.label)?.[a]))
  const basis: FitRanges['basis'] = chartUsable ? 'chart' : usual ? 'usual-size' : 'none'
  const ui = usual ? ranked.findIndex((s) => s.label === usual) : -1

  const rows: FitSizeRow[] = ranked.map((s, i) => {
    const room: Partial<Record<Area, number>> = {}
    const chartRow = chart ? chartRowFor(chart, s.label) : undefined
    if (basis === 'chart' && chart) {
      for (const a of areas) {
        const m = measurements[a]
        let range = chartRow?.[a]
        if (m == null || !range) continue
        // a waist size ("31", "31 in", "31x32") inside a wider chart band (Everlane: M = 31–33") is that waist
        const w = a === 'waist' ? waistSizeOf(s.label) : null
        if (w != null && range[1] - range[0] > 1 && w >= range[0] - 0.5 && w <= range[1] + 0.5) range = [w - 0.5, w + 0.5]
        room[a] = r2(bodyRoom(m, range) + reviewShiftIn)
      }
    } else if (basis === 'usual-size') {
      room[primary] = r2((i - ui) * step + reviewShiftIn)
    }
    let deciding: number | null = null
    let note: string | undefined
    const defined = areas.map((a) => room[a]).filter((v): v is number => v != null)
    if (defined.length) {
      if (product.category === 'tops') deciding = room.chest ?? room.waist ?? null
      else if (product.category === 'bottoms') {
        const w = room.waist
        if (w != null && (w < -1 || w > 2)) note = w < -1 ? 'waist too small to close' : 'waist too loose to stay up'
        else deciding = Math.min(...defined) // the tightest of waist and hips decides
      } else deciding = Math.min(...defined)
    }
    let fit: FitKey | null = null
    if (deciding != null) {
      if (deciding >= bands.slim[0] && deciding < bands.slim[1]) fit = 'slim'
      else if (deciding >= bands.regular[0] && deciding <= bands.regular[1]) fit = 'regular'
      else if (deciding > bands.oversized[0] && deciding <= bands.oversized[1]) fit = 'oversized'
      else note = deciding < bands.slim[0] ? 'too small' : 'too big'
    }
    return { size: s.label, available: s.available, chart: chartRow, room, deciding, fit, note }
  })

  // Regular: only the closest 1 size (2 when both sit inside their range)
  const regs = rows.filter((r) => r.fit === 'regular')
  if (regs.length > 1) {
    const best = Math.min(...regs.map((r) => Math.abs(r.deciding!)))
    const keep = regs.filter((r) => Math.abs(r.deciding!) === best).slice(0, 2)
    for (const r of regs) if (!keep.includes(r)) {
      // slightly snug → slim, clearly roomy → oversized, otherwise between fits
      if (r.deciding! < 0 && r.deciding! >= bands.slim[0]) r.fit = 'slim'
      else if (r.deciding! > 0.5) r.fit = 'oversized'
      else {
        r.fit = null
        r.note = 'between regular and the next fit'
      }
    }
  }
  let regularCaveat: string | undefined
  if (basis !== 'none' && !rows.some((r) => r.fit === 'regular')) {
    const cands = rows.filter((r) => r.deciding != null)
    const nearest = cands.sort((a, b) => Math.abs(a.deciding!) - Math.abs(b.deciding!))[0]
    if (nearest) {
      nearest.fit = 'regular'
      regularCaveat = `Closest available size (${nearest.deciding! > 0 ? '+' : ''}${nearest.deciding} in ${nearest.deciding! > 0 ? 'roomy' : 'snug'})`
    }
  }

  /** Why no size lands in a Slim / Oversized range, in words (null when there is no simple reason). */
  const whyEmpty = (fit: FitKey): string | undefined => {
    if (basis === 'none' || fit === 'regular') return undefined
    const up = fit === 'oversized'
    const sign = (n: number) => `${n > 0 ? '+' : ''}${n} in`
    const waistNote = up ? 'waist too loose to stay up' : 'waist too small to close'
    const waistRow = rows.find((r) => r.note === waistNote)
    if (waistRow && !rows.some((r) => r.fit === fit))
      return up
        ? `Sizing up doesn’t work for these: ${waistRow.size} is already ${sign(waistRow.room.waist!)} at the waist, too loose to stay up. For a relaxed look, choose a relaxed or wide-leg cut in your regular size.`
        : `Sizing down doesn’t work for these: ${waistRow.size} is ${sign(waistRow.room.waist!)} at the waist, too small to close.`
    const decided = rows.filter((r) => r.deciding != null)
    if (!decided.length) return undefined
    const edge = up
      ? decided.reduce((b, r) => (r.deciding! > b.deciding! ? r : b))
      : decided.reduce((b, r) => (r.deciding! < b.deciding! ? r : b))
    const [lo, hi] = bands[fit]
    if (up && edge.deciding! <= lo) return `Even the largest size (${edge.size}) is only ${sign(edge.deciding!)} roomier than you — not enough for an oversized fit (more than +${lo} in).`
    if (!up && edge.deciding! >= hi) return `Even the smallest size (${edge.size}) isn’t snug on you (${sign(edge.deciding!)}).`
    const jump = rows.find((r) => r.note === (up ? 'too big' : 'too small'))
    if (jump) {
      const limit = up ? hi : lo
      return `The sizes jump past it: ${jump.size} is already ${sign(jump.deciding!)} (${up ? 'oversized stops at' : 'slim stops at'} ${sign(limit)}).`
    }
    return undefined
  }

  const make = (fit: FitKey): FitRange => {
    const inFit = rows.filter((r) => r.fit === fit)
    const sizes = inFit.map((r) => r.size)
    const rep = inFit.length
      ? inFit.reduce((b, r) => (Math.abs(r.deciding! - FIT_TARGET[fit]) < Math.abs(b.deciding! - FIT_TARGET[fit]) ? r : b))
      : null
    const synthetic: Partial<Record<Area, number>> = {}
    for (const a of areas) synthetic[a] = FIT_TARGET[fit]
    return {
      sizes,
      label: rangeLabel(ranked, sizes),
      empty: !sizes.length,
      caveat: fit === 'regular' ? regularCaveat : undefined,
      whyEmpty: sizes.length ? undefined : whyEmpty(fit),
      rep: rep?.size ?? null,
      repRoom: rep ? rep.room : synthetic,
    }
  }

  return {
    slim: make('slim'),
    regular: make('regular'),
    oversized: make('oversized'),
    basis,
    estimated: basis !== 'chart' || measurementSource !== 'you',
    chartKind: chart?.kind,
    areas,
    measurements,
    measurementSource,
    usual: usual ?? usualLabel,
    step: r2(step),
    reviewShiftIn,
    rows,
    unranked,
    bands,
  }
}

/**
 * Why there is no size range (ranges.basis === 'none'), in words, and whether adding details in About you can fix it.
 * Names only what this product can use: measurements its size guide lists, or the usual size that is compared.
 */
export function missingSizeInfo(profile: Profile, product: ProductInfo, ranges: FitRanges): { text: string; canAdd: boolean } {
  const kind = product.category === 'tops' || product.category === 'one-pieces' ? 'top' : 'bottom'
  if (!product.sizes.length) return { text: 'This page doesn’t list sizes, so Spotlight can’t recommend one.', canAdd: false }
  if (!ranges.rows.length)
    return { text: `Spotlight couldn’t read this product’s sizes (${product.sizes.slice(0, 4).map((s) => s.label).join(', ')}), so it can’t recommend one.`, canAdd: false }

  const chart = product.sizeChart?.kind === 'body' ? product.sizeChart : undefined
  const chartAreas = chart ? ranges.areas.filter((a) => Object.values(chart.rows).some((r) => r[a])) : []
  const names = (as: Area[]) => as.map(areaName).map((n) => n.toLowerCase()).join(' or ')
  const usualGiven = kind === 'top' ? profile.usualSize.tops : (profile.usualSize.bottoms ?? profile.usualSize.tops)
  const sizes = ranges.rows.map((r) => r.size)
  const sizeList = sizes.length > 4 ? `${sizes[0]}–${sizes[sizes.length - 1]}` : sizes.join(', ')

  if (usualGiven) {
    // you gave a usual size, but it isn't one of this product's sizes
    return chartAreas.length
      ? { text: `Your usual size (${usualGiven}) doesn’t match this product’s sizes (${sizeList}). Add your ${names(chartAreas)} measurement instead.`, canAdd: true }
      : { text: `Your usual size (${usualGiven}) doesn’t match this product’s sizes (${sizeList}). Add your usual ${kind} size in the same format.`, canAdd: true }
  }
  return chartAreas.length
    ? { text: `Add your ${names(chartAreas)} measurement or your usual ${kind} size to get a size range for each fit.`, canAdd: true }
    : { text: `This page has no size guide, so add your usual ${kind} size (like ${sizes[0]}) to get a size range for each fit.`, canAdd: true }
}

/** Rooms → gaps for the image renderers. */
export function roomToGaps(room: Partial<Record<Area, number>>): FitGap[] {
  return (Object.entries(room) as [Area, number][]).map(([area, inches]) => ({ area, inches, source: 'chart' as const }))
}

/** Pants: product-photo width stretch for a set of rooms (Leffa copies the cut). Length is not part of the fit. */
export function pantsScaleFromRoom(profile: Profile, room: Partial<Record<Area, number>>): { fx: number; fy: number } {
  const ratios: number[] = []
  for (const a of ['waist', 'hips'] as const) {
    const g = room[a]
    if (g == null) continue
    const m = profile.measurements[a] ?? (a === 'waist' ? 32 : 40)
    ratios.push(1 + g / m)
  }
  const fx = ratios.length ? clamp(ratios.reduce((s, r) => s + r, 0) / ratios.length, 0.8, 1.4) : 1
  return { fx: Math.round(fx * 1000) / 1000, fy: 1 }
}
