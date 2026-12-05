# Size-accurate try-on prototype (SiCo-style)

Status: draft for review · Builds on `docs/prototype-plan.md` §6.12 · Reference: Chen et al., *SiCo: An Interactive
Size-Controllable Virtual Try-On Approach*, ACM DIS 2025 (arXiv 2408.02803).

## 1. Problem

Users see no difference between sizes. Current engines:
- `warp`: geometric stretch of the finished image — visibly fake.
- `flux-kontext`: prompt "this size is 5 in too big…" on the finished try-on — model returns a "neutral fit"
  (FitVTON paper reports the same for prompt-only editors); changes look like zoom.
- IDM-VTON with an enlarged mask (old default): small change, and masks can't be **shrunk** because the user's own
  clothes would show through (first user test: yellow shirt left visible).

SiCo's insight: (1) **remove the user's existing garment first**, (2) **resize the garment mask** per size,
(3) generate the garment **into that mask**. Steps 1–2 are what we lack.

## 2. Pipeline (new engine `sico`, default; `flux-kontext` and `warp` stay selectable in Options)

Per photo + garment category (cached in memory):

**A. Neutral base.** FLUX.1 Kontext (already integrated, `runFitEdit`) on the user's photo with a fixed prompt:
- tops: "Replace the person's top with a plain, skin-tight, sleeveless black base layer that hugs the torso. Keep the
  face, hair, arms, pants, pose, background and lighting exactly the same."
- bottoms: "Replace the person's pants with plain, skin-tight black leggings that end at the ankles. Keep …"
Result: the body shape is visible and any later mask (bigger *or* smaller) has a neutral surface around it.

**B. Regular-fit garment + body mask.** IDM-VTON (auto-mask) on the neutral base with the product photo → the
"fits you" render (shown for sizes within ±1 in) and IDM's garment-area mask (recovered from its grey output, cleaned).

**C. Size mask.** From the size guide gaps (`fit.fitGaps`, inches, + = garment bigger than body) and a pixel scale:
- `pxPerIn` from MediaPipe Pose on the neutral base (nose→heel ≈ 0.9 × height; height from profile, default 68 in;
  fallback: mask height heuristic).
- Width: circumference gap g → front-view width change ≈ g / π × 1.3 (drape factor), split evenly to both sides of
  each mask row (rows of the torso for tops; each leg segment for bottoms). g < 0 trims, g > 0 dilates.
- Length: tops — hem moves down 0.5 in per +1 in chest gap (up 0.5 in per −1 in, "rides up"); bottoms — hem moves
  by the inseam gap (product inseam − user inseam), extending the leg mask downward to the floor if longer.
- Small gaps (|g| < 1 in, |length| < 0.5 in) → reuse the regular-fit render.

**D. Generate into the mask.** IDM-VTON on the **neutral base** with the size mask (`is_checked=false`) and a
description including the fit words (e.g. "oversized, dropped shoulders" / "tight fitted").
- Bottoms: IDM-VTON is trained on upper-body garments; leg masks are **experimental**. If results are unusable, bottoms
  fall back to Leffa regular-fit + the existing size callout text, and this is reported to the user.

## 3. UI

No heat map. Caption under the image states the numbers used ("waist +5 in vs you · hem +1 in"). The
"How this preview was made" disclosure lists the steps. Progress messages per step (neutral base → fit → size).

## 4. Cost

First view: Kontext (~20–30 s) + IDM regular (~20 s); each extra size: one IDM run (~20 s). All on the user's
ZeroGPU quota (HF Pro). Cached per (photo, product photo, size, gaps).

## 5. Open questions / risks

1. Kontext may alter identity/background when removing clothes; mitigated by prompt, but unverified.
2. IDM-VTON may not fill an enlarged mask (no edge ControlNet, unlike SiCo) → enlarged area may come back as body/background.
3. pxPerIn depends on a full-body photo; webcam half-body shots make the scale wrong.
4. Bottoms via IDM is unproven.
5. Developer (Claude) has no GPU quota left: first real run is the user's manual test.

## 6. Decisions after egm review (design, implementation-readiness, zoom-out) — override §2–5

1. **Tops only (v1).** `sico` runs A–D only for `category === 'tops'`; bottoms/one-pieces keep the Leffa regular render with the
   inch caption (no Kontext, no fake warp). IDM's Space is hard-coded to upper-body.
2. **Neutral base colour contrasts with the garment** (dark garment → light grey base, else charcoal), sleeveless, from FLUX.1 Kontext.
   Cached per (photo, category) in memory, independent of the product.
3. **Size mask is built from the real garment outline**, not IDM's dilated agnostic mask: garment = pixels where the regular-fit render
   differs from the neutral base, inside IDM's mask, connected to the torso. Pose (MediaPipe, IMAGE mode, new `src/lib/pose.ts`) on the
   padded 768×1024 neutral base gives shoulders/hips → torso centre line, torso band, and `pxPerIn = (hipY − shoulderY) / (0.30 × height)`.
   No pose → no measured mode (regular render + "couldn't measure scale").
4. **Honest widths.** Per side: `gap / π / 2 × pxPerIn` (no exaggeration, no drape factor), chest gap at chest row blending to waist gap at
   hip row, only the torso run (clipped to ±0.8 × shoulder width from the centre line). **Too small never trims inside the body**:
   widths stay at the regular outline; tightness = hem rides up (`hem = clamp(0.5 × chestGap, −2, +3)` in) + "tight, stretched" wording.
5. **Generation**: IDM-VTON on the neutral base with the size mask (+4 px margin). **Composite**: IDM output inside
   dilate(IDM agnostic mask ∪ size mask), the user's original photo outside (feathered) → face/background identical across sizes.
6. **Measured result**: after each size render, measure the achieved garment width at chest/waist rows vs target; log both; caption shows
   target inches and "approximate" if < 50 % of the target change was achieved.
7. **Debug**: disclosure shows neutral base, regular render and size mask so a single manual run shows which step failed.
8. Engine option `sico` added and made the default (migration: stored `flux-kontext` without `sizeEngineChosen` → `sico`).

## 7. v2 changes (user feedback)

1. **Garment-only product photo**: the content script sends every gallery image; the panel (`lib/garmentPick.ts`) skips photos with a
   person (pose: head, shoulders, or hips+knees) and prefers the most uniform background (flat-lay/ghost shots).
2. **Pants via Leffa** (user requirement: use the lower-body model). Leffa takes no mask, so each size stretches the **product photo**
   (`stretchGarment`): width × average(size waist/hips ÷ user's), length × (product inseam ÷ user's) (`fit.pantsScale`, no exaggeration).
   Neutral base = FLUX leggings. Same paste-back of the original photo outside the pants; achieved thigh width is measured and logged.
   Within ±3 % width and ±5 % length the regular render is reused.
3. Thumbnail strip "Product photo used for the preview" removed from the UI.
