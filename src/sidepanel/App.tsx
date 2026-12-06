// Spotlight side panel — three-fit flow (docs/three-fits.md):
// 1 About you (photo guide → camera → measurements)  2 Your fit (Slim / Regular / Oversized, with size ranges)
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { EMPTY_PROFILE, FIT_FOR_PREF, FIT_KEYS, FIT_LABEL, areaName, missingSizeInfo, type FitKey, type FitRanges, type Profile } from '../lib/fit'
import { deleteAllData, getGeminiSettings, loadProfile, saveProfile, setSaveEnabled } from '../lib/profile'
import { blobToDataUrl, normalizeImage } from '../lib/tryon'
import { ALPHA_SIZES, NUMERIC_SIZES, WAIST_SIZES } from '../lib/sizes'
import type { Area, Category, PreferredFit, ProductInfo } from '../lib/types'
import { GuidedCamera, type CapturedPhoto } from './GuidedCamera'
import { useProduct } from './useProduct'
import { useTryon, type Job } from './useTryon'
import { ISSUES, issueLabel, type Feedback, type Issue } from '../lib/nanoBanana'
import { pickGarmentImage } from '../lib/garmentPick'
import { Banner, BodyOutline, Chip, Header, LinkButton, NAVY, Primary, Secondary, Sheet, Spinner } from './ui'

const CATEGORY_PICKS_KEY = 'categoryPicks'
const CATEGORY_CHOICES: [Category, string][] = [
  ['tops', 'Top'],
  ['bottoms', 'Bottoms'],
  ['one-pieces', 'Dress / one-piece'],
]

type Screen = 'loading' | 'photo-guide' | 'camera' | 'about' | 'hub'
type SheetState = null | 'mydata' | 'viewphoto' | 'confirm-delete'

const fmtIn = (n: number) => `${n > 0 ? '+' : ''}${n} in`
const roomText = (room: Partial<Record<Area, number>>) =>
  (Object.entries(room) as [Area, number][]).map(([a, v]) => `${areaName(a).toLowerCase()} ${fmtIn(v)}`).join(', ')

async function fileToPhoto(file: Blob): Promise<string> {
  return blobToDataUrl(await normalizeImage(file))
}

