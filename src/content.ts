// Content script — injected into all pages.
import { scrapeProduct, selectSizeOnPage } from './lib/scrape'
import type { ContentRequest } from './lib/types'

console.log('[Spotlight] Content script loaded on:', window.location.hostname)

// ─── Constants ────────────────────────────────────────────────────────────────
const PAGE_SCORE_THRESHOLD = 30
const CART_REGEX = /add\s+to\s+(cart|bag|basket)|buy\s+now|select\s+size/i
const PRICE_REGEX = /[$£€¥]\s*[\d,]+(\.\d{1,2})?/

const WEIGHTS = {
  resolution: 18,
  aspect_ratio: 12,
  garment_dominant: 18,
  single_garment: 12,
  occlusion_free: 12,
  background_clean: 10,
  photo_type_clear: 10,
  category_ok: 8,
}
const IDEAL_SHORT = 864
const MIN_SHORT = 576
const PHOTO_TYPE_RANK: Record<string, number> = {
  'flat-lay': 0,
  'ghost-mannequin': 1,
  'on-model': 2,
  auto: 3,
}

const HARD_REJECT_PATTERN =
  /logo|icon|badge|rating|star|review|swatch|color-chip|size-chart|size_chart|care-label|carelabel|banner|hero-bg|shoe|sneaker|boot|sandal|jewel|earring|necklace|bracelet|handbag|purse|wallet|swimsuit|bikini|lingerie|underwear/i

const PRODUCT_LD_TYPES = new Set(['Product', 'ProductGroup', 'IndividualProduct'])

// ─── Types ────────────────────────────────────────────────────────────────────
type Verdict = 'EXCELLENT' | 'GOOD' | 'MARGINAL' | 'REJECT'
type PhotoType = 'flat-lay' | 'ghost-mannequin' | 'on-model' | 'auto'
type Category = 'tops' | 'bottoms' | 'one-pieces' | 'auto' | 'unsupported'

interface ImageResult {
  element: HTMLImageElement
  url: string
  score: number
  verdict: Verdict
  photoType: PhotoType
  category: Category
  signals: Record<string, number>
  reason: string | null
  fashnParams: { garment_photo_type: 'auto' | 'flat-lay' | 'model'; category: Category }
}

interface PageScore {
  total: number
  jsonLdImageUrl: string | null
}

