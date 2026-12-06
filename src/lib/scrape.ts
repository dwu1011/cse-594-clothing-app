// Product scraping, run inside the content script.
// Layers: structured data (JSON-LD) → small host adapters → generic DOM heuristics.
// Every field degrades independently; missing data is simply left undefined/empty.

import type { Area, Category, FitSummary, ProductInfo, Review, SelectSizeResult, SizeChart, SizeOption } from './types'
import { isSizeToken, normalizeSize, sameSize, sizeRank } from './sizes'

// ─── helpers ──────────────────────────────────────────────────────────────────
const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim()

type Json = Record<string, unknown>

function jsonLdNodes(): Json[] {
  const out: Json[] = []
  const visit = (d: unknown) => {
    if (Array.isArray(d)) d.forEach(visit)
    else if (d && typeof d === 'object') {
      const o = d as Json
      out.push(o)
      if (o['@graph']) visit(o['@graph'])
    }
  }
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      visit(JSON.parse(s.textContent || 'null'))
    } catch {
      // malformed JSON-LD
    }
  }
  return out
}

const isType = (o: Json, re: RegExp) => {
  const t = o['@type']
  return typeof t === 'string' ? re.test(t) : Array.isArray(t) && t.some((x) => typeof x === 'string' && re.test(x))
}

function firstImage(v: unknown): string | null {
  if (typeof v === 'string') return v
  if (Array.isArray(v)) return firstImage(v[0])
  if (v && typeof v === 'object') {
    const o = v as Json
    if (typeof o.url === 'string') return o.url
    if (typeof o.contentUrl === 'string') return o.contentUrl
  }
  return null
}

function isHidden(el: Element): boolean {
  return !!el.closest('header, nav, footer, [aria-hidden="true"]')
}

// ─── host adapters (only what generic logic misses) ──────────────────────────
interface Adapter {
  host: RegExp
  title?: string
  image?: () => string | null
  sizes?: () => SizeOption[]
  reviews?: string // selector of review containers
  fitWidget?: string
}

const ADAPTERS: Adapter[] = [
  {
    host: /(^|\.)amazon\./,
    title: '#productTitle',
    image: () => {
      const img = document.querySelector<HTMLImageElement>('#landingImage, #imgBlkFront')
      if (!img) return null
      const hi = img.getAttribute('data-old-hires')
      if (hi) return hi
      try {
        const dyn = JSON.parse(img.getAttribute('data-a-dynamic-image') || '{}') as Record<string, [number, number]>
        const best = Object.entries(dyn).sort((a, b) => b[1][0] - a[1][0])[0]
        if (best) return best[0]
      } catch {
        // ignore
      }
      return img.src
    },
    sizes: () => {
      const sel = document.querySelector<HTMLSelectElement>('#native_dropdown_selected_size_name')
      if (sel) {
        return [...sel.options]
          .filter((o) => o.value && o.value !== '-1' && !/select/i.test(o.text))
          .map((o) => ({ label: clean(o.text).replace(/\s*-?\s*(currently )?unavailable.*$/i, ''), available: !/unavailable/i.test(o.className + o.text) }))
      }
      const out: SizeOption[] = []
      for (const li of document.querySelectorAll('#inline-twister-row-size_name li, #variation_size_name li')) {
        const label = clean(li.querySelector('.swatch-title-text-display, .a-button-text, .a-size-base')?.textContent || li.textContent)
        if (!label || !isSizeToken(label) || out.some((o) => sameSize(o.label, label))) continue
        const cls = `${li.className} ${li.querySelector('.a-button, button')?.className ?? ''}`
        out.push({ label, available: !/unavailable|disabled/i.test(cls) })
      }
      return out
    },
    reviews: '[data-hook="review"]',
    fitWidget: '#fitRecommendationsSection, [data-hook="fit-recommendations"]',
  },
  { host: /(^|\.)uniqlo\.com$/, reviews: '[class*="review-list"] > *, [data-test*="review"]' },
  { host: /(^|\.)everlane\.com$/, reviews: '.yotpo-review', fitWidget: '.yotpo-bottom-line-question-wrapper-verti, .yotpo-header-container' },
]

const adapter = () => ADAPTERS.find((a) => a.host.test(location.hostname))

