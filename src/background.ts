// Background service worker
// Handles API calls to the FASHN virtual try-on API and cross-origin image fetching.

chrome.runtime.onInstalled.addListener(() => {
  console.log('[Drape] Extension installed.')
})

chrome.runtime.onMessage.addListener(
  (message: unknown, _sender, sendResponse) => {
    if (typeof message !== 'object' || message === null) return

    const msg = message as Record<string, unknown>

    if (msg.type === 'FETCH_CLOTHING_IMAGE') {
      const { url, productName, fashnParams } = msg as {
        type: string
        url: string
        productName: string
        fashnParams?: { garment_photo_type: string; category: string }
      }

      fetchAsBase64(url)
        .then((base64) =>
          chrome.storage.local.set({ pendingClothing: { base64, productName, url, fashnParams } })
        )
        .catch((err) => {
          console.error('[Drape] Failed to fetch clothing image:', err)
        })

      sendResponse({ ok: true })
      return true
    }

    if (msg.type === 'RUN_TRYON') {
      const { modelImageBase64, clothingImageBase64, productName, fashnParams } = msg as {
        type: string
        modelImageBase64: string
        clothingImageBase64: string
        productName: string
        fashnParams?: { garment_photo_type: string; category: string }
      }

      chrome.storage.sync.get('fashnApiKey', (result) => {
        const apiKey = result.fashnApiKey as string | undefined
        if (!apiKey) {
          chrome.storage.local.set({
            tryonResult: { error: 'No API key set. Open extension options to add your FASHN API key.' },
          })
          return
        }

        runTryon(modelImageBase64, clothingImageBase64, apiKey, productName, fashnParams).catch((err) => {
          console.error('[Drape] RUN_TRYON failed:', err)
          chrome.storage.local.set({ tryonResult: { error: String(err.message ?? err) } })
        })
      })

      sendResponse({ ok: true })
      return true
    }
  }
)

async function runTryon(
  modelImageBase64: string,
  clothingImageBase64: string,
  apiKey: string,
  productName: string,
  _fashnParams?: { garment_photo_type: string; category: string }
): Promise<void> {
  const runRes = await fetch('https://api.fashn.ai/v1/run', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model_name: 'tryon-v1.5',
      inputs: {
        model_image: modelImageBase64,
        garment_image: clothingImageBase64,
      },
    }),
  })

  if (!runRes.ok) {
    const text = await runRes.text()
    throw new Error(`FASHN /run failed (${runRes.status}): ${text}`)
  }

  const { id } = (await runRes.json()) as { id: string }
  const resultUrl = await pollStatus(id, apiKey)

  await chrome.storage.local.set({ tryonResult: { url: resultUrl } })

  // Append to history (cap at 10)
  const stored = await chrome.storage.local.get('tryonHistory')
  const history = (stored.tryonHistory as HistoryEntry[] | undefined) ?? []
  const entry: HistoryEntry = {
    id,
    resultUrl,
    productName,
    clothImageBase64: clothingImageBase64,
    timestamp: Date.now(),
  }
  const updated = [entry, ...history].slice(0, 10)
  await chrome.storage.local.set({ tryonHistory: updated })
}

interface HistoryEntry {
  id: string
  resultUrl: string
  productName: string
  clothImageBase64: string
  timestamp: number
}

async function pollStatus(id: string, apiKey: string): Promise<string> {
  for (;;) {
    await sleep(3000)

    const res = await fetch(`https://api.fashn.ai/v1/status/${id}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    })

    if (!res.ok) {
      const text = await res.text()
      throw new Error(`FASHN /status failed (${res.status}): ${text}`)
    }

    const data = (await res.json()) as {
      status: string
      output?: string[]
      error?: { message: string }
    }

    if (data.status === 'completed') {
      const url = data.output?.[0]
      if (!url) throw new Error('FASHN returned completed status but no output URL')
      return url
    }

    if (data.status === 'failed') {
      throw new Error(data.error?.message ?? 'Try-on generation failed')
    }

    // status is "starting" or "processing" — keep polling
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function fetchAsBase64(url: string): Promise<string> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`HTTP ${response.status} fetching ${url}`)
  const blob = await response.blob()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onloadend = () => resolve(reader.result as string)
    reader.onerror = reject
    reader.readAsDataURL(blob)
  })
}
