// Size label normalisation and ordering (shared by scraper and fit logic).

const ALPHA = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL', '5XL']

const WORDS: [RegExp, string][] = [
  [/^(EXTRA|X)[\s-]*SMALL$/, 'XS'],
  [/^SMALL$/, 'S'],
  [/^MEDIUM$/, 'M'],
  [/^LARGE$/, 'L'],
  [/^(EXTRA|X)[\s-]*LARGE$/, 'XL'],
  [/^(XX|2X)[\s-]*LARGE$/, 'XXL'],
  [/^(XXX|3X)[\s-]*LARGE$/, '3XL'],
  [/^XXXL$/, '3XL'],
  [/^2XL$/, 'XXL'],
  [/^([2-5])X$/, '$1XL'],
]

/** Uppercased, prefix-free form used for matching ("Size M" → "M", "W30 L32" → "30X32"). */
export function normalizeSize(label: string): string {
  let s = label.toUpperCase().replace(/\s+/g, ' ').trim()
  s = s.replace(/^(SIZE|US|UK|EU)\s*:?\s*/, '')
  s = s.replace(/\s*(REGULAR|PETITE|TALL|LONG|SHORT)$/, '')
  s = s.replace(/^(\d{2}(?:\.5)?)\s*(?:IN|INCH|INCHES|")$/, '$1') // waist sizes written with a unit: "29 in", "29\""
  const wl = /^W?\s*(\d{2})\s*(?:[X×/]|\s)\s*L?\s*(\d{2})$/.exec(s)
  if (wl) return `${wl[1]}X${wl[2]}`
  for (const [re, rep] of WORDS) if (re.test(s)) return s.replace(re, rep)
  return s
}

/** Looks like a clothing size token (used to find size buttons and chart rows). */
export const SIZE_TOKEN_RE =
  /^(?:(?:US|UK|EU|SIZE)\s*)?(?:XXS|XS|S|M|L|XL|XXL|XXXL|[2-5]XL|[2-5]X|OS|ONE SIZE|(?:EXTRA |X-?)?(?:SMALL|MEDIUM|LARGE)|XX-?LARGE|\d{1,2}(?:\.5)?|W?\d{2}\s*[X×/]\s*L?\d{2}|\d{2}\s*(?:REGULAR|PETITE|TALL|SHORT|LONG))$/i

export function isSizeToken(text: string): boolean {
  const t = text.replace(/\s+/g, ' ').trim().replace(/^(\d{2}(?:\.5)?)\s*(?:in|inch|inches|")$/i, '$1')
  // "03", "07"… are colour codes (Uniqlo); only "00" is a real size with a leading zero
  if (/^0[1-9]$/.test(t)) return false
  return t.length > 0 && t.length <= 16 && SIZE_TOKEN_RE.test(t)
}

export type SizeSystem = 'alpha' | 'numeric'

export function sizeSystem(label: string): SizeSystem | null {
  const n = normalizeSize(label)
  if (ALPHA.includes(n)) return 'alpha'
  if (/^\d{1,2}(\.5)?$/.test(n) || /^\d{2}X\d{2}$/.test(n)) return 'numeric'
  return null
}

/** Sort key within a size system (alpha index, or the number / waist part). */
export function sizeRank(label: string): number | null {
  const n = normalizeSize(label)
  const a = ALPHA.indexOf(n)
  if (a >= 0) return a
  const wl = /^(\d{2})X(\d{2})$/.exec(n)
  if (wl) return Number(wl[1])
  if (/^\d{1,2}(\.5)?$/.test(n)) return Number(n)
  return null
}

export function sameSize(a: string, b: string): boolean {
  return normalizeSize(a) === normalizeSize(b)
}

/** Length part of a waist×length size ("30x32" → 32). */
export function lengthOf(label: string): number | null {
  const wl = /^(\d{2})X(\d{2})$/.exec(normalizeSize(label))
  return wl ? Number(wl[2]) : null
}

export const ALPHA_SIZES = ALPHA.slice(0, 8)
export const WAIST_SIZES = Array.from({ length: 21 }, (_, i) => String(23 + i)) // 23..43
export const NUMERIC_SIZES = ['00', '0', '2', '4', '6', '8', '10', '12', '14', '16', '18', '20']