// ─── category ────────────────────────────────────────────────────────────────
export function categorize(text: string): Category {
  const t = text.toLowerCase()
  if (/\b(dress|jumpsuit|romper|overall|playsuit|gown)s?\b/.test(t)) return 'one-pieces'
  if (/\b(jeans?|pants?|trousers?|shorts?|skirts?|chinos?|leggings?|joggers?|sweatpants?|culottes?|slacks?)\b/.test(t)) return 'bottoms'
  if (/\b(shirt|tee|t-shirt|top|sweater|hoodie|sweatshirt|jacket|blouse|polo|cardigan|tank|coat|blazer|vest|henley|pullover|crewneck|turtleneck|camisole|bodysuit|parka|fleece)s?\b/.test(t)) return 'tops'
  return 'unknown'
}

// ─── sizes ───────────────────────────────────────────────────────────────────
const SIZE_EL_SELECTOR = 'button, [role="radio"], [role="option"], label, li, a, input[type="radio"]'

function elSizeText(el: Element): string {
  const own = clean(el.textContent)
  if (own && own.length <= 20) return own.replace(/\s*(sold out|unavailable|out of stock|low stock|only \d+ left)$/i, '')
  const aria = el.getAttribute('aria-label') || el.getAttribute('data-value') || el.getAttribute('value') || ''
  return clean(aria.replace(/^size\s*:?\s*/i, '').replace(/[,-]?\s*(sold out|unavailable|out of stock).*$/i, ''))
}

function isUnavailable(el: Element): boolean {
  const e = el as HTMLButtonElement
  if (e.disabled || el.getAttribute('aria-disabled') === 'true') return true
  const cls = `${el.className} ${el.parentElement?.className ?? ''}`
  if (/disabled|unavailable|sold-?out|\boos\b|out-of-stock|strike|crossed|is-empty/i.test(String(cls))) return true
  return /sold out|unavailable|out of stock/i.test(el.getAttribute('aria-label') || '')
}

function isSelected(el: Element): boolean {
  if (['aria-checked', 'aria-pressed', 'aria-selected'].some((a) => el.getAttribute(a) === 'true')) return true
  if ((el as HTMLInputElement).checked) return true
  const input = el.querySelector('input') || (el.tagName === 'LABEL' && (el as HTMLLabelElement).control)
  if (input && (input as HTMLInputElement).checked) return true
  return /(^|\s|-|_)(selected|active|checked|is-active|is-selected)(\s|$|-|_)/i.test(String(el.className))
}

/** Finds the group of elements that look like the product's size picker. */
function findSizeElements(): Element[] {
  const cands: Element[] = []
  for (const el of document.querySelectorAll(SIZE_EL_SELECTOR)) {
    if (isHidden(el) || el.closest('[class*="review" i], [id*="review" i], table')) continue
    if (el.querySelector(SIZE_EL_SELECTOR) && el.tagName !== 'LABEL') continue // prefer leaves
    if (!isSizeToken(elSizeText(el))) continue
    cands.push(el)
  }
  // group each candidate under its nearest ancestor (≤4 levels up) that holds ≥2 candidates;
  // handles per-chip wrappers like Uniqlo's <div class="size-chip-wrapper"><button>M</button>…</div>
  const groups = new Map<Element, Element[]>()
  for (const el of cands) {
    let anc = el.parentElement
    for (let depth = 0; anc && depth < 4; depth++, anc = anc.parentElement) {
      let n = 0
      for (const c of cands) if (c !== el && anc.contains(c)) n++
      if (n >= 1) break
    }
    if (!anc) continue
    const list = groups.get(anc) ?? []
    list.push(el)
    groups.set(anc, list)
  }
  let best: Element[] = []
  let bestScore = -Infinity
  for (const [parent, els] of groups) {
    if (els.length < 2) continue
    // what is this group labelled as? (classes, aria-label, fieldset legend, heading just before it)
    const label = [
      String(parent.className),
      String(els[0].parentElement?.className ?? ''),
      parent.getAttribute('aria-label') ?? '',
      parent.closest('fieldset')?.querySelector('legend')?.textContent ?? '',
      clean(parent.previousElementSibling?.textContent).slice(0, 40),
      clean(parent.parentElement?.previousElementSibling?.textContent).slice(0, 40),
    ].join(' ')
    const context = clean((parent.closest('fieldset, section, div[class*="size" i], [aria-label*="size" i]') ?? parent).textContent).slice(0, 300)
    const colorish = /colou?r|swatch/i.test(label) && !/size/i.test(label)
    const sizeHint = /size/i.test(label) ? 20 : /size/i.test(context) ? 8 : 0
    const alpha = els.some((e) => /[A-Z]/i.test(elSizeText(e))) ? 3 : 0
    const score = els.length + sizeHint + alpha - (colorish ? 30 : 0)
    if (score > bestScore) {
      bestScore = score
      best = els
    }
  }
  return best
}