// ─── Page scoring (unchanged) ─────────────────────────────────────────────────
function scorePageForShopping(): PageScore {
  let total = 0
  let jsonLdImageUrl: string | null = null

  for (const script of document.querySelectorAll<HTMLScriptElement>('script[type="application/ld+json"]')) {
    try {
      const data = JSON.parse(script.textContent || '{}')
      const items: unknown[] = Array.isArray(data) ? data : [data]
      for (const item of items) {
        const obj = item as Record<string, unknown>
        if (
          (typeof obj['@type'] === 'string' && PRODUCT_LD_TYPES.has(obj['@type'])) ||
          (Array.isArray(obj['@type']) && (obj['@type'] as string[]).some(t => PRODUCT_LD_TYPES.has(t)))
        ) {
          total += 50
          const imgField = obj['image']
          if (typeof imgField === 'string') jsonLdImageUrl = imgField
          else if (Array.isArray(imgField) && typeof imgField[0] === 'string') jsonLdImageUrl = imgField[0]
          else if (imgField && typeof imgField === 'object') {
            const imgObj = imgField as Record<string, unknown>
            if (typeof imgObj['url'] === 'string') jsonLdImageUrl = imgObj['url']
          }
          if (total >= PAGE_SCORE_THRESHOLD) return { total, jsonLdImageUrl }
        }
      }
    } catch {
      // malformed JSON-LD — skip
    }
  }

  const ogType = document.querySelector<HTMLMetaElement>('meta[property="og:type"]')
  if (ogType?.content?.toLowerCase() === 'product') {
    total += 30
    if (total >= PAGE_SCORE_THRESHOLD) return { total, jsonLdImageUrl }
  }

  const priceAmountMeta = document.querySelector<HTMLMetaElement>('meta[property="product:price:amount"]')
  if (priceAmountMeta?.content) total += 20

  if (/\/(products?|item|dp|pdp|collections\/.+\/products)\//i.test(window.location.pathname)) total += 15

  if (total >= PAGE_SCORE_THRESHOLD) return { total, jsonLdImageUrl }

  const priceEls = document.querySelectorAll('[class*="price"],[itemprop="price"]')
  for (const el of priceEls) {
    if (PRICE_REGEX.test(el.textContent || '')) {
      total += 20
      break
    }
  }

  for (const btn of document.querySelectorAll<HTMLButtonElement>('button')) {
    if (CART_REGEX.test(btn.textContent || '')) {
      total += 15
      break
    }
  }

  return { total, jsonLdImageUrl }
}

// ─── Hard reject ──────────────────────────────────────────────────────────────
function hardReject(img: HTMLImageElement): string | null {
  const nw = img.naturalWidth
  const nh = img.naturalHeight

  if (nw < 200 || nh < 200) return 'too small'
  if (nw / nh > 1.8) return 'landscape/banner'
  if (nw < 400 && Math.abs(nw - nh) < 50) return 'likely swatch'

  const token = `${img.alt} ${img.src}`.toLowerCase()
  if (HARD_REJECT_PATTERN.test(token)) return 'url/alt pattern'

  return null
}

// ─── Signal functions ─────────────────────────────────────────────────────────

function s1_resolution(img: HTMLImageElement): number {
  const short = Math.min(img.naturalWidth, img.naturalHeight)
  if (short >= IDEAL_SHORT) return 1.0
  if (short >= MIN_SHORT) return (short - MIN_SHORT) / (IDEAL_SHORT - MIN_SHORT)
  if (short >= 400) return 0.25
  return 0.0
}

function s2_aspectRatio(img: HTMLImageElement): number {
  const ratio = img.naturalWidth / img.naturalHeight
  if (ratio > 1.0) return 0.0
  const dev = Math.abs(ratio - 0.667)
  if (dev <= 0.10) return 1.0
  if (dev <= 0.30) return 1.0 - (dev - 0.10) / 0.20
  return 0.15
}

function s3_garmentDominant(img: HTMLImageElement): number {
  let score = 0.50

  // Class/ancestor regex check
  const DOMINANT_RE = /\b(primary|main|hero|pdp|zoom|gallery[-_]?main|featured|active)\b/
  let node: Element | null = img
  for (let d = 0; d <= 3 && node; d++, node = node.parentElement) {
    if (DOMINANT_RE.test(node.className)) {
      score += 0.30
      break
    }
  }

  // BoundingClientRect area %
  const rect = img.getBoundingClientRect()
  const area = rect.width * rect.height
  const viewport = window.innerWidth * window.innerHeight
  if (viewport > 0) {
    const pct = area / viewport
    if (pct > 0.15) score += 0.20
    else if (pct > 0.05) score += 0.08
  }

  // URL pattern
  if (/flat.?lay|flatlay|ghost|mannequin/i.test(img.src)) score += 0.15

  // Alt text penalty
  if (/\b(detail|close.?up|zoom|texture|fabric)\b/i.test(img.alt)) score -= 0.25

  // First img in list ancestor
  let listNode: Element | null = img.parentElement
  while (listNode) {
    const role = listNode.getAttribute('role')
    if (role === 'listbox' || role === 'list' || listNode.tagName === 'UL' || listNode.tagName === 'OL') {
      const firstImg = listNode.querySelector('img')
      if (firstImg === img) score += 0.10
      break
    }
    listNode = listNode.parentElement
  }

  return Math.max(0.0, Math.min(1.0, score))
}

function s4_singleGarment(img: HTMLImageElement, productTitle: string): number {
  const token = `${img.alt} ${img.src} ${productTitle}`.toLowerCase()
  if (/\b(outfit|look|set|bundle|collection|combo)\b/.test(token)) return 0.0
  if (/\b(with|wearing|styled|paired)\b/.test(token)) return 0.5
  return 1.0
}

function s5_occlusionFree(img: HTMLImageElement): number {
  const token = `${img.alt} ${img.src}`.toLowerCase()
  let penalty = 0
  if (/scarf|necklace|choker/.test(token)) penalty += 0.40
  if (/handbag|bag|purse/.test(token)) penalty += 0.30
  if (/\bbelt\b/.test(token)) penalty += 0.15
  if (/\bhat\b|cap|beanie/.test(token)) penalty += 0.10
  if (/styled.?with|complete.?the.?look/.test(token)) penalty += 0.20
  return Math.max(0, 1 - penalty)
}

function s6_backgroundClean(img: HTMLImageElement): number {
  try {
    const c = document.createElement('canvas')
    c.width = img.naturalWidth
    c.height = img.naturalHeight
    const ctx = c.getContext('2d')
    if (!ctx) throw new Error('no ctx')
    ctx.drawImage(img, 0, 0)

    // Sample 5×5 patches from all 4 corners
    const patchSize = 5
    const corners = [
      { x: 0, y: 0 },
      { x: img.naturalWidth - patchSize, y: 0 },
      { x: 0, y: img.naturalHeight - patchSize },
      { x: img.naturalWidth - patchSize, y: img.naturalHeight - patchSize },
    ]

    let rSum = 0, gSum = 0, bSum = 0
    let count = 0
    const pixels: number[] = []

    for (const corner of corners) {
      const data = ctx.getImageData(corner.x, corner.y, patchSize, patchSize).data
      for (let i = 0; i < data.length; i += 4) {
        rSum += data[i]
        gSum += data[i + 1]
        bSum += data[i + 2]
        pixels.push(data[i], data[i + 1], data[i + 2])
        count++
      }
    }

    const rMean = rSum / count
    const gMean = gSum / count
    const bMean = bSum / count

    // Variance across all sampled pixels
    let variance = 0
    for (let i = 0; i < pixels.length; i++) {
      const mean = i % 3 === 0 ? rMean : i % 3 === 1 ? gMean : bMean
      variance += (pixels[i] - mean) ** 2
    }
    variance /= pixels.length

    if (rMean > 230 && gMean > 230 && bMean > 230 && variance < 80) return 1.0
    if (variance < 200 && Math.max(rMean, gMean, bMean) - Math.min(rMean, gMean, bMean) < 30) return 0.80
    if (variance < 600) return 0.55
    return 0.10
  } catch {
    // CORS or other error — fall back to URL pattern
    const src = img.src.toLowerCase()
    if (/white|studio|ghost|flat/.test(src)) return 0.80
    if (/lifestyle|street|outdoor/.test(src)) return 0.15
    return 0.45
  }
}

function s7_photoType(img: HTMLImageElement): [number, PhotoType] {
  const token = `${img.src} ${img.alt}`.toLowerCase()
  if (/flat.?lay|flatlay/.test(token)) return [1.0, 'flat-lay']
  if (/ghost|mannequin/.test(token)) return [1.0, 'ghost-mannequin']
  if (/on.?model|worn.?by|on.?body/.test(token)) return [0.9, 'on-model']
  if (/model|worn/.test(token)) return [0.75, 'on-model']
  const ratio = img.naturalWidth / img.naturalHeight
  if (ratio > 0.85 && ratio < 1.15) return [0.65, 'flat-lay']
  if (ratio <= 0.75) return [0.60, 'on-model']
  return [0.40, 'auto']
}

function s8_category(img: HTMLImageElement, productTitle: string): [number, Category] {
  const token = `${img.alt} ${productTitle}`.toLowerCase()
  if (/\b(dress|jumpsuit|romper|playsuit|bodysuit|coverall|overall)\b/.test(token)) return [1.0, 'one-pieces']
  if (/\b(shirt|blouse|top|tee|tank|hoodie|jacket|coat|blazer|sweater|cardigan|vest|pullover)\b/.test(token))
    return [1.0, 'tops']
  if (/\b(pant|jean|trouser|short|skirt|legging|chino|jogger)\b/.test(token)) return [1.0, 'bottoms']
  if (/\b(shoe|sneaker|boot|sandal|heel|bag|jewelry|hat|sock|belt)\b/.test(token)) return [0.0, 'unsupported']
  return [0.5, 'auto']
}

// ─── Composite scorer ─────────────────────────────────────────────────────────
function scoreImage(img: HTMLImageElement, productTitle: string): ImageResult {
  const rejectReason = hardReject(img)
  if (rejectReason) {
    return {
      element: img,
      url: img.src,
      score: 0,
      verdict: 'REJECT',
      photoType: 'auto',
      category: 'auto',
      signals: {},
      reason: rejectReason,
      fashnParams: { garment_photo_type: 'auto', category: 'auto' },
    }
  }

  const [s7score, photoType] = s7_photoType(img)
  const [s8score, category] = s8_category(img, productTitle)

  const signals = {
    resolution: s1_resolution(img),
    aspect_ratio: s2_aspectRatio(img),
    garment_dominant: s3_garmentDominant(img),
    single_garment: s4_singleGarment(img, productTitle),
    occlusion_free: s5_occlusionFree(img),
    background_clean: s6_backgroundClean(img),
    photo_type_clear: s7score,
    category_ok: s8score,
  }

  const raw =
    signals.resolution * WEIGHTS.resolution +
    signals.aspect_ratio * WEIGHTS.aspect_ratio +
    signals.garment_dominant * WEIGHTS.garment_dominant +
    signals.single_garment * WEIGHTS.single_garment +
    signals.occlusion_free * WEIGHTS.occlusion_free +
    signals.background_clean * WEIGHTS.background_clean +
    signals.photo_type_clear * WEIGHTS.photo_type_clear +
    signals.category_ok * WEIGHTS.category_ok

  const score = Math.round(Math.min(100, raw))
  const verdict: Verdict =
    score >= 75 ? 'EXCELLENT' : score >= 55 ? 'GOOD' : score >= 35 ? 'MARGINAL' : 'REJECT'

  return {
    element: img,
    url: img.src,
    score,
    verdict,
    photoType,
    category,
    signals,
    reason: null,
    fashnParams: {
      garment_photo_type: photoType === 'on-model' ? 'model' : photoType === 'ghost-mannequin' ? 'flat-lay' : photoType,
      category,
    },
  }
}

// ─── Main detector ────────────────────────────────────────────────────────────
function detectProductImage(): (ImageResult & { alternates: string[] }) | null {
  const pageScore = scorePageForShopping()

  if (pageScore.total < PAGE_SCORE_THRESHOLD) {
    console.log(`[Spotlight] Not a product page (score=${pageScore.total}), skipping.`)
    return null
  }

  console.log(`[Spotlight] Product page detected (score=${pageScore.total})`)

  const productTitle = getProductName()
  const results: ImageResult[] = []

  for (const img of document.querySelectorAll<HTMLImageElement>('img')) {
    if (img.naturalWidth === 0) continue
    results.push(scoreImage(img, productTitle))
  }

  const candidates = results.filter((r) => r.verdict !== 'REJECT')

  if (candidates.length === 0) {
    console.log('[Spotlight] No suitable product image found.')
    return null
  }

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    const rankA = PHOTO_TYPE_RANK[a.photoType] ?? 3
    const rankB = PHOTO_TYPE_RANK[b.photoType] ?? 3
    if (rankA !== rankB) return rankA - rankB
    const shortA = Math.min(a.element.naturalWidth, a.element.naturalHeight)
    const shortB = Math.min(b.element.naturalWidth, b.element.naturalHeight)
    return shortB - shortA
  })

  const winner = candidates[0]

  const ogImage = document.querySelector<HTMLMetaElement>('meta[property="og:image"]')
  const url = pageScore.jsonLdImageUrl ?? ogImage?.content ?? winner.element.src

  console.log(`[Spotlight] Winner: score=${winner.score} verdict=${winner.verdict} photoType=${winner.photoType} category=${winner.category}`, winner.signals)

  return { ...winner, url, alternates: galleryImages(results) }
}

