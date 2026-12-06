# Nano Banana image pipeline (branch `nano-banana`)

Replaces the two-step pipeline of `three-fits.md` (IDM-VTON / Leffa → FLUX.1 Kontext re-fit) with one call per fit to
**Nano Banana**, Google's Gemini image model, through the `generateContent` REST API.

## 1. Request

`POST https://generativelanguage.googleapis.com/v1/models/{model}:generateContent`, header `x-goog-api-key`.
Parts: `[prompt, user photo, product photo]` (both images EXIF-uprighted and downsized by `normalizeImage`).
`generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio } }`, where the aspect ratio is the
allowed ratio closest to the user's photo. Output: the last non-thought `inlineData` part.

Model (Settings): `gemini-nano-banana-2.1` (default), `gemini-3.1-flash-image` (Nano Banana 2) or `gemini-3-pro-image`
(Nano Banana Pro). Google's docs disagree on which id is current, so it is a setting.

## 2. Prompts

`fitPrompt(category, fit, title)` in `src/lib/nanoBanana.ts`: one fixed fit description per garment kind (top / bottom /
dress) × fit (Slim / Regular / Oversized), wrapped in a shared try-on instruction: copy the garment exactly from image 2,
replace the person's current garment, and keep face, body shape, pose, other clothes, background, lighting and framing.
The product title is included so the model knows what the garment is.

## 3. Decisions (override earlier docs)

- Size recommendation (`fit.ts` → `fitRanges`) still drives the size range shown under each fit, but **measurements and
  sizes are not sent to the image model**. The images are general looks of each fit.
- Dresses and unknown categories now get three fit images too (unknown is treated as a top).
- No masks, segmentation or second editing step: `looks.ts`, `sico.ts`, `segment.ts` and the selfie-segmenter model are removed.
- Hugging Face token setting replaced by Gemini API key + model.