function findSizeSelect(): HTMLSelectElement | null {
  for (const sel of document.querySelectorAll<HTMLSelectElement>('select')) {
    const name = `${sel.name} ${sel.id} ${sel.getAttribute('aria-label') ?? ''}`
    const opts = [...sel.options].filter((o) => isSizeToken(o.text))
    if (opts.length >= 2 && (/size/i.test(name) || opts.length >= sel.options.length - 1)) return sel
  }
  return null
}

function getSizes(product: Json | undefined): { sizes: SizeOption[]; selected?: string } {
  const ad = adapter()?.sizes?.()
  if (ad && ad.length) return { sizes: ad }

  const els = findSizeElements()
  if (els.length) {
    const seen = new Set<string>()
    const sizes: SizeOption[] = []
    let selected: string | undefined
    for (const el of els) {
      const label = elSizeText(el)
      const key = normalizeSize(label)
      if (seen.has(key)) continue
      seen.add(key)
      sizes.push({ label, available: !isUnavailable(el) })
      if (isSelected(el)) selected = label
    }
    return { sizes, selected }
  }

  const sel = findSizeSelect()
  if (sel) {
    return {
      sizes: [...sel.options].filter((o) => isSizeToken(o.text)).map((o) => ({ label: clean(o.text), available: !o.disabled })),
      selected: sel.selectedIndex >= 0 && isSizeToken(sel.options[sel.selectedIndex].text) ? clean(sel.options[sel.selectedIndex].text) : undefined,
    }
  }

  // JSON-LD variants: size field or "Name - 28" suffix
  const variants = (product?.hasVariant as Json[] | undefined) ?? []
  const sizes: SizeOption[] = []
  for (const v of variants) {
    // "Name - M", "Name | 28", "Name - 29 / 32" (waist / length: keep both, a "/" is not a separator here)
    const label = typeof v.size === 'string' ? v.size : (/\s[-–|]\s*([^-–|]+)$/.exec(String(v.name ?? ''))?.[1]?.trim() ?? '')
    if (!isSizeToken(label) || sizes.some((s) => sameSize(s.label, label))) continue
    const offers = (Array.isArray(v.offers) ? v.offers[0] : v.offers) as Json | undefined
    sizes.push({ label: clean(label), available: !/OutOfStock|SoldOut/i.test(String(offers?.availability ?? '')) })
  }
  return { sizes }
}

// ─── size chart ──────────────────────────────────────────────────────────────
function areaOf(text: string): Area | null {
  const t = text.toLowerCase()
  if (/sleeve/.test(t)) return 'sleeve'
  if (/chest|bust/.test(t)) return 'chest'
  if (/waist/.test(t)) return 'waist'
  if (/hip|seat/.test(t)) return 'hips'
  if (/inseam|inside leg|leg length/.test(t)) return 'inseam'
  if (/shoulder/.test(t)) return 'shoulders'
  if (/(body|front|back|total)?\s*length/.test(t)) return 'length'
  return null
}

const FRACTIONS: Record<string, number> = { '¼': 0.25, '½': 0.5, '¾': 0.75, '⅛': 0.125, '⅜': 0.375, '⅝': 0.625, '⅞': 0.875 }