export default function App() {
  const { state: productState, refresh } = useProduct()
  const scraped = productState.status === 'ready' ? productState.product : null

  // garment type the user chose for pages where it couldn't be detected (url → category), kept for this browser session
  const [categoryPicks, setCategoryPicks] = useState<Record<string, Category>>({})
  useEffect(() => {
    chrome.storage.session.get(CATEGORY_PICKS_KEY).then((r) => setCategoryPicks((r[CATEGORY_PICKS_KEY] as Record<string, Category>) ?? {}))
  }, [])
  const pickCategory = useCallback((url: string, category: Category | null) => {
    setCategoryPicks((prev) => {
      const next = { ...prev }
      if (category) next[url] = category
      else delete next[url]
      chrome.storage.session.set({ [CATEGORY_PICKS_KEY]: next })
      return next
    })
  }, [])
  const picked = scraped ? categoryPicks[scraped.url] : undefined
  const product = useMemo(() => (scraped && picked ? { ...scraped, category: picked } : scraped), [scraped, picked])

  const [profile, setProfile] = useState<Profile | null>(null)
  const [saveEnabled, setSaveEnabledState] = useState(false)
  const [screen, setScreen] = useState<Screen>('loading')
  const [sheet, setSheet] = useState<SheetState>(null)
  const [photoChecks, setPhotoChecks] = useState<CapturedPhoto['checks']>(null)
  const [token, setToken] = useState<string>('')
  const [model, setModel] = useState<string>('')
  // the fit tab the user picked for the current product (otherwise their preferred fit)
  const [fitChoice, setFitChoice] = useState<{ url: string; fit: FitKey } | null>(null)

  // ── load profile + token ──
  useEffect(() => {
    loadProfile().then(({ profile: p, saveEnabled: s }) => {
      setProfile(p)
      setSaveEnabledState(s)
      setScreen(p ? 'hub' : 'photo-guide')
    })
    const loadGemini = () =>
      getGeminiSettings().then((g) => {
        setToken(g.apiKey)
        setModel(g.model)
      })
    loadGemini()
    const onChange = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'sync' && (changes.geminiKey || changes.geminiModel)) loadGemini()
    }
    chrome.storage.onChanged.addListener(onChange)
    return () => chrome.storage.onChanged.removeListener(onChange)
  }, [])

  const updateProfile = useCallback(
    (p: Profile) => {
      setProfile(p)
      saveProfile(p, saveEnabled)
    },
    [saveEnabled],
  )

  const fit: FitKey = product && fitChoice?.url === product.url ? fitChoice.fit : FIT_FOR_PREF[profile?.preferredFit ?? 'Regular']
  const setFit = (f: FitKey) => product && setFitChoice({ url: product.url, fit: f })

  // always try on the garment-only product photo (not the on-model shot)
  // keyed by the page AND its photo list: a late re-scrape with new photos must not reuse the old pick
  const [garmentPick, setGarmentPick] = useState<{ page: string; url: string; modelPhoto: boolean } | null>(null)
  const photosKey = product ? `${product.url}|${product.images.join('|')}` : null
  useEffect(() => {
    if (!product || !product.images.length) return
    let live = true
    pickGarmentImage(product.url, product.images).then((r) => {
      console.info('[Spotlight] garment photo', r)
      if (live) setGarmentPick({ page: `${product.url}|${product.images.join('|')}`, url: r.url, modelPhoto: r.modelPhoto })
    })
    return () => {
      live = false
    }
  }, [product])
  const garmentUrl = photosKey && garmentPick?.page === photosKey ? garmentPick.url : null
  const usingModelPhoto = !!photosKey && garmentPick?.page === photosKey && garmentPick.modelPhoto

  // ── one try-on image per fit; only the active tab renders ──
  const tryon = useTryon(product, profile, garmentUrl, token, model)
  const { ensureFit } = tryon
  useEffect(() => {
    if (screen === 'hub') ensureFit(fit)
  }, [screen, fit, ensureFit])

  const onPhoto = (dataUrl: string, source: 'camera' | 'upload', checks: CapturedPhoto['checks']) => {
    const base = profile ?? EMPTY_PROFILE
    updateProfile({ ...base, photo: dataUrl, photoSource: source })
    setPhotoChecks(checks)
    setScreen('about')
  }

  const step: 1 | 2 = screen === 'hub' ? 2 : 1

  /** unsaved edits on the About you screen, so switching to "Your fit" with the header tab keeps them */
  const aboutDraft = useRef<Profile | null>(null)
  const saveAbout = (p: Profile) => {
    updateProfile({ ...p, photo: profile?.photo, photoSource: profile?.photoSource })
    aboutDraft.current = null
    setFitChoice(null)
  }

  return (
    <div className="min-h-screen bg-white text-slate-800 text-[14px]">
      <Header
        step={step}
        canFit={!!profile}
        onStep={(n) => {
          if (n === 2 && screen === 'about' && aboutDraft.current) saveAbout(aboutDraft.current)
          setScreen(n === 2 ? 'hub' : profile ? 'about' : 'photo-guide')
        }}
        onMyData={() => setSheet('mydata')}
        onClose={() => window.close()}
      />
      <main className="px-4 py-4 space-y-4">
        {screen === 'loading' && (
          <div className="flex justify-center py-16">
            <Spinner />
          </div>
        )}
        {screen === 'photo-guide' && (
          <PhotoGuide onCamera={() => setScreen('camera')} onUpload={async (f) => onPhoto(await fileToPhoto(f), 'upload', null)} onSkip={() => setScreen('about')} />
        )}
        {screen === 'camera' && (
          <GuidedCamera onCapture={(p) => onPhoto(p.dataUrl, 'camera', p.checks)} onCancel={() => setScreen(profile ? 'about' : 'photo-guide')} />
        )}
        {screen === 'about' && (
          <AboutYou
            profile={profile ?? EMPTY_PROFILE}
            checks={photoChecks}
            category={product?.category ?? 'unknown'}
            onRetake={() => setScreen('camera')}
            onUpload={async (f) => onPhoto(await fileToPhoto(f), 'upload', null)}
            onRemovePhoto={() => profile && updateProfile({ ...profile, photo: undefined, photoSource: undefined })}
            onDraft={(p) => {
              aboutDraft.current = p
            }}
            onContinue={(p) => {
              saveAbout(p)
              setScreen('hub')
            }}
          />
        )}
        {screen === 'hub' && productState.status !== 'ready' && <NoProduct state={productState} onRetry={refresh} />}
        {screen === 'hub' && product && tryon.ranges && (
          <Hub
            product={product}
            profile={profile ?? EMPTY_PROFILE}
            ranges={tryon.ranges}
            fit={fit}
            onFit={setFit}
            job={tryon.jobForFit(fit)}
            token={token}
            usingModelPhoto={usingModelPhoto}
            categoryPicked={!!picked}
            onPickCategory={(c) => pickCategory(product.url, c)}
            onRetry={() => ensureFit(fit, true)}
            onRedo={(fb) => ensureFit(fit, true, fb)}
            onAddPhoto={() => setScreen('photo-guide')}
            onEdit={() => setScreen('about')}
          />
        )}
      </main>

      {sheet === 'mydata' && (
        <MyData
          profile={profile}
          saveEnabled={saveEnabled}
          onClose={() => setSheet(null)}
          onView={() => setSheet('viewphoto')}
          onEdit={() => {
            setSheet(null)
            setScreen('about')
          }}
          onToggleSave={async (on) => {
            setSaveEnabledState(on)
            await setSaveEnabled(on, profile)
          }}
          onDelete={() => setSheet('confirm-delete')}
        />
      )}
      {sheet === 'viewphoto' && profile?.photo && (
        <Sheet title="Your photo" onClose={() => setSheet(null)}>
          <div className="bg-slate-50 rounded-xl p-3 flex justify-center">
            <img src={profile.photo} alt="Your photo" className="max-h-[50vh] object-contain" />
          </div>
          <p className="text-[12px] text-slate-500 mt-2">
            {profile.photoSource === 'camera' ? 'Taken with your camera in Spotlight.' : 'Uploaded by you.'} Only you can see it here; it is sent to a
            Hugging Face try-on model only to create your preview, and is never used to train AI by Spotlight.
          </p>
          <div className="grid grid-cols-2 gap-2 mt-3">
            <Secondary
              onClick={() => {
                setSheet(null)
                setScreen('camera')
              }}
            >
              Retake photo
            </Secondary>
            <Secondary
              danger
              onClick={() => {
                updateProfile({ ...profile, photo: undefined, photoSource: undefined })
                setSheet('mydata')
              }}
            >
              Delete photo
            </Secondary>
          </div>
          <div className="mt-3">
            <LinkButton onClick={() => setSheet('mydata')}>← Back to My data</LinkButton>
          </div>
        </Sheet>
      )}
      {sheet === 'confirm-delete' && (
        <Sheet title="Delete your data?" onClose={() => setSheet('mydata')}>
          <p className="text-[13px] text-slate-600 mb-4">
            This removes your measurements, photo and previews from this browser. It can’t be undone.
          </p>
          <div className="space-y-2">
            <Secondary
              danger
              onClick={async () => {
                await deleteAllData()
                setProfile(null)
                setSaveEnabledState(false)
                setPhotoChecks(null)
                setSheet(null)
                setScreen('photo-guide')
              }}
            >
              Delete everything
            </Secondary>
            <Secondary onClick={() => setSheet('mydata')}>Cancel</Secondary>
          </div>
        </Sheet>
      )}
    </div>
  )
}

