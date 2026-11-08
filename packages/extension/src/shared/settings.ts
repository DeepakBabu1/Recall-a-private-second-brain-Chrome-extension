import { DEFAULT_CAPTURE_SETTINGS } from '@recall/core';
import type { CaptureSettings } from '@recall/core';

export type ProviderId = 'groq' | 'openai' | 'custom';

export interface LLMSettings {
  provider: ProviderId;
  /** Stored in chrome.storage.local only. Never logged, never exported. */
  apiKey: string;
  model: string;
  /** Only used when provider === 'custom' (any OpenAI-compatible server, e.g. Ollama, LM Studio). */
  baseUrl: string;
}

export interface AppSettings {
  capture: CaptureSettings;
  llm: LLMSettings;
}

export const DEFAULT_SETTINGS: AppSettings = {
  capture: DEFAULT_CAPTURE_SETTINGS,
  llm: { provider: 'groq', apiKey: '', model: 'llama-3.3-70b-versatile', baseUrl: '' },
};

const KEY = 'settings';

export async function getSettings(): Promise<AppSettings> {
  const r = await chrome.storage.local.get(KEY);
  const s = (r[KEY] ?? {}) as Partial<AppSettings>;
  return {
    capture: { ...DEFAULT_SETTINGS.capture, ...s.capture },
    llm: { ...DEFAULT_SETTINGS.llm, ...s.llm },
  };
}

export async function saveSettings(s: AppSettings): Promise<void> {
  await chrome.storage.local.set({ [KEY]: s });
}

export async function updateSettings(fn: (s: AppSettings) => AppSettings): Promise<AppSettings> {
  const next = fn(await getSettings());
  await saveSettings(next);
  return next;
}