/** "30 ¾ - 33" → [30.75, 33]; "24\"" → [24, 24]; "61-66 cm" → [61, 66]. Takes the first range only. */
export function parseRange(text: string): [number, number] | null {
  const num = String.raw`(\d+(?:[.,]\d+)?)(?:\s*([¼½¾⅛⅜⅝⅞]|\d\/\d))?`
  const m = new RegExp(`${num}(?:\\s*(?:-|–|—|to)\\s*${num})?`).exec(text)
  if (!m) return null
  const val = (n?: string, f?: string) => {
    if (!n) return NaN
    let v = Number(n.replace(',', '.'))
    if (f) v += FRACTIONS[f] ?? (() => { const [a, b] = f.split('/').map(Number); return a / b })()
    return v
  }
  const a = val(m[1], m[2])
  let b = m[3] ? val(m[3], m[4]) : a
  if (m[3] && b > a * 1.6) {
    // glued duplicate text: "37 ¾ - 41" + "37 ¾ to 41" reads as "37 ¾ - 4137": keep as many digits as the first number has
    const digits = String(Math.floor(a)).length
    const head = Number(m[3].slice(0, digits))
    b = head >= a ? head : a
  }
  if (!isFinite(a) || !isFinite(b)) return null
  return a <= b ? [a, b] : [b, a]
}

/** "00 - 0" → [-1, 0]; "14 - 16" → [14, 16]; "000" → [-2, -2] (000 < 00 < 0 < 2 …). */
function numericSizeSpan(text: string): [number, number] | null {
  const m = /^(\d{1,3})(?:\s*(?:-|–|—|to)\s*(\d{1,3}))?$/.exec(clean(text))
  if (!m) return null
  const v = (s: string) => (/^0+$/.test(s) ? 1 - s.length : Number(s))
  const a = v(m[1])
  const b = m[2] ? v(m[2]) : a
  // numeric sizes go up to ~30 (womenswear) and waist sizes up to ~48 (Everlane: "31 - 33" → 31, 32, 33)
  return a <= b && b <= 48 ? [a, b] : null
}

/** The page's numeric sizes that fall inside a numeric size cell. */
function numericAliases(text: string, pageSizes: SizeOption[]): string[] {
  const span = numericSizeSpan(text)
  if (!span) return []
  return pageSizes.map((p) => p.label).filter((l) => {
    const n = numericSizeSpan(normalizeSize(l))
    return !!n && n[0] === n[1] && n[0] >= span[0] && n[0] <= span[1]
  })
}

function tableGrid(t: HTMLTableElement): string[][] {
  // some sites put visible + screen-reader copies in one cell ("30 ¾ - 33" + "30 ¾ to 33"): use the first child's text
  return [...t.rows].map((r) => [...r.cells].map((c) => clean(c.children.length > 1 ? c.children[0].textContent : c.textContent)))
}