// ─── Step 1 ──────────────────────────────────────────────────────────────────
function PhotoGuide({ onCamera, onUpload, onSkip }: { onCamera: () => void; onUpload: (f: File) => void; onSkip: () => void }) {
  const fileRef = useRef<HTMLInputElement>(null)
  return (
    <div className="space-y-3">
      <h1 className="text-[22px] font-semibold">Add a photo (optional)</h1>
      <div>
        <h2 className="font-semibold text-[15px]">Take it right here</h2>
        <p className="text-[13px] text-slate-600 mt-1">
          Put your laptop on a table at about waist height. When the camera turns on, walk back until your whole body fits inside the outline. A
          3-second timer takes the photo, so you don’t need to touch anything.
        </p>
      </div>
      <div className="relative rounded-xl bg-slate-900 flex flex-col items-center justify-center py-6" style={{ aspectRatio: '3 / 4', maxHeight: '48vh' }}>
        <span className="absolute top-2 left-2 text-[11px] bg-slate-700/80 text-white rounded-full px-2 py-0.5 flex items-center gap-1">
          <span className="w-1.5 h-1.5 rounded-full bg-slate-300" /> Camera preview
        </span>
        <BodyOutline className="h-[80%]" stroke="#94a3b8" />
        <span className="text-slate-300 text-[13px] mt-2">Camera is off</span>
      </div>
      <Primary onClick={onCamera}>Turn on camera</Primary>
      <Secondary onClick={() => fileRef.current?.click()}>Upload a photo instead</Secondary>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) onUpload(f)
          e.target.value = ''
        }}
      />
      <p className="text-[12px] text-slate-500">Best results: fitted clothes, plain background, arms relaxed at your sides, head to feet in the frame.</p>
      <div className="text-center">
        <LinkButton onClick={onSkip}>Skip — continue without a photo</LinkButton>
      </div>
    </div>
  )
}

function NumField({ label, value, onChange, suffix = 'in' }: { label: string; value?: number; onChange: (v?: number) => void; suffix?: string }) {
  return (
    <label className="block">
      <span className="text-[13px] text-slate-700">{label}</span>
      <div className="mt-1 flex items-center border border-slate-300 rounded-lg px-2.5 py-2 focus-within:border-slate-600">
        <input
          type="number"
          inputMode="decimal"
          step="0.5"
          min="0"
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
          className="w-full outline-none text-[14px] bg-transparent"
          placeholder="–"
        />
        <span className="text-slate-400 text-[13px] ml-1">{suffix}</span>
      </div>
    </label>
  )
}

function SizeSelect({ label, value, options, onChange }: { label: string; value?: string; options: string[]; onChange: (v?: string) => void }) {
  return (
    <label className="block">
      <span className="text-[13px] font-medium text-slate-700">{label}</span>
      <select
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value || undefined)}
        className="mt-1 w-full border border-slate-300 rounded-lg px-2.5 py-2 bg-white text-[14px]"
      >
        <option value="">Not sure</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    </label>
  )
}

