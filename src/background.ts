// Background service worker.
// Opens the side panel; everything else (scraping requests, try-on calls) happens in the panel,
// because MV3 service workers can be stopped in the middle of a long try-on request.

const OLD_KEYS = ['userPhoto', 'pendingClothing', 'tryonResult', 'tryonHistory']

function setupPanel(): void {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((err) => {
    console.error('[Spotlight] setPanelBehavior failed:', err)
  })
}

chrome.runtime.onInstalled.addListener(() => {
  setupPanel()
  chrome.storage.local.remove(OLD_KEYS)
  chrome.storage.sync.remove(['sizeEngine', 'sizeEngineChosen']) // engine selector was removed (three-fit redesign)
  console.log('[Spotlight] Extension installed.')
})
chrome.runtime.onStartup.addListener(setupPanel)

chrome.runtime.onMessage.addListener((message: unknown, sender) => {
  const msg = message as { type?: string }
  if (msg?.type === 'OPEN_PANEL' && sender.tab?.id != null) {
    // Must be called synchronously here: any await first would lose the user gesture.
    chrome.sidePanel.open({ tabId: sender.tab.id }).catch((err) => {
      console.error('[Spotlight] sidePanel.open failed:', err)
    })
  }
  // no response: other messages are for the side panel
})
