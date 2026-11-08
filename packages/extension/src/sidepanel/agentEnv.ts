import { OpenAICompatibleProvider, createGroqProvider, createOpenAIProvider } from '@recall/core';
import type { AgentEnv, LLMProvider } from '@recall/core';
import { db } from '../shared/db';
import { rpc } from '../shared/messages';
import type { ExtractedPage, SearchResponse } from '../shared/messages';
import type { LLMSettings } from '../shared/settings';

export function createProvider(s: LLMSettings): LLMProvider {
  const key = s.apiKey.trim();
  if (s.provider === 'custom') {
    if (!/^https?:\/\//.test(s.baseUrl.trim()))
      throw new Error('Enter the base URL of your OpenAI-compatible server in Settings.');
    // Local servers often need no key; send a placeholder so the header is well-formed.
    return new OpenAICompatibleProvider({
      name: 'custom',
      baseUrl: s.baseUrl.trim().replace(/\/+$/, ''),
      model: s.model,
      apiKey: key || 'none',
    });
  }
  if (!key) throw new Error('Add your API key in Settings first.');
  return s.provider === 'openai'
    ? createOpenAIProvider(key, s.model || undefined)
    : createGroqProvider(key, s.model || undefined);
}

export async function searchHistory(
  query: string,
  opts: {
    filters?: Parameters<AgentEnv['search']>[1];
    limit?: number;
    mode?: 'bm25' | 'vector' | 'hybrid';
    maxPerPage?: number;
  } = {},
): Promise<SearchResponse> {
  return rpc<SearchResponse>({ target: 'background', type: 'search', query, ...opts });
}

export function createAgentEnv(): AgentEnv {
  return {
    async search(query, filters, limit) {
      return (await searchHistory(query, { filters, limit, maxPerPage: 2 })).hits;
    },
    async getPage(pageId) {
      const p = await db.pages.get(pageId);
      return p && { id: p.id, title: p.title, url: p.url, text: p.text, lastSeenAt: p.lastSeenAt };
    },
    async listTabs() {
      const tabs = await chrome.tabs.query({});
      return tabs
        .filter((t) => t.id !== undefined && !t.incognito && /^https?:/.test(t.url ?? ''))
        .map((t) => ({ tabId: t.id!, title: t.title ?? '', url: t.url ?? '' }));
    },
    async readTab(tabId) {
      const tab = await chrome.tabs.get(tabId).catch(() => undefined);
      if (!tab) return null;
      // Explicit, per-read user consent. The page text goes to the LLM provider only if allowed.
      const ok = window.confirm(
        `Allow Recall to read the open tab "${tab.title}" and send relevant text to your LLM provider for this answer?`,
      );
      if (!ok) return null;
      const page = await rpc<ExtractedPage>({ target: 'background', type: 'extract-tab', tabId });
      return { title: page.title, url: page.url, text: page.text };
    },
    async pagesInRange(from, to) {
      const pages = await db.pages
        .filter((p) => p.visitTimestamps.some((t) => t >= from && t <= to))
        .toArray();
      return pages.map((p) => ({
        id: p.id,
        title: p.title,
        domain: p.domain,
        url: p.url,
        lastSeenAt:
          [...p.visitTimestamps].reverse().find((t) => t >= from && t <= to) ?? p.lastSeenAt,
      }));
    },
  };
}