/** Largest available URL for an <img> (srcset/currentSrc). */
function bestSrc(img: HTMLImageElement): string {
  let best = img.currentSrc || img.src
  let bestW = 0
  for (const part of (img.srcset || '').split(',')) {
    const [u, w] = part.trim().split(/\s+/)
    const n = parseInt(w ?? '', 10)
    if (u && n > bestW) {
      bestW = n
      best = u
    }
  }
  return best
}

/** Every plausible product photo on the page (not just the winner), largest first, so the panel can pick the garment-only shot. */
function galleryImages(results: ImageResult[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const r of [...results].sort((a, b) => b.element.naturalWidth * b.element.naturalHeight - a.element.naturalWidth * a.element.naturalHeight)) {
    if (r.reason || r.element.naturalWidth < 300) continue
    const u = bestSrc(r.element)
    const key = u.split('?')[0]
    if (seen.has(key)) continue
    seen.add(key)
    out.push(u)
  }
  return out.slice(0, 14)
}

function getProductName(): string {
  const ogTitle = document.querySelector<HTMLMetaElement>('meta[property="og:title"]')
  return ogTitle?.content || document.title
}

// ─── Floating button → opens the Spotlight side panel ─────────────────────────
const WIDGET_ID = 'spotlight-widget'

function injectFloatingWidget(): void {
  if (document.getElementById(WIDGET_ID)) return

  const widget = document.createElement('button')
  widget.id = WIDGET_ID
  widget.type = 'button'
  widget.setAttribute('aria-label', 'Try on with Spotlight')
  widget.style.cssText = `
    position: fixed; right: 8px; top: ${Math.round(window.innerHeight * 0.15)}px;
    width: 52px; height: 52px; border-radius: 50%; border: none; padding: 0;
    background: #27496d; box-shadow: 0 4px 14px rgba(0,0,0,0.22);
    z-index: 2147483647; cursor: pointer; display: flex; align-items: center; justify-content: center;
  `
  widget.innerHTML = `<svg width="24" height="24" viewBox="0 0 24 24" fill="white" aria-hidden="true">
    <path d="M12 2l1.9 6.1L20 10l-6.1 1.9L12 18l-1.9-6.1L4 10l6.1-1.9z"/></svg>`

  // hover label to the left of the button (shows right away, unlike the browser's title tooltip)
  const tip = document.createElement('span')
  tip.textContent = 'Try on with Spotlight'
  tip.style.cssText = `
    position: absolute; right: 60px; top: 50%; transform: translateY(-50%);
    white-space: nowrap; padding: 6px 10px; border-radius: 6px;
    background: #1e293b; color: #fff; font: 600 13px/1.2 system-ui, -apple-system, sans-serif;
    box-shadow: 0 2px 8px rgba(0,0,0,0.2); pointer-events: none;
    opacity: 0; transition: opacity 0.12s;
  `
  widget.appendChild(tip)
  widget.addEventListener('mouseenter', () => (tip.style.opacity = '1'))
  widget.addEventListener('mouseleave', () => (tip.style.opacity = '0'))
  widget.addEventListener('focus', () => (tip.style.opacity = '1'))
  widget.addEventListener('blur', () => (tip.style.opacity = '0'))

  widget.addEventListener('click', () => {
    // Must be forwarded synchronously so the background keeps the user gesture for sidePanel.open
    chrome.runtime.sendMessage({ type: 'OPEN_PANEL' }).catch(() => {
      tip.textContent = 'Click the Spotlight icon in the toolbar to open'
      tip.style.opacity = '1'
    })
  })
  document.body.appendChild(widget)
}

