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

There are no tests yet. There is no `npm run preview` step that makes sense for an extension — always load `dist/` directly in Chrome.

## Loading in Chrome

Go to `chrome://extensions` → Enable Developer mode → Load unpacked → select `dist/`.

After rebuilding, click the refresh icon on the extension card (dev server HMR does not auto-reload the extension in Chrome).

## Architecture

### Extension entry points (defined in `manifest.json`)

| Entry | Source | Role |
|---|---|---|
| Popup | `src/main.tsx` → `src/App.tsx` | User-facing UI (400px fixed width) |
| Options page | `src/options.tsx` | Settings (API key, etc.) |
| Background service worker | `src/background.ts` | API calls to FashnAPI; cross-origin image fetching |
| Content script | `src/content.ts` | Injected into all pages; detects clothing images and injects "Try On" button |

### Build pipeline

`manifest.json` is the crxjs source of truth. `@crxjs/vite-plugin` reads it and automatically bundles all referenced entry points (popup HTML, background service worker, content scripts). **Do not manually configure Rollup/Rolldown entry points** — crxjs does this. The two warnings about `rollupOptions` vs `rolldownOptions` at build time are a known crxjs/Vite 8 compatibility issue and are harmless.

### Popup UI (`src/App.tsx`)

Tab-based layout with two views:
- **Try On tab**: `PhotoPanel` (user photo) + `ClothingPanel` (product image) side by side, then `ResultPanel` (full width), then "Try On" CTA button.
- **History tab**: `HistoryPanel` showing thumbnails of past results.

All panels are currently placeholder UI — no logic wired. Components live in `src/components/`.

### Message passing pattern (planned)

```
Content script  →  chrome.runtime.sendMessage  →  Background service worker
Popup           →  chrome.runtime.sendMessage  →  Background service worker
Background      →  fetch()                     →  FashnAPI (HTTPS)
```

The background service worker is the only context that makes outbound HTTP requests (avoids CORS issues from popup/content script origins).

### Storage keys (planned, `chrome.storage`)

| Key | Store | Value |
|---|---|---|
| `userPhoto` | `local` | base64 string of user's photo |
| `fashnApiKey` | `sync` | FashnAPI key |
| `history` | `local` | Array of last 5 `{ resultBase64, productName, timestamp }` |

## Key Constraints

- **Tailwind v3** is used (not v4) — `@tailwindcss/vite` does not yet support Vite 8. Use PostCSS config as-is.
- **Node ≥ 22.12** is required by Vite 8. The project uses nvm; run `source ~/.nvm/nvm.sh` if `node --version` shows an old version in a new shell.
- TypeScript strict mode is on with `noUnusedLocals` and `noUnusedParameters` — prefix intentionally unused params with `_`.
- The extension targets **Manifest V3**. Do not use `background.persistent`, `chrome.extension.*` (deprecated), or synchronous XHR.
