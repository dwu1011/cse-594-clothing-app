// One try-on image per fit (Slim / Regular / Oversized) — two steps (docs/three-fits.md, "Two-step looks"):
//   1. Regular: IDM-VTON (tops) / Leffa (pants) on the user's own photo   (cached per photo + product photo)
//   2. Slim / Oversized: FLUX.1 Kontext re-fits the regular render from a detailed prompt (lib/looks.ts)
// Images are general looks, not exact sizes (the caption says so). Dresses / unknown: one regular try-on for every fit.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { fitRanges, type FitKey, type FitRanges, type Profile } from '../lib/fit'
import { makeRegular, renderLook, type LookResult, type RegularBase } from '../lib/looks'
import { blobToDataUrl, normalizeImage, runTryon, type TryonResult } from '../lib/tryon'
import type { ProductInfo } from '../lib/types'

export type Job =
  | { status: 'running'; message: string; started: number }
  | {
      status: 'done'
      image: string
      /** size the image represents (null = illustration at the fit's target room) */
      rep: string | null
      note?: string
      debug?: { mask?: string; regular?: string; edited?: string }
    }
  | { status: 'error'; message: string }

async function fetchGarment(url: string): Promise<string> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Couldn’t load the product photo (${res.status}).`)
  return blobToDataUrl(await normalizeImage(await res.blob()))
}

function memo<T>(map: Map<string, Promise<T>>, k: string, make: () => Promise<T>): Promise<T> {
  let p = map.get(k)
  if (!p) {
    p = make()
    map.set(k, p)
    p.catch(() => map.delete(k))
  }
  return p
}

export function useTryon(product: ProductInfo | null, profile: Profile | null, garmentUrl: string | null, token: string) {
  const key = product && profile?.photo && garmentUrl ? `${garmentUrl}|${profile.photo.length}|${profile.photo.slice(-32)}` : null
  const ranges: FitRanges | null = useMemo(() => (product && profile ? fitRanges(profile, product) : null), [product, profile])
  const [jobs, setJobs] = useState<Record<string, Job>>({})
  const jobsRef = useRef(jobs)
  const garmentRef = useRef(new Map<string, Promise<string>>())
  const regularRef = useRef(new Map<string, Promise<RegularBase>>())
  const plainRef = useRef(new Map<string, Promise<TryonResult>>())
  const ctl = useRef<{ key: string | null; ac: AbortController }>({ key: null, ac: new AbortController() })
  /** which run (its abort signal) owns each job, so a stale run can't block or delete a newer one */
  const owner = useRef(new Map<string, AbortSignal>())

  const setJob = useCallback((id: string, job: Job) => {
    jobsRef.current = { ...jobsRef.current, [id]: job }
    setJobs(jobsRef.current)
  }, [])

  /** An aborted job must not stay "running": ensureFit would skip it forever when the user comes back. */
  const dropIfRunning = useCallback((id: string, signal: AbortSignal) => {
    if (owner.current.get(id) !== signal || jobsRef.current[id]?.status !== 'running') return
    owner.current.delete(id)
    const rest = { ...jobsRef.current }
    delete rest[id]
    jobsRef.current = rest
    setJobs(rest)
  }, [])

  /** Step 1 is shared by all fits of a product: its progress goes to every fit of this key that is waiting on it. */
  const broadcast = useCallback(
    (k: string, message: string) => {
      for (const [id, j] of Object.entries(jobsRef.current)) if (id.startsWith(`${k}|`) && j.status === 'running') setJob(id, { ...j, message })
    },
    [setJob],
  )

  useEffect(() => () => ctl.current.ac.abort(), [])

  const idFor = useCallback(
    (fit: FitKey) => {
      if (!key || !ranges || !profile) return null
      const r = ranges[fit]
      // images are general looks, so they only depend on the photo and the product photo
      return { id: `${key}|${fit}`, range: r }
    },
    [key, ranges, profile],
  )

  const ensureFit = useCallback(
    async (fit: FitKey, force = false) => {
      const target = idFor(fit)
      if (!target || !product || !profile?.photo || !garmentUrl || !token || !key) return
      const { id, range } = target
      const existing = jobsRef.current[id]
      const orphaned = existing?.status === 'running' && !!owner.current.get(id)?.aborted
      if (existing && !orphaned && !(force && existing.status === 'error')) return

      if (ctl.current.key !== key) {
        // the old key's shared step-1 promises are tied to the aborted signal: forget them so a later visit restarts
        if (ctl.current.key) {
          regularRef.current.delete(ctl.current.key)
          plainRef.current.delete(ctl.current.key)
        }
        ctl.current.ac.abort()
        ctl.current = { key, ac: new AbortController() }
      }
      const signal = ctl.current.ac.signal
      owner.current.set(id, signal)
      const started = Date.now()
      const status = (message: string) => {
        const j = jobsRef.current[id]
        if (!j || j.status === 'running') setJob(id, { status: 'running', message, started })
      }
      status('Loading the product photo…')
      const cat = product.category
      const photo = profile.photo
      let stage = 'product photo'

      try {
        const garment = await memo(garmentRef.current, garmentUrl, () => fetchGarment(garmentUrl))

        if (cat !== 'tops' && cat !== 'bottoms') {
          // dresses / unknown: one regular try-on for every fit
          stage = 'try-on'
          const r = await memo(plainRef.current, key, () =>
            runTryon({ personDataUrl: photo, garmentDataUrl: garment, category: cat, description: `${product.title}, regular fit`, token, signal, onStatus: status }),
          )
          if (signal.aborted) return dropIfRunning(id, signal)
          setJob(id, { status: 'done', image: r.image, rep: range.rep, note: 'Fit-specific images are available for tops and pants; this shows the regular try-on.' })
          return
        }

        stage = 'regular fit'
        status('Step 1 · Fitting the garment: starting…')
        const k = key
        const base = await memo(regularRef.current, key, () =>
          makeRegular({ category: cat, photo, garment, title: product.title, token, signal, onStatus: (m) => {
            if (!signal.aborted) broadcast(k, `Step 1 · Fitting the garment: ${m}`)
          } }),
        )
        if (signal.aborted) return dropIfRunning(id, signal)

        let r: LookResult = { image: base.regularImage }
        if (fit !== 'regular') {
          stage = 'look'
          r = await renderLook(base, fit, { token, signal, onStatus: (m) => status(`Step 2 · ${fit[0].toUpperCase()}${fit.slice(1)} look: ${m}`) })
        }
        if (signal.aborted) return dropIfRunning(id, signal)
        setJob(id, { status: 'done', image: r.image, rep: range.rep, note: r.note ?? base.note, debug: { mask: base.maskPreview, regular: base.regularImage, edited: r.edited } })
      } catch (err) {
        if (signal.aborted) return dropIfRunning(id, signal)
        const message = err instanceof Error ? err.message : String(err)
        const where: Record<string, string> = {
          'product photo': 'Couldn’t load the product photo',
          'regular fit': `Couldn’t fit the garment on your photo (${cat === 'bottoms' ? 'Leffa' : 'IDM-VTON'})`,
          'try-on': 'The try-on failed',
          look: `Couldn’t make the ${fit} look (FLUX.1 Kontext)`,
        }
        setJob(id, { status: 'error', message: `${where[stage] ?? 'Something went wrong'}: ${message}` })
      }
    },
    [idFor, product, profile, garmentUrl, token, key, setJob, dropIfRunning, broadcast],
  )

  const jobForFit = useCallback(
    (fit: FitKey): Job | undefined => {
      const t = idFor(fit)
      return t ? jobs[t.id] : undefined
    },
    [idFor, jobs],
  )

  return { ensureFit, jobForFit, ranges }
}
