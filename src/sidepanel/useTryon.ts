// One try-on image per fit (Slim / Regular / Oversized): a single Nano Banana call each, with the user's photo, the
// product photo and a curated prompt for that fit (lib/nanoBanana.ts, docs/nano-banana.md). The size ranges come from
// fit.ts and are shown next to the image, but are not part of the prompt — the images are general looks.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { fitRanges, type FitKey, type FitRanges, type Profile } from '../lib/fit'
import { DEFAULT_MODEL, fitPrompt, mannequinPrompt, runNanoBanana, withFeedback, type Feedback } from '../lib/nanoBanana'
import { blobToDataUrl, normalizeImage } from '../lib/tryon'
import type { ProductInfo } from '../lib/types'

export type Job =
  | { status: 'running'; message: string; started: number }
  | {
      status: 'done'
      image: string
      /** size the image represents (null = illustration at the fit's target room) */
      rep: string | null
      note?: string
      /** the prompt Nano Banana was given */
      prompt?: string
    }
  | { status: 'error'; message: string }
  /** no image on purpose (e.g. the garment type is unknown, so the prompt would have to guess) */
  | { status: 'skipped'; message: string }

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

export function useTryon(product: ProductInfo | null, profile: Profile | null, garmentUrl: string | null, apiKey: string, model: string) {
  // no photo → the garment is shown on a mannequin
  const who = profile?.photo ? `${profile.photo.length}|${profile.photo.slice(-32)}` : 'mannequin'
  const key = product && profile && garmentUrl ? `${garmentUrl}|${who}` : null
  const ranges: FitRanges | null = useMemo(() => (product && profile ? fitRanges(profile, product) : null), [product, profile])
  const [jobs, setJobs] = useState<Record<string, Job>>({})
  const jobsRef = useRef(jobs)
  const garmentRef = useRef(new Map<string, Promise<string>>())
  const ctl = useRef<{ key: string | null; ac: AbortController }>({ key: null, ac: new AbortController() })
  /** which run (its abort signal) owns each job, so a stale run can't block or delete a newer one */
  const owner = useRef(new Map<string, AbortSignal>())
  const modelId = model || DEFAULT_MODEL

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

  useEffect(() => () => ctl.current.ac.abort(), [])

  const idFor = useCallback(
    (fit: FitKey) => {
      if (!key || !ranges || !profile) return null
      // images are general looks: they depend on the photo, the product photo, the fit and the model
      // the garment type is part of the prompt (and the user may choose it when the page doesn't say)
      return { id: `${key}|${fit}|${modelId}|${product?.category}`, range: ranges[fit] }
    },
    [key, ranges, profile, modelId, product?.category],
  )

  const ensureFit = useCallback(
    async (fit: FitKey, force = false, feedback?: Feedback) => {
      const target = idFor(fit)
      if (!target || !product || !profile || !garmentUrl || !apiKey || !key) return
      const { id, range } = target
      const existing = jobsRef.current[id]
      const orphaned = existing?.status === 'running' && !!owner.current.get(id)?.aborted
      // force: retry after an error, or make a new image when the user says this one looks wrong
      if (existing && !orphaned && !(force && (existing.status === 'error' || existing.status === 'done'))) return

      if (product.category === 'unknown') {
        setJob(id, {
          status: 'skipped',
          message: 'Spotlight couldn’t tell whether this is a top, bottoms or a dress.',
        })
        return
      }

      if (ctl.current.key !== key) {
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
      // a new run always replaces what was there (an old image or an error) with the loading state
      setJob(id, { status: 'running', message: 'Loading the product photo…', started })
      let stage = 'product photo'

      try {
        const garment = await memo(garmentRef.current, garmentUrl, () => fetchGarment(garmentUrl))
        stage = 'nano banana'
        status(`Creating the ${fit} look${profile.photo ? '' : ' on a mannequin'} with Nano Banana…`)
        const base = profile.photo ? fitPrompt(product.category, fit, product.title) : mannequinPrompt(product.category, fit, product.title)
        const prompt = withFeedback(base, product.category, fit, feedback)
        const image = await runNanoBanana({ apiKey, model: modelId, personDataUrl: profile.photo, garmentDataUrl: garment, prompt, signal })
        if (signal.aborted) return dropIfRunning(id, signal)
        setJob(id, { status: 'done', image, rep: range.rep, prompt })
      } catch (err) {
        if (signal.aborted) return dropIfRunning(id, signal)
        const message = err instanceof Error ? err.message : String(err)
        const where = stage === 'product photo' ? 'Couldn’t load the product photo' : `Couldn’t make the ${fit} look`
        setJob(id, { status: 'error', message: `${where}: ${message}` })
      }
    },
    [idFor, product, profile, garmentUrl, apiKey, modelId, key, setJob, dropIfRunning],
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
