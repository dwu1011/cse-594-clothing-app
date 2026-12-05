## The heuristic (implement exactly as specified)

### Constants

```js
const WEIGHTS = { resolution:18, aspect_ratio:12, garment_dominant:18, single_garment:12, occlusion_free:12, background_clean:10, photo_type_clear:10, category_ok:8 };
const IDEAL_SHORT = 864, MIN_SHORT = 576, IDEAL_RATIO = 0.667;
const PHOTO_TYPE_RANK = { "flat-lay":0, "ghost-mannequin":1, "on-model":2, "auto":3 };
```

### Hard reject (check before scoring, return early)

- `naturalWidth < 200 || naturalHeight < 200` → "too small"
- `width/height > 1.8` → "landscape/banner"
- `width < 400 && |width-height| < 50` → "likely swatch"
- URL or alt text contains any of: `logo, icon, badge, rating, star, review, swatch, color-chip, size-chart, size_chart, care-label, carelabel, banner, hero-bg, shoe, sneaker, boot, sandal, jewel, earring, necklace, bracelet, handbag, purse, wallet, swimsuit, bikini, lingerie, underwear` → "url/alt pattern"

### Signal scoring functions

**S1 — resolution(img):**
- `short = min(naturalWidth, naturalHeight)`
- `>= 864` → 1.0 | `>= 576` → linear interp `(short-576)/(864-576)` | `>= 400` → 0.25 | else → 0.0

**S2 — aspect_ratio(img):**
- `ratio = naturalWidth / naturalHeight`
- `ratio > 1.0` → 0.0 (penalise landscape hard)
- `dev = |ratio - 0.667|`
- `dev <= 0.10` → 1.0 | `dev <= 0.30` → `1.0 - (dev-0.10)/0.20` | else → 0.15

**S3 — garment_dominant(img):**
- Start at 0.50
- `+0.30` if img class or nearest ancestor class matches `/\b(primary|main|hero|pdp|zoom|gallery[-_]?main|featured|active)\b/`
- `+0.20` if `getBoundingClientRect()` area > 15% of `window.innerWidth * window.innerHeight`, else `+0.08` if > 5%
- `+0.15` if URL matches `/flat.?lay|flatlay|ghost|mannequin/`
- `-0.25` if alt text matches `/\b(detail|close.?up|zoom|texture|fabric)\b/`
- `+0.10` if this img is the first `<img>` inside the nearest `[role=listbox], [role=list], ul, ol` ancestor
- Clamp to [0.0, 1.0]

**S4 — single_garment(img, productTitle):**
- Combined token: `(img.alt + img.src + productTitle).toLowerCase()`
- matches `/\b(outfit|look|set|bundle|collection|combo)\b/` → 0.0
- matches `/\b(with|wearing|styled|paired)\b/` → 0.5
- else → 1.0

**S5 — occlusion_free(img):**
- Combined token: `(img.alt + img.src).toLowerCase()`
- penalty: `scarf|necklace|choker` +0.40, `handbag|bag|purse` +0.30, `\bbelt\b` +0.15, `\bhat\b|cap|beanie` +0.10, `styled.?with|complete.?the.?look` +0.20
- Return `max(0, 1 - penalty)`

**S6 — background_clean(img):**

Try canvas sampling first:

```js
const c = document.createElement("canvas");
c.width = img.naturalWidth; c.height = img.naturalHeight;
const ctx = c.getContext("2d");
ctx.drawImage(img, 0, 0);
// Sample 5×5 patches from all 4 corners
// Compute mean R,G,B and variance across all sampled pixels
// near-white: rMean>230 && gMean>230 && bMean>230 && variance<80  → 1.0
// neutral solid: variance<200 && max(r,g,b)-min(r,g,b)<30          → 0.80
// fairly uniform: variance<600                                       → 0.55
// busy:                                                              → 0.10
```

On CORS/tainted canvas error, fall back to URL pattern:
- `/white|studio|ghost|flat/` → 0.80 | `/lifestyle|street|outdoor/` → 0.15 | else → 0.45

**S7 — photo_type(img) → [score, type]:**
- token = `(img.src + " " + img.alt).toLowerCase()`
- `/flat.?lay|flatlay/` → [1.0, "flat-lay"]
- `/ghost|mannequin/` → [1.0, "ghost-mannequin"]
- `/on.?model|worn.?by|on.?body/` → [0.9, "on-model"]
- `/model|worn/` → [0.75, "on-model"]
- ratio > 0.85 && < 1.15 → [0.65, "flat-lay"] (square = likely flat-lay)
- ratio <= 0.75 → [0.60, "on-model"]
- else → [0.40, "auto"]

**S8 — category(img, productTitle) → [score, cat]:**
- token = `(img.alt + " " + productTitle).toLowerCase()`
- `/\b(dress|jumpsuit|romper|playsuit|bodysuit|coverall|overall)\b/` → [1.0, "one-pieces"]
- `/\b(shirt|blouse|top|tee|tank|hoodie|jacket|coat|blazer|sweater|cardigan|vest|pullover)\b/` → [1.0, "tops"]
- `/\b(pant|jean|trouser|short|skirt|legging|chino|jogger)\b/` → [1.0, "bottoms"]
- `/\b(shoe|sneaker|boot|sandal|heel|bag|jewelry|hat|sock|belt)\b/` → [0.0, "unsupported"]
- else → [0.5, "auto"]

### Composite score

```
raw = Σ(signal_value × weight)  // weights already sum to 100
score = Math.round(Math.min(100, raw))
verdict = score>=75 → "EXCELLENT" | >=55 → "GOOD" | >=35 → "MARGINAL" | else → "REJECT"
```

### Selection

- Score all decoded imgs (`naturalWidth > 0`)
- Filter out REJECTs
- Sort by: score DESC → PHOTO_TYPE_RANK ASC → min(naturalWidth, naturalHeight) DESC
- Winner = sorted[0]

### Output shape per image

```js
{
  score,         // 0–100
  verdict,       // "EXCELLENT" | "GOOD" | "MARGINAL" | "REJECT"
  photoType,     // "flat-lay" | "ghost-mannequin" | "on-model" | "auto"
  category,      // "tops" | "bottoms" | "one-pieces" | "auto" | "unsupported"
  signals,       // { resolution, aspect_ratio, ... } each 0.0–1.0
  reason,        // rejection reason string or null
  fashnParams: { garment_photo_type: photoType, category }
}
```


Notes for implementation
CORS caveat for S6. The canvas background-sampling signal will throw on cross-origin images (which is most retail CDNs). The code handles this gracefully with a URL-pattern fallback, but you'll see 0.45 neutral scores for background cleanliness on most real pages. You can work around this by adding the image host to your extension's host_permissions — but that's retailer-specific. Most of the score weight comes from the other seven signals anyway.

SPA timing. Sites like Zara and ASOS load their gallery images lazily. The MutationObserver + requestIdleCallback combo handles this, but if you find the extension fires before images decode, increase the debounce from 300ms to 500ms or add a Promise.all(imgs.map(i => i.decode())) gate.

og:image as a strong signal. The Open Graph image is almost always the hero product shot chosen by the retailer's merchandising team — it's worth treating it as a strong candidate even if it doesn't appear as a visible <img> on the page.