function AboutYou({
  profile,
  checks,
  category,
  onRetake,
  onUpload,
  onRemovePhoto,
  onDraft,
  onContinue,
}: {
  profile: Profile
  checks: CapturedPhoto['checks']
  category: Category
  onRetake: () => void
  onUpload: (f: File) => void
  onRemovePhoto: () => void
  onDraft: (p: Profile) => void
  onContinue: (p: Profile) => void
}) {
  const [draft, setDraft] = useState<Profile>(profile)
  useEffect(() => {
    onDraft(draft)
  }, [draft, onDraft])
  const [metric, setMetric] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const m = draft.measurements
  const setM = (k: keyof Profile['measurements']) => (v?: number) =>
    setDraft({ ...draft, measurements: { ...m, [k]: v == null ? undefined : metric ? Math.round((v / 2.54) * 10) / 10 : v } })
  const show = (v?: number) => (v == null ? undefined : metric ? Math.round(v * 2.54) : v)
  const ft = draft.heightIn != null ? Math.floor(draft.heightIn / 12) : undefined
  const inch = draft.heightIn != null ? Math.round(draft.heightIn % 12) : undefined
  const unit = metric ? 'cm' : 'in'

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-[22px] font-semibold">Tell us about you</h1>
        <p className="text-[13px] text-slate-600 mt-1">Your measurements shape the size recommendation. Adding a photo is optional.</p>
      </div>

      <div className="flex justify-end">
        <div className="inline-flex rounded-md bg-slate-100 p-0.5 text-[12px]">
          {['ft/in', 'cm'].map((u) => (
            <button
              key={u}
              onClick={() => setMetric(u === 'cm')}
              className={`px-2 py-0.5 rounded ${metric === (u === 'cm') ? 'bg-white shadow font-semibold' : 'text-slate-500'}`}
            >
              {u}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        {metric ? (
          <NumField label="Height" suffix="cm" value={draft.heightIn != null ? Math.round(draft.heightIn * 2.54) : undefined} onChange={(v) => setDraft({ ...draft, heightIn: v == null ? undefined : v / 2.54 })} />
        ) : (
          <div className="grid grid-cols-2 gap-1.5">
            <NumField label="Height" suffix="ft" value={ft} onChange={(v) => setDraft({ ...draft, heightIn: v == null ? undefined : v * 12 + (inch ?? 0) })} />
            <NumField label="&nbsp;" suffix="in" value={inch} onChange={(v) => setDraft({ ...draft, heightIn: (ft ?? 0) * 12 + (v ?? 0) })} />
          </div>
        )}
        <SizeSelect
          label={category === 'tops' ? 'Usual top size' : 'Usual bottom size'}
          value={category === 'tops' ? draft.usualSize.tops : draft.usualSize.bottoms}
          options={category === 'tops' ? ALPHA_SIZES : [...WAIST_SIZES, ...NUMERIC_SIZES.map((n) => `${n} `.trim()), ...ALPHA_SIZES].filter((v, i, a) => a.indexOf(v) === i)}
          onChange={(v) => setDraft({ ...draft, usualSize: { ...draft.usualSize, [category === 'tops' ? 'tops' : 'bottoms']: v } })}
        />
      </div>
      <SizeSelect
        label={category === 'tops' ? 'Usual bottom size (optional)' : 'Usual top size (optional)'}
        value={category === 'tops' ? draft.usualSize.bottoms : draft.usualSize.tops}
        options={category === 'tops' ? [...WAIST_SIZES, ...ALPHA_SIZES] : ALPHA_SIZES}
        onChange={(v) => setDraft({ ...draft, usualSize: { ...draft.usualSize, [category === 'tops' ? 'bottoms' : 'tops']: v } })}
      />

      <div>
        <h2 className="text-[14px] font-semibold">Body measurements</h2>
        <div className="grid grid-cols-2 gap-3 mt-1.5">
          <NumField label="Chest" suffix={unit} value={show(m.chest)} onChange={setM('chest')} />
          <NumField label="Waist" suffix={unit} value={show(m.waist)} onChange={setM('waist')} />
          <NumField label="Hips" suffix={unit} value={show(m.hips)} onChange={setM('hips')} />
          <NumField label="Inseam" suffix={unit} value={show(m.inseam)} onChange={setM('inseam')} />
        </div>
        <p className="text-[12px] text-slate-500 mt-1.5">
          Measure around your chest and natural waist, and the fullest part of your hips. Inseam runs from crotch to ankle. Leave blank if unsure.
        </p>
      </div>

      <div>
        <h2 className="text-[14px] font-semibold mb-1.5">Preferred fit</h2>
        <div className="flex gap-2">
          {(['Snug', 'Regular', 'Relaxed'] as PreferredFit[]).map((f) => (
            <Chip key={f} selected={draft.preferredFit === f} onClick={() => setDraft({ ...draft, preferredFit: f })}>
              {FIT_LABEL[FIT_FOR_PREF[f]]}
            </Chip>
          ))}
        </div>
      </div>

      {profile.photo ? (
        <div className="border border-slate-200 rounded-xl p-3 flex gap-3">
          <img src={profile.photo} alt="Your photo" className="w-20 h-28 object-cover rounded-lg bg-slate-100" />
          <div className="text-[13px] space-y-1">
            {checks ? (
              <>
                <div className={`font-semibold ${checks.fullBody && checks.facing && checks.lighting ? 'text-emerald-700' : 'text-amber-700'}`}>
                  {checks.fullBody && checks.facing && checks.lighting ? '✓ Photo looks good' : 'Photo could be better'}
                </div>
                <ul className="text-[12px] space-y-0.5">
                  <li>{checks.fullBody ? '🟢' : '🟠'} Full body visible</li>
                  <li>{checks.facing ? '🟢' : '🟠'} Facing the camera</li>
                  <li>{checks.lighting ? '🟢' : '🟠'} Good lighting</li>
                </ul>
              </>
            ) : (
              <p className="text-[12px] text-slate-600">Make sure your whole body is visible, facing the camera, in good light.</p>
            )}
            <div className="flex gap-3 pt-1">
              <LinkButton onClick={onRetake}>Retake photo</LinkButton>
              <LinkButton onClick={() => fileRef.current?.click()}>Upload</LinkButton>
              <LinkButton onClick={onRemovePhoto}>Remove</LinkButton>
            </div>
          </div>
        </div>
      ) : (
        <div className="border border-dashed border-slate-300 rounded-xl p-3 text-[13px] flex items-center justify-between">
          <span className="text-slate-600">No photo — you’ll get a size recommendation without a preview.</span>
          <div className="flex gap-3 shrink-0 ml-2">
            <LinkButton onClick={onRetake}>Camera</LinkButton>
            <LinkButton onClick={() => fileRef.current?.click()}>Upload</LinkButton>
          </div>
        </div>
      )}
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) onUpload(f)
          e.target.value = ''
        }}
      />

      <p className="text-[12px] text-slate-500">🔒 Private to this browser session. Nothing is kept after you close Chrome unless you turn saving on in My data.</p>
      <Primary onClick={() => onContinue({ ...draft, photo: profile.photo, photoSource: profile.photoSource })}>Continue</Primary>
    </div>
  )
}

