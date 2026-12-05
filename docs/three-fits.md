# Redesign: three fits instead of exact sizes

Status: draft for review · Supersedes the size-picker parts of `prototype-plan.md` (§2 Hub/Compare/Decide/Fix) and
`size-prototype-sico.md` §3 (UI). The SiCo-style image pipeline (`lib/sico.ts`) is kept.

## 1. What changes (user request)

- Users no longer pick an exact size. They choose one of three looks: **Slim**, **Regular**, **Oversized**.
- Each look shows an AI image of the user wearing the product at that fit, plus a **recommended size range** for that fit
  (e.g. "Slim: 26–27 · Regular: 28–29 · Oversized: 31–33"), derived from the product's size chart and user reviews.
- The "Select size" step/page (Decide), side-by-side Compare, per-size pills, "Choose size N", and selecting the size on the
  retailer page are removed.
- Two explanation dropdowns are required:
  1. **How we got these sizes** — the size-chart rows used, the user's measurements, the room (inches) each fit targets,
     and how reviews shifted the result.
  2. **How we determined the fit (and made the images)** — what Slim/Regular/Oversized mean in inches of room, and the
     image pipeline steps (base layer → regular try-on → resize for the fit), with the debug images.

## 2. Fit definitions ("room" = size's intended body measurement − user's measurement, inches, from `fit.fitGaps`)

Primary area: tops → chest; bottoms → average of waist and hips; dresses → chest/waist/hips average.

| Fit | Room (body chart) | Image target room |
|---|---|---|
| Slim | −3 ≤ room < −0.5 | −2 |
| Regular | −0.5 ≤ room ≤ 2 | 0 (regular render) |
| Oversized | 2 < room ≤ 8 | +5 |

Garment charts already subtract ~3 in ease in `fitGaps`. Reviews: if the fit summary says "runs small" (strength ≥ 0.5),
every size's room is reduced by 1 in (the garment is effectively smaller than the chart); "runs large" adds 1 in. The
dropdown states the shift and the review counts.

**No chart** (or no measurements): usual size (per category) → Regular = usual size (± 1 size if reviews say it runs
small/large); Slim = one size down; Oversized = one to two sizes up. Marked "estimated".

**No usual size and no measurements**: no ranges; prompt to add measurements (images still work using target room).

Ranges are contiguous runs of available sizes in order (`sizes.sizeRank`); sold-out sizes inside a range are shown struck-through.

## 3. Images

Per product + photo: neutral base (FLUX) and regular render (IDM-VTON tops / Leffa bottoms) as today. Slim and Oversized
use the existing per-size renderers with **synthetic gaps** = the image target room (or, if a chart range exists, the room
of the middle size of that fit's range, so the image matches the recommendation). Dresses: regular render only, with a note.
Default tab = user's preferred fit (Snug → Slim, Regular → Regular, Relaxed → Oversized). Other fits render on demand.

## 4. Removed

Compare screen, Decide screen + `SELECT_SIZE` usage, Fix chips/sheet + corrections UI (measurement edits stay in About
you), size pills, engine selector (`flux-kontext`, `warp`) in Options — the panel always uses the SiCo pipeline.
Stepper becomes two steps: About you → Your fit.

## 5. Files

- `lib/fit.ts`: new `fitRanges(profile, product) → { slim, regular, oversized: { sizes: string[]; room: number[] }, basis,
  reviewShift, rows }` (pure). `pantsScale` gets a gaps-based variant.
- `sidepanel/useTryon.ts`: per-fit jobs (`ensureFit(fit)`) replacing per-size; drop engine switching.
- `sidepanel/App.tsx`: new Hub (fit tabs, image, range, two dropdowns); delete Compare/Decide/Fix.
- `options.tsx`: remove engine select.

## 6. Decisions after egm review (design, implementation-readiness, zoom-out) — override §2–5

1. **Room per area, edge-based** (matches `labelBody`): body chart → 0 if the user is inside the size's range, `hi − m` if above
   (size too small, negative), `lo − m` if below (size bigger, positive). Garment chart → `mid − 3 − m`. Measurements are the
   raw profile values (corrections are no longer applied; the corrections UI is gone).
2. **Deciding room per size** (no averaging): tops → chest (else waist). Bottoms → the waist must be wearable (−1 ≤ waist room ≤ +2,
   otherwise the size is listed as "waist won't fit"); then the tightest of waist/hips decides (fixture test: hips alone made size 27 'regular' on a 29 in waist). Dresses → the tightest area (minimum room).
3. **Bands on the deciding room**: Slim −3 ≤ r < −0.5 · Regular −0.5 ≤ r ≤ 1 · Oversized 1 < r ≤ 8 (bottoms 1 < r ≤ 6).
   Regular is capped to the closest 1 size (2 when both have r = 0) and is never empty (nearest size + "closest available"
   caveat). Empty Slim/Oversized → "No size gives a slim fit for you" and the image is labelled "illustration".
4. **Reviews**: one shift for both paths — runs small/large moves every room by ∓ ½ step × strength (step = median inches between
   neighbouring sizes in the chart, or 2.5 alpha / 1.5 numeric / 1 waist sizes). Shown in the dropdown as inches.
5. **No chart / no measurements**: if there is a chart and a usual size but no measurements, the user's measurement is estimated from
   the usual size's chart row. Without a chart: synthetic room = (size index − usual index) × step, same bands, marked "estimated".
   Nothing to go on → ranges hidden, prompt for usual size / measurements; images still render (regular).
6. **Images**: one representative size per fit = the in-band size whose deciding room is closest to the fit's target (Slim −1.5,
   Regular 0, Oversized +4). Rendered with that size's real per-area rooms (tops `renderSize`, bottoms gaps → photo stretch).
   Regular with all |room| < 1 → the regular render. Empty fit → synthetic target rooms. Caption: "Shown: size L (+3.5 in chest)".
   Job id = photo/garment key + fit + representative size + rooms + height. Slim tops are honest: width can't go inside the
   body outline, so slim = closer, shorter, tighter-fabric look (stated in the dropdown). Dresses: regular image on all tabs + note.
