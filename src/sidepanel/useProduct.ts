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

/** What the panel shows from a scrape: if this changes, the page finished updating after we read it. */
function signature(p: ProductInfo): string {
  return JSON.stringify([p.title, p.category, p.imageUrl, p.images.slice(0, 6), p.sizes.map((s) => `${s.label}${s.available ? '' : 'x'}`), !!p.sizeChart])
}

/** Re-reads the page a few times after a scrape: shops often swap in the new product's photos and sizes late. */
const RECHECK_MS = [1500, 3500, 7000]

export function useProduct() {
  const [state, setState] = useState<ProductState>({ status: 'loading' })
  const lastUrl = useRef<string | null>(null)
  /** signature of the product shown for the previous URL, to spot a scrape that still reads the old page */
  const prevSig = useRef<string | null>(null)
  const shownSig = useRef<string | null>(null)
  /** bumps on every navigation so stale rechecks stop */
  const gen = useRef(0)

  const refresh = useCallback(async (force = false) => {
    const tab = await activeTab()
    if (!tab?.id || !tab.url || !/^https?:/.test(tab.url)) {
      lastUrl.current = null
      setState({ status: 'unsupported', reason: 'Open a clothing product page to use Spotlight.' })
      return
    }
    if (!force && tab.url === lastUrl.current) return
    const url = tab.url
    const tabId = tab.id
    const navigated = url !== lastUrl.current
    if (navigated) prevSig.current = shownSig.current
    lastUrl.current = url
    const myGen = ++gen.current
    const current = () => gen.current === myGen && lastUrl.current === url
    setState({ status: 'loading' })

    // product pages often finish rendering late, and single-page shops keep the old product on screen for a moment:
    // retry while the page isn't a product yet or still shows the previous product
    let product: ProductInfo | null = null
    for (let attempt = 0; attempt < 4 && current(); attempt++) {
      try {
        const p = await ask<ProductInfo>(tabId, { type: 'SCRAPE_PRODUCT' })
        const stale = navigated && p?.isProductPage && prevSig.current != null && signature(p) === prevSig.current
        if (p?.isProductPage && !stale) {
          product = p
          break
        }
        if (attempt === 3 && p?.isProductPage) product = p // it really is the same product (e.g. only the URL changed)
      } catch (err) {
        console.error('[Spotlight] scrape failed', err)
        if (attempt === 3 && current()) setState({ status: 'unsupported', reason: 'Spotlight can’t read this page. Try reloading it.' })
      }
      if (!product) await new Promise((r) => setTimeout(r, 1200))
    }
    if (!current()) return
    if (!product) {
      setState((s) => (s.status === 'loading' ? { status: 'unsupported', reason: 'This doesn’t look like a clothing product page. Open a product to try it on.' } : s))
      return
    }
    shownSig.current = signature(product)
    setState({ status: 'ready', tabId, product })

    // quietly re-read a few times; update only if the page changed (new photos, sizes or title loaded late)
    for (const ms of RECHECK_MS) {
      await new Promise((r) => setTimeout(r, ms))
      if (!current()) return
      try {
        const p = await ask<ProductInfo>(tabId, { type: 'SCRAPE_PRODUCT' })
        if (!current() || !p?.isProductPage) continue
        const sig = signature(p)
        if (sig !== shownSig.current) {
          console.info('[Spotlight] page changed after scrape, updating product')
          shownSig.current = sig
          setState({ status: 'ready', tabId, product: p })
        }
      } catch {
        // page navigating away; the next refresh handles it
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
