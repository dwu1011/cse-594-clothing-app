# CLAUDE.md

## Extension Commands

```bash
# Build for production (outputs to dist/)
npm run build

# Lint
npm run lint

# Dev server (HMR — reload dist/ in Chrome after changes)
npm run dev
```

There are no automated tests yet (see `docs/prototype-plan.md` for manual checks). There is no `npm run preview` step that makes sense for an extension — always load `dist/` directly in Chrome.

## Loading in Chrome

Go to `chrome://extensions` → Enable Developer mode → Load unpacked → select `dist/`.

After rebuilding, click the refresh icon on the extension card (dev server HMR does not auto-reload the extension in Chrome).

## Architecture

Design: `docs/three-fits.md` (current UI), `docs/size-prototype-sico.md` (old image pipeline; see `three-fits.md` §8), `docs/prototype-plan.md` (original Figma "Prototype 3" plan). Each doc's last section lists the decisions that override earlier ones.

- `fit.ts` → `fitRanges()` turns the size chart + your measurements + reviews into Slim/Regular/Oversized size ranges.
- `looks.ts` + `useTryon.ts` render one image per fit in two steps: IDM-VTON tops / Leffa pants on the user's photo (Regular) → FLUX.1 Kontext re-fit with a detailed prompt (Slim / Oversized). `sico.ts` is the old, unused three-step pipeline.

### Extension entry points (defined in `manifest.json`)

| Entry | Source | Role |
|---|---|---|
| Side panel | `sidepanel.html` → `src/sidepanel/main.tsx` → `App.tsx` | Main UI: About you → Your fit (Slim / Regular / Oversized tabs: AI image + recommended size range + two explanation dropdowns), My data. Opened by the toolbar icon or the floating button |
| Options page | `src/options.tsx` | Hugging Face token; `options.html#camera` is the camera-permission helper tab |
| Background service worker | `src/background.ts` | Only opens the side panel (`OPEN_PANEL`) and cleans old storage keys |
| Content script | `src/content.ts` (+ `src/lib/scrape.ts`) | Detects product pages, shows the floating button, answers `SCRAPE_PRODUCT` / `SELECT_SIZE` |

### Libraries (`src/lib/`)

- `scrape.ts` — product scraping: JSON-LD → host adapters (Amazon, Uniqlo, Everlane) → generic DOM heuristics (size buttons, size-chart tables, reviews, fit summary). Each field degrades independently.
- `fit.ts` — pure size recommendation. Charts are treated as **body** measurements unless marked garment/laid-flat. No chart → usual size shifted by fit summary.
- `tryon.ts` — Gradio Space client (IDM-VTON for tops, Leffa for bottoms/dresses). **Runs in the side panel**, not the service worker (MV3 workers get killed mid-request). Images are EXIF-uprighted, letterboxed to 3:4 and cropped back.
- `segment.ts` — MediaPipe multiclass selfie segmenter (model in `public/mediapipe/`); finds the user's own clothes so the tops try-on mask covers collar, sleeves and hem.
- `profile.ts` — profile in `chrome.storage.session`; mirrored to `local` only when "Save for next time" is on.
- `sizes.ts` — size label normalisation/ordering.

### Camera

`src/sidepanel/GuidedCamera.tsx` uses MediaPipe Pose (WASM + model bundled in `public/mediapipe/`, lazy-loaded; CSP has `'wasm-unsafe-eval'`) to tell the user to step back and auto-capture after a 3-2-1 countdown. Side panels can't show Chrome's permission prompt, so the first time the panel opens `options.html#camera`, which grants permission and messages `CAMERA_GRANTED`.

## Key Constraints

- **Tailwind v3** is used (not v4) — `@tailwindcss/vite` does not yet support Vite 8. Use PostCSS config as-is.
- **Node ≥ 22.12** is required by Vite 8. The project uses nvm; run `source ~/.nvm/nvm.sh` if `node --version` shows an old version in a new shell.
- TypeScript strict mode is on with `noUnusedLocals` and `noUnusedParameters` — prefix intentionally unused params with `_`.
- The extension targets **Manifest V3**. Do not use `background.persistent`, `chrome.extension.*` (deprecated), or synchronous XHR.
