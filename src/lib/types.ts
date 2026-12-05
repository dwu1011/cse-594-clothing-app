// Shared types between content script, side panel and background.

export type Category = 'tops' | 'bottoms' | 'one-pieces' | 'unknown'
export type Area = 'chest' | 'waist' | 'hips' | 'inseam' | 'length' | 'shoulders' | 'sleeve'
export type FitLabel = 'Tight' | 'Snug' | 'Regular' | 'Relaxed' | 'Loose'
export type PreferredFit = 'Snug' | 'Regular' | 'Relaxed'

export interface SizeOption {
  label: string
  available: boolean
}

/** size label → area → [min, max] in inches */
export interface SizeChart {
  kind: 'body' | 'garment'
  rows: Record<string, Partial<Record<Area, [number, number]>>>
  source: 'table' | 'adapter'
}

export interface Review {
  text: string
  rating?: number
  sizePurchased?: string
  usualSize?: string
  fit?: string
  height?: string
}

export interface FitSummary {
  runs: 'small' | 'true' | 'large'
  /** 0..1 how strongly the evidence points that way */
  strength: number
  source: 'widget' | 'reviews'
  detail: string
}

export interface ProductInfo {
  url: string
  site: string
  title: string
  category: Category
  imageUrl: string | null
  /** alternative garment images, best first (may include imageUrl) */
  images: string[]
  sizes: SizeOption[]
  selectedSize?: string
  /** only BODY-measurement charts are used for sizing */
  sizeChart?: SizeChart
  /** the page had a garment-measurement chart, which can't be compared with body measurements, so it wasn't used */
  garmentChartIgnored?: boolean
  modelInfo?: string
  fitSummary?: FitSummary
  rating?: { value: number; count: number }
  reviews: Review[]
  isProductPage?: boolean
}

export type ContentRequest =
  | { type: 'SCRAPE_PRODUCT' }
  | { type: 'SELECT_SIZE'; label: string }

export type SelectSizeResult = { ok: true } | { ok: false; reason: 'not-found' | 'unavailable' | 'not-confirmed' }