function parseChartTable(t: HTMLTableElement, pageSizes: SizeOption[]): { chart: SizeChart; score: number } | null {
  const grid = tableGrid(t).filter((r) => r.some(Boolean))
  if (grid.length < 3) return null
  // Words describing this table only (caption, header, the heading/notes just before it) — never the cell values or
  // the whole page: "34 1/2" or "measure across your bust" must not turn a body chart into a laid-flat garment chart.
  const near = (el: Element | null | undefined) => clean(el?.textContent).slice(0, 300)
  const context = [
    near(t.caption),
    near(t.previousElementSibling),
    near(t.previousElementSibling?.previousElementSibling),
    near(t.parentElement?.previousElementSibling),
    near(t.tHead),
  ].join(' ')
  const header = grid[0]
  const firstCol = grid.map((r) => r[0] ?? '')
  const sizeMatches = (cells: string[]) =>
    cells.filter((c) => isSizeToken(c) || pageSizes.some((p) => sameSize(p.label, c))).length

  let sizeLabels: string[] = []
  let values: Partial<Record<Area, string>>[] = []
  /** extra labels per row from a second size column ("XS" row with "00 - 0" → also 00 and 0 when the page uses numeric sizes) */
  const aliases: string[][] = []

  const headerAreas = header.map(areaOf)
  if (headerAreas.some(Boolean)) {
    // rows = sizes; choose the size column that best matches the page's sizes
    let sizeCol = -1
    let bestMatch = 0
    header.forEach((_, ci) => {
      if (headerAreas[ci]) return
      const col = grid.slice(1).map((r) => r[ci] ?? '')
      const score = sizeMatches(col) + col.filter((c) => pageSizes.some((p) => sameSize(p.label, c))).length
      if (score > bestMatch) {
        bestMatch = score
        sizeCol = ci
      }
    })
    if (sizeCol < 0 || bestMatch < 2) return null
    // a second size column (Everlane: "US Alpha Size | US Numeric Size") maps the rows onto the page's numeric sizes
    const aliasCols = header
      .map((_, ci) => ci)
      .filter((ci) => ci !== sizeCol && !headerAreas[ci] && grid.slice(1).filter((r) => numericSizeSpan(r[ci] ?? '')).length >= 2)
    for (const row of grid.slice(1)) {
      sizeLabels.push(row[sizeCol])
      aliases.push(aliasCols.flatMap((ci) => numericAliases(row[ci] ?? '', pageSizes)))
      const v: Partial<Record<Area, string>> = {}
      headerAreas.forEach((a, ci) => {
        if (a && row[ci] && !v[a]) v[a] = row[ci]
      })
      values.push(v)
    }
  } else if (firstCol.slice(1).map(areaOf).some(Boolean) && sizeMatches(header.slice(1)) >= 2) {
    // transposed: columns = sizes
    sizeLabels = header.slice(1)
    values = sizeLabels.map(() => ({}))
    for (const row of grid.slice(1)) {
      const a = areaOf(row[0])
      if (!a) continue
      row.slice(1).forEach((cell, i) => {
        if (values[i] && !values[i][a]) values[i][a] = cell
      })
    }
  } else {
    return null
  }

  const headerText = header.join(' ') + ' ' + firstCol.join(' ')
  // The table's own header decides first ("Garment: Chest Circumference"). Text around it only counts when it names one
  // kind: a Body/Garment toggle ("showing garment measurements; switch to body measurements") names both and says nothing.
  const GARMENT_RE = /\bgarment\b|product measurement|item measurement|laid flat|measured flat|flat measurement/i
  const BODY_RE = /body measurement|body size|to fit|fits (?:chest|bust|waist)|your measurement|body chart/i
  const hdrGarment = GARMENT_RE.test(headerText)
  const hdrBody = BODY_RE.test(headerText)
  const ctxGarment = GARMENT_RE.test(context)
  const ctxBody = BODY_RE.test(context)
  const garmentWords = hdrGarment ? !hdrBody : !hdrBody && ctxGarment && !ctxBody
  const bodyWords = hdrBody ? !hdrGarment : !hdrGarment && ctxBody && !ctxGarment
  const flatWords = /laid flat|measured flat|flat measurement|\b(1\/2|half)\s+(chest|bust|waist|hips?)\b/i.test(context)

  const parsed = sizeLabels.map((label, i) => {
    const entry: Partial<Record<Area, [number, number]>> = {}
    for (const [a, raw] of Object.entries(values[i]) as [Area, string][]) {
      const r = parseRange(raw)
      if (r) entry[a] = r
    }
    return { label, entry, aliases: aliases[i] ?? [] }
  })

  // units for the whole table: an explicit "cm"/"in" in the header or caption wins; otherwise typical
  // circumferences in cm are ~60–130 while inches are ~22–55
  const med = (a: Area) => {
    const v = parsed.map((p) => p.entry[a]).filter(Boolean).map((r) => (r![0] + r![1]) / 2).sort((x, y) => x - y)
    return v.length ? v[Math.floor(v.length / 2)] : null
  }
  const unitText = `${header.join(' ')} ${context}`
  const saysCm = /\bcm\b|centimet/i.test(unitText)
  const saysIn = /\binch|\bin\b|"/i.test(unitText)
  const cm = saysCm && !saysIn ? true : saysIn && !saysCm ? false : (med('chest') ?? 0) > 60 || (med('waist') ?? 0) > 48 || (med('hips') ?? 0) > 60
  const toIn = (v: number) => (cm ? v / 2.54 : v)

  // laid-flat (half) measurements: only when the table says so AND the numbers are half-sized
  const halfSized = ['chest', 'waist', 'hips'].some((a) => {
    const m = med(a as Area)
    return m != null && toIn(m) < (a === 'waist' ? 18 : 24)
  })
  const flat = flatWords && halfSized

  // plausible body circumferences in inches — anything else is a misread column and is dropped
  const PLAUSIBLE: Partial<Record<Area, [number, number]>> = { chest: [24, 70], waist: [18, 64], hips: [26, 72], inseam: [20, 40] }

  const rows: SizeChart['rows'] = {}
  const aliasOwner: Record<string, string> = {}
  let cells = 0
  for (const { label, entry: raw, aliases: alias } of parsed) {
    if (!label) continue
    const entry: Partial<Record<Area, [number, number]>> = {}
    for (const [a, r] of Object.entries(raw) as [Area, [number, number]][]) {
      let lo = toIn(r[0])
      let hi = toIn(r[1])
      if (flat && (a === 'chest' || a === 'waist' || a === 'hips')) {
        lo *= 2
        hi *= 2
      }
      const ok = PLAUSIBLE[a]
      if (ok && (lo < ok[0] || hi > ok[1])) continue
      entry[a] = [Math.round(lo * 10) / 10, Math.round(hi * 10) / 10]
      cells++
    }
    if (!Object.keys(entry).length) continue
    rows[label] = entry
    for (const a of alias) {
      // "18 - 20" and "20-22" both list 20: the first row keeps it (a repeated cm block re-assigns the same owner)
      if (rows[a] && aliasOwner[a] !== label) continue
      if (Object.keys(rows).some((k) => k !== a && sameSize(k, a) && !aliasOwner[k])) continue // a real row already
      aliasOwner[a] = label
      rows[a] = entry
    }
  }
  if (Object.keys(rows).length < 2) return null

  // body chart (what to compare your body measurements with) vs garment chart (measurements of the clothing):
  // explicit wording wins; otherwise ranges ("34–36") are body sizes, while single values with length/sleeve/shoulder
  // columns are typical garment specs
  const rangeShare = parsed.filter((p) => Object.values(p.entry).some((r) => r && r[1] - r[0] >= 0.5)).length / Math.max(1, parsed.length)
  const specColumns = /\b(body length|length|sleeve|shoulder|across|front rise|rise|hem|opening)\b/i.test(headerText)
  const kind: SizeChart['kind'] = garmentWords && !bodyWords ? 'garment' : bodyWords ? 'body' : rangeShare >= 0.5 ? 'body' : specColumns ? 'garment' : 'body'
  return { chart: { kind, rows, source: 'table' }, score: cells }
}

