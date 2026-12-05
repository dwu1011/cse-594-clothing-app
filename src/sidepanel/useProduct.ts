// Keeps the panel in sync with the active tab's product.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ProductInfo, SelectSizeResult } from '../lib/types'

export type ProductState =
  | { status: 'loading' }
  | { status: 'unsupported'; reason: string }
  | { status: 'ready'; tabId: number; product: ProductInfo }

async function activeTab(): Promise<chrome.tabs.Tab | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
  return tab
}

/** sendMessage, injecting the content script first if the tab predates the extension (re)load. */
async function ask<T>(tabId: number, msg: unknown): Promise<T> {
  try {
    return (await chrome.tabs.sendMessage(tabId, msg)) as T
  } catch {
    // the built content-script path (crxjs rewrites it) is in the runtime manifest
    const files = chrome.runtime.getManifest().content_scripts?.[0]?.js ?? []
    await chrome.scripting.executeScript({ target: { tabId }, files })
    await new Promise((r) => setTimeout(r, 300))
    return (await chrome.tabs.sendMessage(tabId, msg)) as T
  }
}

export function useProduct() {
  const [state, setState] = useState<ProductState>({ status: 'loading' })
  const lastUrl = useRef<string | null>(null)

  const refresh = useCallback(async (force = false) => {
    const tab = await activeTab()
    if (!tab?.id || !tab.url || !/^https?:/.test(tab.url)) {
      lastUrl.current = null
      setState({ status: 'unsupported', reason: 'Open a clothing product page to use Spotlight.' })
      return
    }
    if (!force && tab.url === lastUrl.current) return
    lastUrl.current = tab.url
    setState({ status: 'loading' })
    // product pages often finish rendering sizes/reviews late: try twice
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const product = await ask<ProductInfo>(tab.id, { type: 'SCRAPE_PRODUCT' })
        if (!product?.isProductPage) {
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 1500))
            continue
          }
          setState({ status: 'unsupported', reason: 'This doesn’t look like a clothing product page. Open a product to try it on.' })
          return
        }
        if (lastUrl.current !== tab.url) return // tab changed meanwhile
        setState({ status: 'ready', tabId: tab.id, product })
        return
      } catch (err) {
        console.error('[Spotlight] scrape failed', err)
        if (attempt === 1) setState({ status: 'unsupported', reason: 'Spotlight can’t read this page. Try reloading it.' })
      }
    }
  }, [])

  useEffect(() => {
    // refresh() is async: its setState calls happen after awaiting chrome.tabs.query
    // eslint-disable-next-line react-hooks/set-state-in-effect
    refresh()
    const onActivated = () => refresh()
    const onUpdated = (_id: number, info: chrome.tabs.OnUpdatedInfo, tab: chrome.tabs.Tab) => {
      if (tab.active && (info.status === 'complete' || info.url)) setTimeout(() => refresh(), info.status === 'complete' ? 600 : 1500)
    }
    const onMessage = (msg: unknown) => {
      if ((msg as { type?: string })?.type === 'PAGE_CHANGED') setTimeout(() => refresh(), 1200)
    }
    chrome.tabs.onActivated.addListener(onActivated)
    chrome.tabs.onUpdated.addListener(onUpdated)
    chrome.runtime.onMessage.addListener(onMessage)
    return () => {
      chrome.tabs.onActivated.removeListener(onActivated)
      chrome.tabs.onUpdated.removeListener(onUpdated)
      chrome.runtime.onMessage.removeListener(onMessage)
    }
  }, [refresh])

  const selectSize = useCallback(
    async (label: string): Promise<SelectSizeResult> => {
      if (state.status !== 'ready') return { ok: false, reason: 'not-found' }
      try {
        return await ask<SelectSizeResult>(state.tabId, { type: 'SELECT_SIZE', label })
      } catch {
        return { ok: false, reason: 'not-found' }
      }
    },
    [state],
  )

  return { state, refresh: () => refresh(true), selectSize }
}