7. **UI**: tabs Slim / Regular / Oversized (default from preferred fit: Snug→Slim, Regular→Regular, Relaxed→Oversized; the About-you
   chips are relabelled Slim/Regular/Oversized, stored values unchanged); image; "Recommended for a slim fit: 26–27"; a strip with
   all three ranges; dropdown "How we got these sizes" (basis, chart kind, your measurements, per-size table: size, sold out, chart
   range, room per area, fit; band thresholds; review shift with review counts) and "How we determined the fit" (fit definitions,
   this tab's representative size and why, pipeline steps, target vs drawn, debug images). Stepper: About you → Your fit.
8. **Removed**: Compare, Decide, Fix sheet + corrections UI, size pills, "Choose size", engine selector and the flux/warp engines.

## 7. v2 (user test feedback)

1. **Product photo only**: `garmentPick` never falls back to an on-model photo (stricter pose check incl. elbows/wrists/hips, plus a
   skin-pixel check); pages without a product-only photo show a message and the size ranges only. Tops are rendered "worn untucked".
2. **Images are general looks, not exact sizes** (user: differences too small). Tops: fixed rooms (slim −3 in, oversized +16 in;
   hem up to +4 in) + fit wording via IDM-VTON. Pants: Leffa ignored the stretched product photo (only colour changed), so slim /
   oversized are a FLUX.1 Kontext style edit of the regular render ("skinny…" / "baggy wide-leg…"), pasted back below the waist only.
   Job id = photo + product photo + fit + height (no longer the representative size).
3. **Caption** under the image now says the AI image is a general look that doesn't use the exact size-guide measurements and only
   approximates; the "Approximate" warning was removed. Size ranges are unchanged (`fitRanges`).

## 8. v3: two-step looks (user: three fits still looked alike)

1. **Two steps instead of three** (`lib/looks.ts`; `lib/sico.ts` is no longer used):
   1. Regular = IDM-VTON (tops) / Leffa (pants) directly on the user's photo. The FLUX base-layer step was dropped; it added
      artifacts (e.g. a strapless "base layer" showing under an open shirt) and a third queue wait.
   2. Slim / Oversized = one FLUX.1 Kontext edit of the regular render for **both** tops and pants, guidance 4 (was 2.5), with a
      detailed prompt per category: shoulder seams, side seams vs the body, sleeves, hem length, folds (tops); waistband, seat,
      leg width, hem/ankle (pants; separate wording for shorts/skirts). The original photo is pasted back outside the garment
      band (tops: neck → upper thighs; pants: waist → feet). *(Superseded by §9: no paste-back in step 2, guidance 3.)*
2. The pose-scaled garment masks, "achieved inches" measuring and the stretched-product-photo pants path are gone.
3. **Size charts** (scraper): a table's own header decides body vs garment ("Garment: Chest Circumference" → garment); nearby
   text counts only if it names one kind (a Body/Garment toggle names both). A second size column ("XS | 00 - 0") maps rows
   onto the page's numeric sizes (Everlane).

## 9. v3.1: half-drawn shirt and the weird oversized look

1. **Half shirt**: IDM-VTON's auto-mask (human parsing) stopped at the chest when the user's dark top and dark shorts read as
   one piece, so the shirt was only drawn on the shoulders/arms and the old top stayed visible. Tops now pass our own mask,
   drawn from the pose (`looks.ts` `topsMask`): collar just under the chin → ⅓ torso below the hips, torso widened past the
   body, both arms to just short of the wrists. Falls back to IDM's auto-mask when shoulders/hips aren't visible.
   The debug strip shows this area in red.
2. **Weird oversized**: Kontext (a) re-styled the leftover navy band into a dress, (b) widened the person ("silhouette wider
   than the body", guidance 4), and (c) the piecewise paste-back of the original photo left a neck seam and blocky patches.
   Now: prompts say "more / less fabric — do not make the person bigger / smaller" plus "the body stays exactly the same size",
   guidance 3, and the Kontext output is shown whole (no paste-back in step 2).
3. **Review follow-ups**: pose runs on the unpadded photo (the blurred padding could be picked as the person) and is mapped
   into the model frame; hips hidden → estimated from the shoulders (1.6 shoulder widths down) instead of silently falling
   back, and a note is shown when no mask could be drawn; hands are cut out of the mask (phones/hands in front of the torso
   stay); "crop" in the title ends the mask above the hips; prompts use positive wording only (no "do not make…bigger");
   step 1 composite has a soft edge that only fades outward. `useTryon`: a failed Slim/Oversized is a retryable error;
   jobs record their owning run so switching products and back can't leave a fit stuck on "running"; step-1 progress is
   shared by all fits waiting on it; the job id no longer includes height.

## 10. v3.2: clothes segmentation for the tops mask

The pose shape alone missed a high collar, loose sleeves and a long hem, so the user's own top peeked through. The tops
mask is now pose shape ∪ the user's own top from MediaPipe's multiclass selfie segmenter (`lib/segment.ts`, model
`public/mediapipe/selfie_multiclass_256x256.tflite`): "clothes" pixels connected to the torso, between the mouth and
0.4 torso below the hips, grown 6 px; face-skin and hair are always excluded; hand circles only remove non-clothing pixels.
Pose and segmenter run one after the other (parallel MediaPipe task creation can race on the WASM loader). No segmentation
→ pose shape only.

## 11. v3.3: the body never changes in Slim / Oversized

Kontext ignored "keep the body the same" and made the whole person bigger for Oversized (face, arms, legs). `renderLook`
now runs `keepBody`: the clothes segmenter runs on the regular image and on the edit, and only the garment is taken from
the edit, within the garment band (tops: mouth → 0.45 torso below the hips; bottoms: just above the hips → feet):
pixels that are clothes in the edit, plus pixels that were clothes in the regular image and are background in the edit
(Slim gets narrower). Everything else (face, hair, neck, legs, background) comes from the regular image. The user's arms
stay in front of the garment below where the edit's sleeves end (found by walking down the edit's own arm until the
segmenter sees skin). Pose/segmentation unavailable → the raw edit is shown with a note. The debug strip shows the raw
edit. Checked: with the regular image as its own "edit" the output is pixel-identical to the input.

## 12. v3.4: a clearly tighter Slim

Slim barely differed from Regular: the prompt ("slim, tailored, one size smaller") was mild, and `keepBody` put the
regular shirt back wherever the edit revealed skin. Now: Slim prompts ask for "very tight, skin-tight, two sizes too
small" with visible stretch/tension wrinkles, sides tapering sharply at the waist, tight sleeves, hem riding up to the
waistband (pants: clinging like leggings, ankle openings gripping the ankles); Slim guidance 4 (Oversized stays 3);
`keepBody` lets skin revealed by a tighter garment through for Slim (still blocked for Oversized).