// ─── Step 2 ──────────────────────────────────────────────────────────────────
function NoProduct({ state, onRetry }: { state: ReturnType<typeof useProduct>['state']; onRetry: () => void }) {
  if (state.status === 'loading')
    return (
      <div className="flex items-center gap-2 text-slate-600 py-10 justify-center">
        <Spinner /> Reading this product page…
      </div>
    )
  return (
    <div className="text-center py-10 space-y-3">
      <div className="text-4xl">👕</div>
      <p className="text-slate-600">{state.status === 'unsupported' ? state.reason : ''}</p>
      <LinkButton onClick={onRetry}>Check this page again</LinkButton>
    </div>
  )
}


function PreviewBox({
  job,
  token,
  hasPhoto,
  caption,
  fit,
  onRetry,
  onRedo,
  onAddPhoto,
  onPickCategory,
}: {
  job: Job | undefined
  token: string
  hasPhoto: boolean
  caption: string
  fit: FitKey
  /** make a new image, telling the model what was wrong */
  onRedo: (fb: Feedback) => void
  /** retry after an error, or make a new image */
  onRetry: () => void
  onAddPhoto: () => void
  onPickCategory: (c: Category) => void
}) {
  // the "looks wrong" panel belongs to one image: a new image (or another fit tab) closes it
  const [wrongFor, setWrongFor] = useState<{ job: Job; types: boolean; issues: Issue[]; note: string } | null>(null)
  const wrong = job && wrongFor?.job === job ? wrongFor : null
  const setWrongOpen = (open: boolean) => setWrongFor(open && job ? { job, types: false, issues: [], note: '' } : null)
  const patchWrong = (p: Partial<NonNullable<typeof wrongFor>>) => wrong && setWrongFor({ ...wrong, ...p })
  const toggleIssue = (i: Issue) => wrong && patchWrong({ issues: wrong.issues.includes(i) ? wrong.issues.filter((x) => x !== i) : [...wrong.issues, i] })
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (job?.status !== 'running') return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [job?.status])
  const current = job

  let body
  if (!token) {
    body = (
      <div className="text-center px-4 space-y-2">
        <p className="text-[13px] text-slate-600">Add your Gemini API key in Settings to generate previews.</p>
        <LinkButton onClick={() => chrome.runtime.openOptionsPage()}>Open settings</LinkButton>
      </div>
    )
  } else if (current?.status === 'done') {
    body = <img src={current.image} alt="AI try-on preview" className="max-h-[52vh] w-auto rounded-lg" />
  } else if (current?.status === 'skipped') {
    body = (
      <div className="text-center px-4 space-y-3">
        <BodyOutline className="h-20 mx-auto text-slate-300" />
        <p className="text-[14px] font-semibold text-slate-800">What kind of garment is this?</p>
        <p className="text-[12px] text-slate-600">Spotlight couldn’t tell from the page. Pick one and it will make the try-on.</p>
        <div className="flex flex-wrap justify-center gap-2">
          {CATEGORY_CHOICES.map(([c, label]) => (
            <Chip key={c} onClick={() => onPickCategory(c)}>
              {label}
            </Chip>
          ))}
        </div>
      </div>
    )
  } else if (current?.status === 'error') {
    body = (
      <div className="text-center px-4 space-y-2">
        <p className="text-[13px] text-red-700">{current.message}</p>
        <LinkButton onClick={onRetry}>Try again</LinkButton>
      </div>
    )
  } else {
    const secs = current?.status === 'running' ? Math.round((now - current.started) / 1000) : 0
    body = (
      <div className="text-center px-4 space-y-2">
        <Spinner className="w-7 h-7 mx-auto" />
        <p className="text-[13px] text-slate-600">{current?.status === 'running' ? current.message : 'Starting…'}</p>
        <p className="text-[11px] text-slate-400">{secs}s · each fit usually takes 10–30 seconds</p>
      </div>
    )
  }
  const done = current?.status === 'done'
  return (
    <div className="space-y-2">
      <div className="bg-slate-50 rounded-xl min-h-[220px] flex items-center justify-center p-2">{body}</div>
      {!hasPhoto && (
        <p className="text-center text-[12px] text-slate-600">
          Shown on a mannequin because you haven’t added a photo · <LinkButton onClick={onAddPhoto}>Add a photo</LinkButton> to see it on you
        </p>
      )}
      {done && (
        <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-[12px] text-amber-900">
          <p className="font-semibold">✦ This is an AI-generated image, and AI can make mistakes.</p>
          <p className="mt-0.5">{caption}</p>
        </div>
      )}
      {done && (
        <div className="text-center">
          {!wrong ? (
            <LinkButton onClick={() => setWrongOpen(true)}>Something look wrong?</LinkButton>
          ) : (
            <div className="border border-slate-200 rounded-lg p-3 text-left space-y-2.5 text-[12px] text-slate-700">
              <p className="font-semibold text-[13px] text-slate-800">What looks wrong?</p>
              <p className="text-slate-500">Pick anything that applies. The new image will be told to fix it.</p>
              <div className="flex flex-wrap gap-1.5">
                {ISSUES.filter((i) => hasPhoto || (i !== 'body' && i !== 'old-clothes')).map((i) => (
                  <Chip key={i} selected={wrong.issues.includes(i)} onClick={() => toggleIssue(i)}>
                    {issueLabel(i, fit)}
                  </Chip>
                ))}
                <Chip selected={wrong.types} onClick={() => patchWrong({ types: !wrong.types })}>
                  Wrong kind of garment
                </Chip>
              </div>
              {wrong.types && (
                <div className="bg-slate-50 rounded-lg p-2 space-y-1.5">
                  <p className="text-slate-600">What is it? Choosing one makes a new image.</p>
                  <div className="flex flex-wrap gap-1.5">
                    {CATEGORY_CHOICES.map(([c, label]) => (
                      <Chip key={c} onClick={() => onPickCategory(c)}>
                        {label}
                      </Chip>
                    ))}
                  </div>
                </div>
              )}
              <label className="block">
                <span className="text-slate-600">Anything else? (optional)</span>
                <textarea
                  value={wrong.note}
                  onChange={(e) => patchWrong({ note: e.target.value })}
                  maxLength={300}
                  rows={2}
                  placeholder="e.g. the skirt should have two layers of ruffles"
                  className="mt-1 w-full border border-slate-300 rounded-lg px-2 py-1.5 text-[13px] resize-none focus:outline-none focus:border-slate-500"
                />
              </label>
              <Primary onClick={() => onRedo({ issues: wrong.issues, note: wrong.note })}>
                {wrong.issues.length || wrong.note.trim() ? 'Make a new image with these fixes' : 'Make a new image'}
              </Primary>
              <div className="text-center">
                <LinkButton onClick={() => setWrongOpen(false)}>Cancel</LinkButton>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function Hub({
  product,
  profile,
  ranges,
  fit,
  onFit,
  job,
  token,
  usingModelPhoto,
  categoryPicked,
  onPickCategory,
  onRetry,
  onRedo,
  onAddPhoto,
  onEdit,
}: {
  product: ProductInfo
  profile: Profile
  ranges: FitRanges
  fit: FitKey
  onFit: (f: FitKey) => void
  job: Job | undefined
  token: string
  usingModelPhoto: boolean
  /** the garment type was chosen by the user (the page didn't say) */
  categoryPicked: boolean
  onPickCategory: (c: Category | null) => void
  onRetry: () => void
  onRedo: (fb: Feedback) => void
  onAddPhoto: () => void
  onEdit: () => void
}) {
  const r = ranges[fit]
  const none = ranges.basis === 'none'
  const missing = missingSizeInfo(profile, product, ranges)
  const soldOut = r.sizes.filter((sz) => !ranges.rows.find((row) => row.size === sz)?.available)
  const caption = `The garment’s shape and size might not look exactly right.${profile.photo ? ' Your body may also be changed, for example made slimmer, taller or a different shape than in your photo.' : ''} The size recommendation below is based on your measurements and ${product.site}’s size guide.`

  return (
    <div className="space-y-4">
      <div>
        <p className="text-[12px] text-slate-500 truncate" title={product.title}>
          {product.site} · {product.title}
        </p>
        {categoryPicked && (
          <p className="text-[12px] text-slate-500 mt-0.5">
            You said this is {CATEGORY_CHOICES.find(([c]) => c === product.category)?.[1].toLowerCase() ?? product.category} ·{' '}
            <button onClick={() => onPickCategory(null)} className="font-semibold hover:underline" style={{ color: NAVY }}>
              Change
            </button>
          </p>
        )}
        <h1 className="text-[22px] font-semibold mt-0.5">How do you want it to fit?</h1>
      </div>

      {none && (
        <Banner tone="amber" action={missing.canAdd ? <LinkButton onClick={onEdit}>Add</LinkButton> : undefined}>
          {missing.text}
        </Banner>
      )}

      <div role="tablist" aria-label="Fit" className="grid grid-cols-3 gap-1 bg-slate-100 rounded-xl p-1">
        {FIT_KEYS.map((k) => {
          const active = k === fit
          return (
            <button
              key={k}
              role="tab"
              aria-selected={active}
              onClick={() => onFit(k)}
              className={`rounded-lg py-2 px-1 text-center transition ${active ? 'bg-white shadow font-semibold' : 'text-slate-600 hover:bg-white/60'}`}
            >
              <span className="block text-[14px]">{FIT_LABEL[k]}</span>
              <span className="block text-[11px] text-slate-500">{none ? '—' : ranges[k].label ? `Size ${ranges[k].label}` : 'No size'}</span>
            </button>
          )
        })}
      </div>

      <div className="border border-slate-200 rounded-xl p-3 space-y-3">
        <PreviewBox job={job} token={token} hasPhoto={!!profile.photo} caption={caption} fit={fit} onRetry={onRetry} onRedo={onRedo} onAddPhoto={onAddPhoto} onPickCategory={onPickCategory} />
        {usingModelPhoto && (
          <p className="text-[12px] text-slate-500">
            This page has no photo of just the clothing, so the try-on uses the photo of the model — it may copy how the model wears it.
          </p>
        )}
        <div>
          <p className="text-[12px] text-slate-500">Recommended sizes for {fit === 'oversized' ? 'an' : 'a'} {FIT_LABEL[fit].toLowerCase()} fit</p>
          <p className="text-[26px] font-semibold leading-tight" style={{ color: NAVY }}>
            {none ? '—' : r.label || 'No size'}
          </p>
          {!none && r.empty && (
            <p className="text-[12px] text-slate-600 mt-1">
              {r.whyEmpty ?? `No size of this product gives ${fit === 'oversized' ? 'an' : 'a'} ${FIT_LABEL[fit].toLowerCase()} fit on you.`}
            </p>
          )}
          {r.caveat && <p className="text-[12px] text-amber-700 mt-1">{r.caveat}</p>}
          {soldOut.length > 0 && <p className="text-[12px] text-red-600 mt-1">Sold out on this page: {soldOut.join(', ')}</p>}
          {!none && ranges.estimated && (
            <p className="text-[12px] text-slate-500 mt-1">
              Estimated{ranges.measurementSource === 'usual size' ? ' from your usual size' : ranges.basis === 'usual-size' ? ' from your usual size (no size chart)' : ''} — add
              your measurements for a closer match.
            </p>
          )}
        </div>
        {job?.status === 'done' && job.note && <p className="text-[12px] text-slate-600">{job.note}</p>}
      </div>

      <SizesExplainer ranges={ranges} product={product} />
      <FitExplainer fit={fit} job={job} product={product} />

      <p className="text-[12px] text-slate-500">✦ AI-generated image · AI can make mistakes · the real fit may differ</p>
    </div>
  )
}

function Disclosure({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="border border-slate-200 rounded-xl px-3 py-2 group">
      <summary className="cursor-pointer select-none text-[14px] font-semibold flex items-center justify-between" style={{ color: NAVY }}>
        {title}
        <span className="text-slate-400 group-open:rotate-180 transition">▾</span>
      </summary>
      <div className="mt-2 text-[12px] text-slate-700 space-y-2">{children}</div>
    </details>
  )
}

function SizesExplainer({ ranges, product }: { ranges: FitRanges; product: ProductInfo }) {
  const { bands } = ranges
  const fs = product.fitSummary
  const measured = Object.entries(ranges.measurements) as [Area, number][]
  return (
    <Disclosure title="How we got these sizes">
      <p>
        {ranges.basis === 'chart' ? (
          <>
            From <b>{product.site}</b>’s <b>body-measurement</b> size chart (the body each size is made for), compared with your body measurements.
          </>
        ) : ranges.basis === 'usual-size' ? (
          <>
            {product.garmentChartIgnored
              ? 'This page only lists garment measurements (the clothing itself), which can’t be compared with your body measurements'
              : 'This page has no usable body-measurement chart'}
            , so sizes are estimated from your usual size (<b>{ranges.usual}</b>), assuming about {ranges.step} in per size.
          </>
        ) : (
          <>We need your usual size or measurements to recommend sizes.</>
        )}
      </p>
      {measured.length > 0 && (
        <p>
          <b>Your measurements</b> ({ranges.measurementSource === 'you' ? 'entered by you' : `estimated from your usual size ${ranges.usual}`}):{' '}
          {measured.map(([a, v]) => `${areaName(a).toLowerCase()} ${Math.round(v * 10) / 10} in`).join(' · ')}
        </p>
      )}
      <div>
        <p className="font-semibold">Fit rules</p>
        <ul className="list-disc pl-4 space-y-0.5">
          <li>
            <b>Room</b> = how much bigger (+) or smaller (−) a size is than you. Inside a size’s chart range counts as 0.
          </li>
          <li>
            Deciding area:{' '}
            {product.category === 'tops'
              ? 'chest (waist if there’s no chest).'
              : product.category === 'bottoms'
                ? 'the tightest of waist and hips — and the waist must stay between −1 and +2 in, or the size won’t stay up/close.'
                : 'the tightest of chest, waist and hips.'}
          </li>
          <li>
            Slim: {bands.slim[0]} to {bands.slim[1]} in · Regular: {bands.regular[0]} to +{bands.regular[1]} in (the closest 1–2 sizes) · Oversized: +{bands.oversized[0]} to +
            {bands.oversized[1]} in.
          </li>
        </ul>
      </div>
      <div>
        <p className="font-semibold">Reviews</p>
        <p>
          {fs ? (
            <>
              {fs.detail}.{' '}
              {ranges.reviewShiftIn !== 0
                ? `Because shoppers say it runs ${fs.runs}, every size counts as ${Math.abs(ranges.reviewShiftIn)} in ${ranges.reviewShiftIn < 0 ? 'smaller' : 'bigger'} (half a size step × how strongly reviews agree).`
                : 'Reviews say it fits true to size, so no adjustment.'}
            </>
          ) : (
            'No fit information found in this page’s reviews, so no adjustment.'
          )}{' '}
          Read {product.reviews.length} review{product.reviews.length === 1 ? '' : 's'} on this page
          {product.rating?.count ? ` (★ ${product.rating.value.toFixed(1)} from ${product.rating.count})` : ''}.
        </p>
      </div>
      {ranges.rows.length > 0 && ranges.basis !== 'none' && (
        <div className="overflow-x-auto">
          <table className="w-full text-[11px] border-collapse">
            <thead>
              <tr className="text-left text-slate-500 border-b border-slate-200">
                <th className="py-1 pr-2">Size</th>
                {ranges.basis === 'chart' && <th className="py-1 pr-2">Chart</th>}
                <th className="py-1 pr-2">Room</th>
                <th className="py-1">Fit</th>
              </tr>
            </thead>
            <tbody>
              {ranges.rows.map((row) => (
                <tr key={row.size} className="border-b border-slate-100 align-top">
                  <td className={`py-1 pr-2 font-semibold ${row.available ? '' : 'line-through text-slate-400'}`}>{row.size}</td>
                  {ranges.basis === 'chart' && (
                    <td className="py-1 pr-2 text-slate-500">
                      {ranges.areas
                        .filter((a) => row.chart?.[a])
                        .map((a) => {
                          const [lo, hi] = row.chart![a]!
                          return `${areaName(a).toLowerCase()} ${lo === hi ? lo : `${lo}–${hi}`}`
                        })
                        .join(', ') || '—'}
                    </td>
                  )}
                  <td className="py-1 pr-2">{roomText(row.room) || '—'}</td>
                  <td className="py-1">{row.fit ? FIT_LABEL[row.fit] : <span className="text-slate-400">{row.note ?? '—'}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {ranges.unranked.length > 0 && <p className="text-slate-500">Not compared (unknown size format): {ranges.unranked.join(', ')}</p>}
    </Disclosure>
  )
}

function FitExplainer({ fit, job, product }: { fit: FitKey; job: Job | undefined; product: ProductInfo }) {
  const done = job?.status === 'done' ? job : null
  return (
    <Disclosure title="How we determined the fit (and made the image)">
      <ul className="list-disc pl-4 space-y-0.5">
        <li><b>Slim</b> — about ½–3 in smaller than you: close to the body.</li>
        <li><b>Regular</b> — your measurements fall inside the size’s range (or within ½–1 in).</li>
        <li><b>Oversized</b> — 1 in or more bigger than you: relaxed to boxy/baggy.</li>
      </ul>
      <p>
        <b>The image</b> shows a general {FIT_LABEL[fit].toLowerCase()} look of this product on you. It is not drawn from the exact measurements in{' '}
        {product.site}’s size guide, so it approximates the fit — use the size range for the actual size.
      </p>
      <p>
        <b>How it’s made:</b> one call to Nano Banana (Google’s Gemini image model) with your photo, the product photo and a fixed
        description of a {FIT_LABEL[fit].toLowerCase()} fit for this kind of garment. Your measurements and the size range above are not part of the
        prompt, so the image shows the general look of the fit, not a specific size.
      </p>
      {done?.prompt && (
        <details className="text-[11px] text-slate-500">
          <summary className="cursor-pointer">Prompt used</summary>
          <p className="mt-1">{done.prompt}</p>
        </details>
      )}
    </Disclosure>
  )
}

// ─── My data ─────────────────────────────────────────────────────────────────
function MyData({
  profile,
  saveEnabled,
  onClose,
  onView,
  onEdit,
  onToggleSave,
  onDelete,
}: {
  profile: Profile | null
  saveEnabled: boolean
  onClose: () => void
  onView: () => void
  onEdit: () => void
  onToggleSave: (on: boolean) => void
  onDelete: () => void
}) {
  const p = profile ?? EMPTY_PROFILE
  const h = p.heightIn != null ? `${Math.floor(p.heightIn / 12)} ft ${Math.round(p.heightIn % 12)} in` : '—'
  const ms = Object.entries(p.measurements)
    .filter(([, v]) => v != null)
    .map(([k, v]) => `${k} ${v} in`)
    .join(' · ')
  return (
    <Sheet title="My data" onClose={onClose}>
      <p className="text-[13px] text-slate-600 mb-3">Everything Spotlight knows about you right now.</p>
      <dl className="bg-slate-50 rounded-xl p-3 text-[13px] space-y-2">
        {[
          ['Height', h],
          ['Usual sizes', [p.usualSize.tops && `top ${p.usualSize.tops}`, p.usualSize.bottoms && `bottom ${p.usualSize.bottoms}`].filter(Boolean).join(' · ') || '—'],
          ['Preferred fit', FIT_LABEL[FIT_FOR_PREF[p.preferredFit]]],
          ['Measurements', ms || '—'],
        ].map(([k, v]) => (
          <div key={k} className="flex justify-between gap-3">
            <dt className="text-slate-500">{k}</dt>
            <dd className="font-semibold text-right">{v}</dd>
          </div>
        ))}
        <div className="flex justify-between items-center">
          <dt className="text-slate-500">Photo</dt>
          <dd className="flex items-center gap-2">
            {p.photo ? (
              <>
                <img src={p.photo} alt="" className="w-8 h-11 object-cover rounded" />
                <span className="font-semibold">Your photo</span>
                <LinkButton onClick={onView}>View</LinkButton>
              </>
            ) : (
              <span className="font-semibold">None</span>
            )}
          </dd>
        </div>
      </dl>
      <div className="space-y-2 mt-3">
        <Secondary onClick={onEdit}>Edit my details</Secondary>
        <label className="flex items-center justify-between border border-slate-300 rounded-lg px-3 py-2.5 cursor-pointer">
          <span>
            <span className="block text-[14px] font-semibold">Save for next time</span>
            <span className="block text-[12px] text-slate-500">
              {saveEnabled ? 'On · kept on this device until you delete it.' : 'Off · cleared when you close Chrome.'}
            </span>
          </span>
          <input type="checkbox" checked={saveEnabled} onChange={(e) => onToggleSave(e.target.checked)} className="w-5 h-5 accent-slate-700" />
        </label>
        <p className="text-[11px] text-slate-500">
          Previews are made by sending your photo and the product photo to Google’s Gemini API (Nano Banana) with your API key.
        </p>
        <Secondary danger onClick={onDelete}>
          Delete my data
        </Secondary>
      </div>
    </Sheet>
  )
}
