// Profile storage. Default: chrome.storage.session (gone when the browser closes).
// "Save for next time" on: also kept in chrome.storage.local until deleted.

import { EMPTY_PROFILE, type Profile } from './fit'

const KEY = 'profile'
const SAVE_KEY = 'saveEnabled'

export async function loadProfile(): Promise<{ profile: Profile | null; saveEnabled: boolean }> {
  const { [SAVE_KEY]: saveEnabled = false } = await chrome.storage.local.get(SAVE_KEY)
  const session = (await chrome.storage.session.get(KEY))[KEY] as Profile | undefined
  if (session) return { profile: { ...EMPTY_PROFILE, ...session }, saveEnabled: !!saveEnabled }
  if (saveEnabled) {
    const local = (await chrome.storage.local.get(KEY))[KEY] as Profile | undefined
    if (local) {
      await chrome.storage.session.set({ [KEY]: local })
      return { profile: { ...EMPTY_PROFILE, ...local }, saveEnabled: true }
    }
  }
  return { profile: null, saveEnabled: !!saveEnabled }
}

export async function saveProfile(profile: Profile, saveEnabled: boolean): Promise<void> {
  await chrome.storage.session.set({ [KEY]: profile })
  if (saveEnabled) await chrome.storage.local.set({ [KEY]: profile })
}

export async function setSaveEnabled(enabled: boolean, profile: Profile | null): Promise<void> {
  await chrome.storage.local.set({ [SAVE_KEY]: enabled })
  if (enabled && profile) await chrome.storage.local.set({ [KEY]: profile })
  if (!enabled) await chrome.storage.local.remove(KEY)
}

export async function deleteAllData(): Promise<void> {
  await chrome.storage.session.clear()
  await chrome.storage.local.remove([KEY, SAVE_KEY, 'userPhoto', 'pendingClothing', 'tryonResult', 'tryonHistory'])
}

/** Gemini API key and image model for Nano Banana try-ons, from Settings. */
export async function getGeminiSettings(): Promise<{ apiKey: string; model: string }> {
  const { geminiKey, geminiModel } = await chrome.storage.sync.get(['geminiKey', 'geminiModel'])
  return { apiKey: ((geminiKey as string | undefined) ?? '').trim(), model: ((geminiModel as string | undefined) ?? '').trim() }
}
