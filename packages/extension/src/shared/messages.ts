import type { CaptureDecision, SearchFilters, SearchHit, SearchMode } from '@recall/core';

/** Page content as extracted in the tab. Nothing else leaves the content script. */
export interface ExtractedPage {
  url: string;
  canonicalHref: string | null;
  title: string;
  byline: string | null;
  text: string;
}

/** Messages the side panel / content script send to the service worker. */
export type BackgroundRequest =
  | { target: 'background'; type: 'capture-config'; url: string }
  | { target: 'background'; type: 'captured'; page: ExtractedPage; auto: boolean }
  | { target: 'background'; type: 'save-active-tab' }
  | { target: 'background'; type: 'delete-page'; pageId: string }
  | { target: 'background'; type: 'forget-site'; domain: string }
  | { target: 'background'; type: 'delete-everything' }
  | {
      target: 'background';
      type: 'search';
      query: string;
      filters?: SearchFilters;
      mode?: SearchMode;
      limit?: number;
      maxPerPage?: number;
    }
  | { target: 'background'; type: 'extract-tab'; tabId: number }
  | { target: 'background'; type: 'index-status' }
  | { target: 'background'; type: 'reindex-all' }
  | { target: 'background'; type: 'seed-demo'; pages: ExtractedPage[] };

/** Messages the service worker forwards to the offscreen document. */
export type OffscreenRequest =
  | { target: 'offscreen'; type: 'process-queue' }
  | { target: 'offscreen'; type: 'remove-page'; pageId: string }
  | { target: 'offscreen'; type: 'reset-index' }
  | {
      target: 'offscreen';
      type: 'search';
      query: string;
      filters?: SearchFilters;
      mode?: SearchMode;
      limit?: number;
      maxPerPage?: number;
    }
  | { target: 'offscreen'; type: 'status' };

export type CaptureConfigResponse =
  { allowed: true; dwellSeconds: number; minWords: number } | { allowed: false; reason: string };

export type SaveResult =
  | { ok: true; action: 'created' | 'updated' | 'revisit'; title: string }
  | { ok: false; error: string };

export interface SearchResponse {
  hits: SearchHit[];
  /** Milliseconds spent inside the offscreen document (embed + search). */
  latencyMs: number;
  embeddedQuery: boolean;
}

export interface IndexStatus {
  ready: boolean;
  pages: number;
  chunks: number;
  queued: number;
  failed: number;
  modelState: 'idle' | 'loading' | 'ready' | 'error';
  modelError?: string;
}

/** Broadcast (no response expected). */
export type Broadcast = { target: 'broadcast'; type: 'data-changed' };

export type DecisionReason = Extract<CaptureDecision, { ok: false }>['reason'];

export function decisionMessage(reason: DecisionReason): string {
  switch (reason) {
    case 'not_http':
      return 'Only regular web pages can be saved.';
    case 'incognito':
      return 'Recall never captures incognito tabs.';
    case 'paused':
      return 'Capture is paused.';
    case 'blocked':
      return 'This site is on your blocklist.';
    case 'sensitive_host':
      return 'This looks like a sensitive site (banking, login, health), so it is never captured.';
    case 'not_allowlisted':
      return 'Allowlist mode is on and this site is not on it.';
  }
}

export async function rpc<T>(msg: BackgroundRequest): Promise<T> {
  const res = (await chrome.runtime.sendMessage(msg)) as
    { ok: true; data: T } | { ok: false; error: string } | undefined;
  if (!res) throw new Error('No response from the background worker.');
  if (!res.ok) throw new Error(res.error);
  return res.data;
}
