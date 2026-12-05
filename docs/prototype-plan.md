# Spotlight — Working Prototype Plan

Status: draft for review · Source of truth for UI: Figma "594 Prototype" → page "Prototype 3"

## 1. Goal

Turn the current Chrome extension (floating button + iframe popup + single try-on call) into a
working prototype of the Figma "Prototype 3" flow, usable on large clothing retailers
(Everlane, Uniqlo, H&M, Zara, Gap/Old Navy, Nordstrom, Levi's, Abercrombie, Amazon fashion).

"Working" means: a real user on a real product page can enter measurements, take a guided camera
photo (or upload one), get a size recommendation with per-area fit labels, see an AI try-on of
the recommended size, compare a second size, correct the preview, and have Spotlight select the
chosen size on the retailer page. Pixel-perfect styling is out of scope for this pass.

Non-goals (this pass): background removal, accounts/sync, mobile, checkout automation (we only
click the size button, never "Add to bag"), training/collecting data.

## 2. Figma flow being implemented

Header (all screens): "✦ Spotlight", "My data" link, close ✕, stepper `1 About you — 2 Try on — 3 Select size`.

| Step | Screen (Figma frame) | Content |
|---|---|---|
| 1 | Setup · photo guide | "Add a photo (optional)". Explains laptop-at-waist-height, walk back until whole body fits outline, 3-s timer. Dark camera preview with body-outline guide. "Turn on camera" / upload. |
| 1 | Camera · Step back | Live preview + orange outline + amber banner "Step back — we can only see your upper body". Cancel. |
| 1 | Camera · Hold still | Green outline, big countdown 3-2-1, green banner "Perfect, hold still. Taking your photo in 3…" |
| 1 | Setup · photo 1 | "Tell us about you": Height (ft/in ↔ cm), Usual size (dropdown), Body measurements (waist, hips, inseam; chest for tops), Preferred fit chips (Snug/Regular/Relaxed), photo card with quality checklist (full body visible / facing camera / lighting) + Retake/Remove, privacy note, Continue. |
| 2 | Hub · Photo N | "Recommended size: waist 29", photo-source chip, size card: AI try-on image, "Fit looks off? Tap what doesn't match you:" chips (Hips, Waist, Leg shape, Length, Something else), per-area fit rows (Waist/Hips/Thigh — or Chest/Shoulders/Length for tops) with colored dots (Snug/Tight red, Regular navy, Relaxed green, Loose grey), "Choose size 29" primary, "AI-generated preview · actual fit may differ", "Compare another size" size pills (recommended marked). |
| 2 | Hub · Photo 1 · Why | Same + explanation of why that size was recommended. |
| 2 | Fix · Choose problem / Hips selected | Bottom sheet: problem chips ("Hips look too narrow", "Length is wrong", …), "Tell us more (optional)" text, "This only changes your preview…", Update preview / Cancel. |
| 2 | Hub · Corrected | Banner "✓ Fit updated for wider hips" + Undo; re-rendered preview with updated fit rows. |
| 2 | Compare · Photo N | "← Back to recommended size", "Compare sizes": two cards side by side (image, fit rows, "Select N"). |
| 3 | Decide · N (Corrected) | ✓ "Size 33 selected" — "We selected waist 33 on the Everlane page". Summary table (Your choice, How sure Spotlight is, What to expect, Your correction), returns note, Done / Compare again. |
| — | Data · Saving on/off / View photo / Confirm delete | "My data" sheet: everything Spotlight knows (height, usual size, fit, measurements, photo thumbnail + View, corrections), Edit my details, "Save for next time" toggle, Delete my data (confirm). View photo sheet: Retake / Delete photo. |

## 3. Architecture

### 3.1 Surfaces

* **Chrome Side Panel** (`side_panel.default_path = sidepanel.html`) replaces the injected iframe as
  the main UI. It matches Figma (docked right, full height, opened from the toolbar "Spotlight"
  button) and avoids the iframe camera-permission problem.
  `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })`. The old `popup.html`
  action popup is removed.
* **Content script** keeps the floating button on detected product pages; clicking it sends
  `OPEN_PANEL` and the background calls `chrome.sidePanel.open({ tabId })` (allowed because it
  runs in response to the user gesture). If that throws, the button shows a tooltip "Click the
  Spotlight icon in the toolbar".
* **Camera tab** (`options.html#camera`) stays as fallback for first-time camera permission:
  side panels cannot show the permission prompt, so on `NotAllowedError` the panel opens the tab,
  the user grants once for the extension origin, and from then on the side panel camera works.

### 3.2 Product scraping (content script, on demand)

The side panel asks the active tab's content script: `chrome.tabs.sendMessage(tabId, {type:'SCRAPE_PRODUCT'})`
→ `ProductInfo`:

```ts
interface ProductInfo {
  url: string; site: string; title: string; brand?: string; price?: string
  category: 'tops' | 'bottoms' | 'one-pieces' | 'unknown'
  images: { url: string; score: number; photoType: 'flat-lay'|'ghost-mannequin'|'on-model'|'auto' }[]  // best first
  sizes: { label: string; available: boolean }[]
  sizeChart?: { unit: 'in'|'cm'; columns: string[]; rows: Record<string, Record<string, [number, number]>> } // size → measurement → [min,max]
  modelInfo?: string                    // "Model is 5'10", wearing a size 26"
  fitSummary?: { runs: 'small'|'true'|'large'; votes: number; source: 'widget'|'reviews' }
  rating?: { value: number; count: number }
  reviews: { text: string; rating?: number; size?: string; fit?: string }[]  // up to 20
}
```

Extraction layers (first hit wins per field, results merged):

1. **Structured data** — JSON-LD `Product`/`ProductGroup` (name, brand, image[], offers.price,
   aggregateRating, review[], hasVariant[].size), microdata `itemprop`, OpenGraph/product meta.
2. **Site adapters** — tiny per-host selector maps for fields structured data misses
   (e.g. Amazon `#landingImage[data-old-hires]`, `#productTitle`, `#variation_size_name`;
   Everlane/Uniqlo/H&M/Zara/Gap size button containers and review widgets). Adapters are
   data, not code paths: `{ host: RegExp, title?, images?, sizeButtons?, reviews?, sizeChart? }`.
3. **Generic heuristics**
   * images: existing scorer in `content.ts` (keep), extended to return the ranked list and to
     read `srcset`/`data-src` for the largest candidate;
   * sizes: elements (button/label/option/li[role=radio]) inside the container nearest a
     "Size" heading whose text matches a size token (`XXS–4XL`, `0–40`, `24–40`, `S/M`, `30x32`);
     availability from `disabled`, `aria-disabled`, strike-through class;
   * size chart: any `<table>` (including hidden modal content already in the DOM) whose header or
     first column contains ≥2 size tokens and whose rows mention waist/hip/chest/bust/inseam/length;
     numbers parsed as single values or ranges, unit from text (`in`/`cm`/`"`);
   * reviews: `[itemprop=review]`, then known widget containers (Bazaarvoice `.bv-content-item`,
     Yotpo `.yotpo-review`, PowerReviews `.pr-review`, Okendo `.oke-w-review`, Turnto, Stamped),
     then generic `[class*=review]` blocks with 40–1500 chars of text;
   * fit summary: widget text ("Runs small", "True to size", fit slider `aria-valuenow`) else
     keyword vote over review texts (runs small / size up / tight vs runs large / size down / loose
     vs true to size / fits perfectly).

Size-chart modals that are only fetched on click are out of scope; if no chart is found the
recommendation falls back to usual size + fit summary (§3.3) and says so.

### 3.3 Size recommendation (pure function, `src/lib/fit.ts`)

Inputs: user profile (height, usual size, measurements, preferred fit, corrections), product
(category, sizes, sizeChart, fitSummary).

* **With chart:** for each available size and each body area present in both chart and profile,
  ease = garment midpoint − body measurement (inches). Map ease to a label with per-area
  thresholds (e.g. waist: < −0.5 Tight, −0.5…0.5 Snug, 0.5…2 Regular, 2…3.5 Relaxed, > 3.5 Loose).
  Score a size by distance between its labels and the preferred fit (Snug/Regular/Relaxed).
  Pick best; confidence "Very sure" if all areas match preference, "Fairly sure" if one off,
  "Not sure" otherwise.
* **Without chart:** start from usual size, shift one size by fit summary (runs small → up,
  runs large → down) and by preferred fit; areas get labels derived from that shift; confidence
  "Not sure — no size chart on this page".
* **Corrections** ("Hips look too narrow/wider hips", "Waist too tight", "Length is wrong") adjust
  the effective body measurement for that area (±1.5 in) and are kept until the panel closes
  (or saved if saving is on). Undo removes the last one.
* Output includes a human "why" sentence ("Your 38 in hips fit size 29's 39–40 in hip with
  relaxed room; the reviews say it runs small").

### 3.4 Try-on backend (`src/lib/tryon.ts`, background)

Generic Gradio-Space client (already working for IDM-VTON: `upload` → `call/<api>` → SSE),
generalised for Gradio 5's `/gradio_api` prefix. Two backends selected by category:

| Category | Space | Endpoint & key params |
|---|---|---|
| tops / unknown | `yisol/IDM-VTON` | `/tryon` (editor dict, garment, description, auto-mask true, crop false, 30 steps, seed) |
| bottoms, one-pieces | `franciszzj/Leffa` (MIT) | `/leffa_predict_vt` (person, garment, accel false, 30 steps, guidance 2.5, seed, model `dress_code`, garment type `lower_body`/`dresses`, repaint false) |

Keep the fixes from user testing: EXIF-upright + resize (`normalizeImage`), letterbox to 3:4 and
crop back (`padToPortrait`/`cropToBox`), HF token on every request. Per-size previews: the garment
description passed to IDM-VTON includes the fit words for that size ("snug fit", "relaxed loose
fit"); Leffa has no text input, so per-size images for bottoms differ only by seed — the fit rows
carry the size difference. Results cached per (photo hash, garment url, size, corrections) in
memory; each job is identified by a `jobId` and progress is written to `chrome.storage.session`
under `tryonJobs[jobId]` so the panel can render multiple cards (recommended + compare).

If the user has no photo, the Try-on card shows the fit rows and a "Add a photo to see it on you"
action instead of an image (Figma's "photo optional").

### 3.5 Guided camera (`src/components/GuidedCamera.tsx`)

* `getUserMedia({ video: { width: 1280, height: 720 } })`, mirrored preview, outline SVG overlay.
* **Pose check** with MediaPipe Tasks Vision `PoseLandmarker` (lite model, WASM + model bundled in
  `public/mediapipe/`, no remote code — MV3 compliant; CSP needs `'wasm-unsafe-eval'`).
  Every ~150 ms: if nose + both ankles visible (visibility > 0.5) and body height ≥ 60 % of
  frame → state `ready`; else `step-back` (ankles missing) / `no-person`.
* `ready` held for 3 s countdown (3-2-1) → capture full-res unmirrored frame; leaving the outline
  resets the countdown. Manual shutter remains as escape hatch.
* Photo quality checklist on the setup screen derives from the last pose result
  (full body visible, facing camera = shoulders roughly level & both visible, lighting = mean
  luminance 60–200).
* If MediaPipe fails to load, fall back to manual shutter with the static outline.

### 3.6 Data & privacy (`src/lib/profile.ts`)

* Profile `{ heightIn, usualSize, measurements{waist,hips,chest,inseam}, preferredFit, photo?, corrections[] }`.
* Default: stored in `chrome.storage.session` ("Private to this session"). "Save for next time"
  on → mirrored to `chrome.storage.local`; off → removed from local. Delete my data clears both
  + history + cached results (confirm sheet).
* HF token stays in `chrome.storage.sync` (options page).

### 3.7 Select size on the retailer page

Panel → content script `SELECT_SIZE {label}` → find the size element (same finder as scraping),
`click()` it (plus dispatch pointer/mouse events for React sites). Report success/failure; on
failure Decide screen says "Select size N on the page to continue". Never clicks add-to-bag.

## 4. File plan

```
manifest.json            side_panel, remove action.default_popup, CSP wasm-unsafe-eval
sidepanel.html           new entry (replaces popup.html)
src/sidepanel/main.tsx   mounts <SpotlightApp/>
src/sidepanel/App.tsx    step state machine: setup → camera → about → hub → compare/fix → decide; sheets: my data, view photo
src/sidepanel/screens/*  one file per screen group (Setup, Camera, About, Hub, Compare, Fix, Decide, MyData)
src/components/*         SizeCard, FitRows, Chips, Stepper, Sheet, Banner
src/lib/fit.ts           recommendation (pure, unit-testable)
src/lib/profile.ts       storage
src/lib/scrape/*         structured.ts, adapters.ts, heuristics.ts, index.ts
src/lib/tryon.ts         Gradio client + backends (moved from background.ts)
src/background.ts        message router: OPEN_PANEL, FETCH_IMAGE, RUN_TRYON(jobId)
src/content.ts           floating button, SCRAPE_PRODUCT, SELECT_SIZE handlers
```

## 5. Risks / open questions

1. HF Spaces latency (30–90 s) and ZeroGPU quota — show progress + allow cancel; compare view
   renders second size lazily.
2. Leffa `dress_code` quality for jeans is unproven — test early; fallback is IDM-VTON-only with
   "preview available for tops only".
3. Retailer DOMs change; heuristics will miss on some sites — scraping must degrade field by field,
   and the UI must handle missing chart/sizes/reviews.
4. `chrome.sidePanel.open` from content-script click relies on user-gesture propagation (Chrome ≥116).
5. MediaPipe bundle size (~6 MB with model) — acceptable for an unpacked prototype.

## 6. Decisions after egm review (design, implementation-readiness, zoom-out) — these override §1–5

1. **Try-on runs in the side panel page**, not the service worker (MV3 kills idle workers after ~30 s;
   SSE chunks don't keep it alive). Background keeps only `OPEN_PANEL` + `FETCH_IMAGE`.
   Gradio prefix detected from `GET /config` (`api_prefix`, Gradio 5 → `/gradio_api`, Gradio 4 → "");
   SSE parser ignores `heartbeat`/`generating`, surfaces `error: null`. Results encoded as JPEG, kept in memory.
2. **One render per (photo, garment)**. Compare cards and corrections change fit rows only, never re-render
   (models can't show size differences honestly; saves ZeroGPU quota). A "Regenerate" action exists.
3. **Size charts are body-measurement charts by default** (`chartKind: 'body' | 'garment'`, garment detected from
   "garment/laid flat/product measurements" text; flat values doubled). Body chart: user value inside the size's
   range → Regular, below → Relaxed (Loose if > 2 in below), above → Snug (Tight if > 1 in above).
   Preference shifts: Snug prefers the smallest size where nothing is Tight; Relaxed the one where all are ≥ Regular and one is Relaxed.
4. **No-chart path is the common case**: usual size (per category: tops alpha, bottoms waist/numeric) mapped through
   `SIZE_ORDERS`, shifted by fit summary and by review "Size purchased vs usual size" deltas. No match → no
   recommendation, only fit info, with explicit copy.
5. **Scraping** stays in `content.ts` + one `src/lib/scrape.ts`: JSON-LD/microdata, embedded JSON, small host adapters
   (Amazon, Uniqlo, Everlane verified), generic heuristics. Reviews parse "Size purchased / Usual size / Fit / Height".
6. **Side panel is global**: re-scrape on `tabs.onActivated` / `tabs.onUpdated`; if `sendMessage` fails ("Receiving end
   does not exist"), inject the content script via `chrome.scripting.executeScript` and retry once.
   `sidePanel.open` is called synchronously in `onMessage`. Catch-all `sendResponse` removed from content.ts.
7. **Camera**: built in the panel with static outline + 3-s timer + manual shutter first; MediaPipe pose ("step back" /
   "hold still") added second, lazy-loaded, with coordinate-in-frame checks. Permission: `permissions.query` →
   `prompt` opens `options.html#camera` which only grants permission and closes; `denied` shows instructions.
8. **Storage**: profile in `chrome.storage.session` by default, `local` when "Save for next time" is on (`saveEnabled` in
   local). Photo stored as downscaled JPEG. Old keys (`userPhoto`, `pendingClothing`, `tryonResult`, `tryonHistory`) removed
   on install. Privacy copy states the photo is sent to a Hugging Face Space for the preview.
9. **Fix flow**: chips map to measurement adjustments (hips/waist/chest ±1.5 in; length → asks shorter/longer → inseam ±1 in;
   leg shape / something else → note only). Recomputes fit rows; Undo pops last correction.
10. **Select size**: one strategy per element type (`<select>` → native value setter + input/change; else `click()` once),
    verify selected state after 300 ms; failure → "Select size N on the page".
11. **Leffa** (bottoms/dresses) currently errors with `null` for anonymous calls even on its default upper-body config
    (IDM-VTON works). It is wired with graceful fallback; re-verify with an HF token.
12. **(Supersedes 2, per user feedback)** Size pills switch the preview **in place**, and each size gets its own image
    scaled from the size guide (`fit.sizeScale`: size midpoint ÷ user measurement, ×2.5 exaggeration, clamped 0.86–1.45).
    Tops (IDM-VTON): base render with auto-mask, then bigger sizes re-render with the recovered mask enlarged
    (`scaleMask`) and fit words; smaller sizes re-render with the same mask + "tight" wording. Bottoms/dresses (Leffa,
    no mask input): client-side horizontal warp of the base render inside Leffa's mask (`warpBySize`). Cached per
    (photo, product photo, size, scale). Gradio queue protocol (`/queue/join` + `/queue/data`) replaces `/call` so real
    errors (e.g. "ZeroGPU quota exceeded") reach the UI — this was Leffa's hidden `null` error.