/**
 * The user enters BODY measurements, so only a body-measurement chart is used for sizing.
 * Returns the best body chart, and whether a garment-measurement chart was found (and deliberately not used).
 */
function getSizeChart(pageSizes: SizeOption[]): { chart?: SizeChart; garmentOnly: boolean } {
  let best: { chart: SizeChart; score: number } | null = null
  let sawGarment = false
  for (const t of document.querySelectorAll('table')) {
    const r = parseChartTable(t, pageSizes)
    if (!r) continue
    if (r.chart.kind === 'garment') {
      sawGarment = true
      continue
    }
    if (!best || r.score > best.score) best = r
  }
  return { chart: best?.chart, garmentOnly: !best && sawGarment }
}

// ─── reviews & fit ───────────────────────────────────────────────────────────
const REVIEW_SELECTORS = [
  '[itemprop="review"]', '.yotpo-review', '[data-hook="review"]', '.bv-content-review', '.bv-content-item',
  '.pr-review', '.oke-w-review', '.okeReviews-review', '.stamped-review', '.jdgm-rev', '[data-review-id]',
  '.review-item', '.review-card', '[data-testid*="review-card" i]',
]

function parseReviewText(raw: string, rating?: number): Review {
  const text = clean(raw)
  const grab = (re: RegExp) => re.exec(text)?.[1]?.trim()
  return {
    text: text.slice(0, 700),
    rating,
    sizePurchased: grab(/(?:size (?:purchased|ordered|bought|worn)|size)\s*:?\s*([A-Z0-9][A-Z0-9./ -]{0,8}?)(?=\s*(?:usual|color|colour|fit|height|verified|\||$)|\s*$)/i),
    usualSize: grab(/usual(?:ly)?(?: wear)?\s*size\s*:?\s*([A-Z0-9][A-Z0-9./ -]{0,8}?)(?=\s|$)/i),
    fit: grab(/\bfits?\s*:?\s*(runs (?:a (?:bit|little) )?(?:small|large|big)|true to size|small|large)/i),
    height: grab(/height\s*:?\s*([0-9'"′″ .-]{2,12}(?:cm)?)/i),
  }
}

function getReviews(product: Json | undefined): Review[] {
  const out: Review[] = []
  const seen = new Set<string>()
  const push = (r: Review) => {
    const key = r.text.slice(0, 80)
    if (r.text.length < 25 || seen.has(key)) return
    seen.add(key)
    out.push(r)
  }

  const ldReviews = (Array.isArray(product?.review) ? product?.review : product?.review ? [product.review] : []) as Json[]
  for (const r of ldReviews) {
    const rating = Number((r.reviewRating as Json | undefined)?.ratingValue) || undefined
    push(parseReviewText(`${r.name ?? ''} ${r.reviewBody ?? r.description ?? ''}`, rating))
  }

  const sel = [adapter()?.reviews, ...REVIEW_SELECTORS].filter(Boolean).join(', ')
  let els = [...document.querySelectorAll(sel)]
  els = els.filter((el) => !els.some((o) => o !== el && o.contains(el))) // outermost only
  if (!els.length) {
    // generic fallback: leaf-most blocks whose class mentions review
    const cands = [...document.querySelectorAll('[class*="review" i]')].filter((el) => {
      const len = clean(el.textContent).length
      return len > 60 && len < 1500 && clean(el.textContent).split(' ').length >= 8
    })
    els = cands.filter((el) => !cands.some((o) => o !== el && el.contains(o)))
  }
  for (const el of els.slice(0, 40)) {
    const stars = el.querySelector('[aria-label*="star" i], [title*="star" i], [class*="rating" i]')
    const rating = Number(/([0-5](?:\.\d)?)\s*(?:out of|\/)\s*5/.exec(stars?.getAttribute('aria-label') || stars?.getAttribute('title') || '')?.[1]) || undefined
    // innerText keeps line breaks between fields ("Size Purchased\n29\nUsual Size\n29"); textContent glues them
    push(parseReviewText((el as HTMLElement).innerText || el.textContent || '', rating))
  }
  return out.slice(0, 30)
}

const SMALL_RE = /runs? (?:a (?:bit|little) )?small|size(?:d)? up|go up a size|too (?:tight|small|snug)|smaller than expected|order(?:ed)? (?:a|one) size up/i
const LARGE_RE = /runs? (?:a (?:bit|little) )?(?:large|big)|size(?:d)? down|go down a size|too (?:big|loose|large|baggy)|bigger than expected|order(?:ed)? (?:a|one) size down/i
const TRUE_RE = /true to size|fits? (?:perfectly|as expected|great|just right)|\btts\b/i

function getFitSummary(reviews: Review[]): FitSummary | undefined {
  // 1. a fit widget ("Fit: True to size") outside individual reviews
  const ad = adapter()?.fitWidget
  const widgetEls = [...document.querySelectorAll(ad ? `${ad}, [class*="fit" i]` : '[class*="fit" i]')]
  for (const el of widgetEls) {
    if (el.closest(REVIEW_SELECTORS.join(','))) continue
    const t = clean(el.textContent)
    if (t.length > 200 || !/\bfit/i.test(t)) continue
    const m = /(runs? (?:a (?:bit|little) )?small|true to size|runs? (?:a (?:bit|little) )?(?:large|big))/i.exec(t)
    if (m) {
      const runs = /small/i.test(m[1]) ? 'small' : /true/i.test(m[1]) ? 'true' : 'large'
      return { runs, strength: 0.8, source: 'widget', detail: `Shoppers say: ${m[1].toLowerCase()}` }
    }
  }

  // 2. vote over reviews
  let small = 0
  let large = 0
  let tts = 0
  for (const r of reviews) {
    const t = `${r.fit ?? ''} ${r.text}`
    if (r.sizePurchased && r.usualSize) {
      const a = sizeRank(r.sizePurchased)
      const b = sizeRank(r.usualSize)
      if (a != null && b != null) {
        if (a > b) small++
        else if (a < b) large++
        else tts++
        continue
      }
    }
    if (SMALL_RE.test(t)) small++
    else if (LARGE_RE.test(t)) large++
    else if (TRUE_RE.test(t)) tts++
  }
  const total = small + large + tts
  if (total < 2) return undefined
  const runs = small > large && small > tts ? 'small' : large > small && large > tts ? 'large' : 'true'
  const n = runs === 'small' ? small : runs === 'large' ? large : tts
  const words = runs === 'true' ? 'true to size' : `runs ${runs}`
  return { runs, strength: n / total, source: 'reviews', detail: `${n} of ${total} reviews that mention fit say it ${words === 'true to size' ? 'fits true to size' : words}` }
}

// ─── public: scrape ──────────────────────────────────────────────────────────
export function scrapeProduct(bestImageUrl: string | null, gallery: string[] = []): ProductInfo {
  const nodes = jsonLdNodes()
  const product = nodes.find((n) => isType(n, /^(Product|ProductGroup|IndividualProduct)$/))
  const ad = adapter()

  const meta = (p: string) => document.querySelector<HTMLMetaElement>(`meta[property="${p}"], meta[name="${p}"]`)?.content
  const title = clean(
    (ad?.title && document.querySelector(ad.title)?.textContent) || (product?.name as string | undefined) || meta('og:title') || document.title,
  )

  const crumbs = clean([...document.querySelectorAll('[class*="breadcrumb" i], nav[aria-label*="breadcrumb" i]')].map((e) => e.textContent).join(' '))
  const category = categorize(`${title} ${product?.category ?? ''}`) !== 'unknown'
    ? categorize(`${title} ${product?.category ?? ''}`)
    : categorize(`${crumbs} ${meta('og:title') ?? ''}`)

  const images: string[] = []
  const addImg = (u: string | null | undefined) => {
    if (!u) return
    try {
      const abs = new URL(u, location.href).href
      // the same photo often appears at several sizes (?width=…): keep the first (largest/most specific) one
      if (!images.some((i) => i.split('?')[0] === abs.split('?')[0])) images.push(abs)
    } catch {
      // bad url
    }
  }
  addImg(ad?.image?.())
  addImg(bestImageUrl)
  addImg(firstImage(product?.image))
  const variants = (product?.hasVariant as Json[] | undefined) ?? []
  addImg(firstImage(variants[0]?.image))
  addImg(meta('og:image'))
  for (const ld of Array.isArray(product?.image) ? (product?.image as unknown[]) : []) addImg(firstImage(ld))
  for (const v of variants.slice(0, 3)) addImg(firstImage(v.image))
  gallery.forEach(addImg)

  const { sizes, selected } = getSizes(product)
  const { chart: sizeChart, garmentOnly } = getSizeChart(sizes)
  const reviews = getReviews(product)
  const agg = product?.aggregateRating as Json | undefined
  const modelInfo = /model (?:is|wears|is wearing)[^\n.]{0,120}/i.exec(document.body.innerText)?.[0]

  return {
    url: location.href,
    site: location.hostname.replace(/^www\./, ''),
    title,
    category,
    imageUrl: images[0] ?? null,
    images: images.slice(0, 16),
    sizes,
    selectedSize: selected,
    sizeChart,
    garmentChartIgnored: garmentOnly || undefined,
    modelInfo: modelInfo ? clean(modelInfo) : undefined,
    fitSummary: getFitSummary(reviews),
    rating: agg ? { value: Number(agg.ratingValue), count: Number(agg.reviewCount ?? agg.ratingCount ?? 0) } : undefined,
    reviews,
  }
}

// ─── public: select a size on the page ───────────────────────────────────────
export async function selectSizeOnPage(label: string): Promise<SelectSizeResult> {
  const select = document.querySelector<HTMLSelectElement>('#native_dropdown_selected_size_name') ?? findSizeSelect()
  if (select) {
    const opt = [...select.options].find((o) => sameSize(clean(o.text).replace(/\s*-?\s*(currently )?unavailable.*$/i, ''), label))
    if (!opt) return { ok: false, reason: 'not-found' }
    if (opt.disabled) return { ok: false, reason: 'unavailable' }
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
    setter?.call(select, opt.value)
    select.dispatchEvent(new Event('input', { bubbles: true }))
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 300))
    return select.value === opt.value ? { ok: true } : { ok: false, reason: 'not-confirmed' }
  }

  const el = findSizeElements().find((e) => sameSize(elSizeText(e), label))
  if (!el) return { ok: false, reason: 'not-found' }
  if (isUnavailable(el)) return { ok: false, reason: 'unavailable' }
  if (isSelected(el)) return { ok: true }
  el.scrollIntoView({ block: 'center', behavior: 'smooth' })
  ;(el as HTMLElement).click()
  await new Promise((r) => setTimeout(r, 400))
  // re-find (React may have re-rendered the node)
  const after = findSizeElements().find((e) => sameSize(elSizeText(e), label))
  return after && isSelected(after) ? { ok: true } : { ok: false, reason: 'not-confirmed' }
}