function removeFloatingWidget(): void {
  document.getElementById(WIDGET_ID)?.remove()
}

// ─── Run loop ─────────────────────────────────────────────────────────────────
function run(): void {
  if (detectProductImage()) injectFloatingWidget()
}

function runWithRetry(attempts = 5, intervalMs = 800): void {
  run()
  if (attempts <= 1 || document.getElementById(WIDGET_ID)) return
  setTimeout(() => runWithRetry(attempts - 1, intervalMs), intervalMs)
}

// Guard against double injection (the side panel re-injects this script into tabs opened before install).
const w = window as unknown as { __spotlightLoaded?: boolean }
if (!w.__spotlightLoaded) {
  w.__spotlightLoaded = true

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => runWithRetry())
  } else {
    runWithRetry()
  }
  window.addEventListener('load', run)

  // Watch for lazily-loaded images for a while after load.
  let lazyDebounce: ReturnType<typeof setTimeout> | null = null
  const lazyObserver = new MutationObserver(() => {
    if (document.getElementById(WIDGET_ID)) return
    if (lazyDebounce) clearTimeout(lazyDebounce)
    lazyDebounce = setTimeout(run, 400)
  })
  lazyObserver.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['src', 'srcset'] })
  setTimeout(() => lazyObserver.disconnect(), 20000)

  // Single-page-app navigation (Zara, H&M, Uniqlo…): re-detect and tell the panel.
  let lastUrl = location.href
  setInterval(() => {
    if (location.href === lastUrl) return
    lastUrl = location.href
    removeFloatingWidget()
    runWithRetry()
    chrome.runtime.sendMessage({ type: 'PAGE_CHANGED', url: location.href }).catch(() => {})
  }, 1000)

  // ─── Requests from the side panel ───────────────────────────────────────────
  chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse: (r: unknown) => void) => {
    const msg = message as ContentRequest
    if (msg?.type === 'SCRAPE_PRODUCT') {
      const detected = detectProductImage()
      const product = scrapeProduct(detected?.url ?? null, detected?.alternates ?? [])
      sendResponse({ ...product, isProductPage: !!detected || product.sizes.length > 0 })
      return
    }
    if (msg?.type === 'SELECT_SIZE') {
      selectSizeOnPage(msg.label).then(sendResponse)
      return true // async
    }
    // not ours: no response
  })
}
