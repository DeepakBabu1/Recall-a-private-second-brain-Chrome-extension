/**
 * Service worker: a thin message router. It holds NO state (MV3 kills it when idle) and does
 * no heavy work. Privacy gating, ingestion bookkeeping and routing only.
 */
import { decideCapture, domainMatches, ingestPage } from '@recall/core';
import { db, deletePageData, dexiePageRepo, enqueueJob } from '../shared/db';
import { decisionMessage } from '../shared/messages';
import type {
  BackgroundRequest,
  CaptureConfigResponse,
  ExtractedPage,
  IndexStatus,
  OffscreenRequest,
  SaveResult,
  SearchResponse,
} from '../shared/messages';
import { getSettings, updateSettings } from '../shared/settings';

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  void resumeQueue();
});
chrome.runtime.onStartup.addListener(() => void resumeQueue());

const OFFSCREEN_URL = 'src/offscreen/offscreen.html';
let creating: Promise<void> | null = null;

async function hasOffscreen(): Promise<boolean> {
  const ctx = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
  });
  return ctx.length > 0;
}

async function ensureOffscreen(): Promise<void> {
  if (await hasOffscreen()) return;
  creating ??= chrome.offscreen
    .createDocument({
      url: OFFSCREEN_URL,
      reasons: [chrome.offscreen.Reason.WORKERS],
      justification: 'Run local embedding model (WASM) and keep the search index in memory.',
    })
    .finally(() => {
      creating = null;
    });
  await creating;
}

async function toOffscreen<T>(msg: OffscreenRequest): Promise<T> {
  await ensureOffscreen();
  const res = (await chrome.runtime.sendMessage(msg)) as
    { ok: true; data: T } | { ok: false; error: string } | undefined;
  if (!res) throw new Error('Indexing engine did not respond.');
  if (!res.ok) throw new Error(res.error);
  return res.data;
}

/** Restart queue processing after a browser/worker restart; jobs live in IndexedDB. */
async function resumeQueue(): Promise<void> {
  const pending = await db.jobs.where('status').anyOf('queued', 'running').count();
  if (pending > 0)
    await toOffscreen({ target: 'offscreen', type: 'process-queue' }).catch(() => {});
}

function notifyChanged(): void {
  chrome.runtime.sendMessage({ target: 'broadcast', type: 'data-changed' }).catch(() => {});
}

async function captureConfig(url: string, incognito: boolean): Promise<CaptureConfigResponse> {
  const { capture } = await getSettings();
  if (!capture.autoCapture) return { allowed: false, reason: 'auto-capture is off' };
  const d = decideCapture({ url, incognito, manual: false }, capture);
  if (!d.ok) return { allowed: false, reason: d.reason };
  return { allowed: true, dwellSeconds: capture.minDwellSeconds, minWords: capture.minWordCount };
}

async function savePage(
  page: ExtractedPage,
  incognito: boolean,
  manual: boolean,
): Promise<SaveResult> {
  const { capture } = await getSettings();
  if (!manual && !capture.autoCapture) return { ok: false, error: 'Auto-capture is off.' };
  const decision = decideCapture({ url: page.url, incognito, manual }, capture);
  if (!decision.ok) return { ok: false, error: decisionMessage(decision.reason) };

  const result = await ingestPage(dexiePageRepo, page, {
    minWords: manual ? 20 : capture.minWordCount,
  });
  if (result.action === 'rejected') {
    return {
      ok: false,
      error:
        result.reason === 'empty'
          ? 'No readable content found on this page.'
          : 'This page has too little text to save.',
    };
  }
  if (result.needsIndex) {
    await enqueueJob('embed_page', result.page.id);
    toOffscreen({ target: 'offscreen', type: 'process-queue' }).catch(() => {});
  }
  notifyChanged();
  return { ok: true, action: result.action, title: result.page.title };
}

async function extractFromTab(tabId: number): Promise<{ page: ExtractedPage; incognito: boolean }> {
  const tab = await chrome.tabs.get(tabId);
  if (!tab.url) throw new Error('This tab has no readable URL.');
  const ask = async () =>
    (await chrome.tabs.sendMessage(tabId, { type: 'extract-page' })) as
      { page: ExtractedPage | null } | undefined;
  let res: { page: ExtractedPage | null } | undefined;
  try {
    res = await ask();
  } catch {
    // Tab was open before the extension was installed/reloaded: inject the content script once.
    const file = chrome.runtime.getManifest().content_scripts?.[0]?.js?.[0];
    if (!file) throw new Error('Could not reach this tab. Reload it and try again.');
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: [file] });
      res = await ask();
    } catch {
      throw new Error('Could not read this tab. Reload it and try again.');
    }
  }
  if (!res?.page) throw new Error('No readable article content found on this page.');
  return { page: res.page, incognito: tab.incognito };
}

async function handle(
  msg: BackgroundRequest,
  sender: chrome.runtime.MessageSender,
): Promise<unknown> {
  switch (msg.type) {
    case 'capture-config':
      return captureConfig(msg.url, sender.tab?.incognito ?? false);

    case 'captured':
      // The content script is not trusted for policy decisions: incognito comes from the sender.
      return savePage(msg.page, sender.tab?.incognito ?? false, false);

    case 'save-active-tab': {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (!tab?.id || !tab.url) return { ok: false, error: 'No active tab.' } satisfies SaveResult;
      const { capture } = await getSettings();
      const d = decideCapture({ url: tab.url, incognito: tab.incognito, manual: true }, capture);
      if (!d.ok) return { ok: false, error: decisionMessage(d.reason) } satisfies SaveResult;
      try {
        const { page, incognito } = await extractFromTab(tab.id);
        return await savePage(page, incognito, true);
      } catch (e) {
        return { ok: false, error: (e as Error).message } satisfies SaveResult;
      }
    }

    case 'seed-demo': {
      // Bundled sample articles, saved through the normal ingest path (manual capture).
      let added = 0;
      for (const page of msg.pages) {
        const r = await savePage(page, false, true);
        if (r.ok && r.action !== 'revisit') added++;
      }
      return { added };
    }

    case 'extract-tab': {
      const tab = await chrome.tabs.get(msg.tabId);
      const { capture } = await getSettings();
      const d = decideCapture(
        { url: tab.url ?? '', incognito: tab.incognito, manual: true },
        capture,
      );
      if (!d.ok) throw new Error(decisionMessage(d.reason));
      return (await extractFromTab(msg.tabId)).page;
    }

    case 'delete-page':
      await deletePageData(msg.pageId);
      if (await hasOffscreen())
        await toOffscreen({ target: 'offscreen', type: 'remove-page', pageId: msg.pageId });
      notifyChanged();
      return null;

    case 'forget-site': {
      const domain = msg.domain
        .toLowerCase()
        .replace(/^www\./, '')
        .trim();
      if (!domain) throw new Error('No domain given.');
      const doomed = await db.pages.filter((p) => domainMatches(p.domain, domain)).primaryKeys();
      for (const id of doomed) await deletePageData(id);
      await updateSettings((s) => ({
        ...s,
        capture: {
          ...s.capture,
          blockedDomains: [...new Set([...s.capture.blockedDomains, domain])],
        },
      }));
      if (await hasOffscreen())
        for (const id of doomed)
          await toOffscreen({ target: 'offscreen', type: 'remove-page', pageId: id });
      notifyChanged();
      return { deleted: doomed.length };
    }

    case 'delete-everything':
      await db.transaction('rw', db.pages, db.chunks, db.jobs, db.conversations, async () => {
        await Promise.all([
          db.pages.clear(),
          db.chunks.clear(),
          db.jobs.clear(),
          db.conversations.clear(),
        ]);
      });
      if (await hasOffscreen()) await toOffscreen({ target: 'offscreen', type: 'reset-index' });
      notifyChanged();
      return null;

    case 'search':
      return toOffscreen<SearchResponse>({ ...msg, target: 'offscreen' });

    case 'index-status': {
      const base = await toOffscreen<IndexStatus>({ target: 'offscreen', type: 'status' });
      return base;
    }

    case 'reindex-all': {
      const ids = await db.pages.toCollection().primaryKeys();
      for (const id of ids) await enqueueJob('embed_page', id);
      toOffscreen({ target: 'offscreen', type: 'process-queue' }).catch(() => {});
      return { queued: ids.length };
    }
  }
}

chrome.runtime.onMessage.addListener((msg: BackgroundRequest, sender, sendResponse) => {
  if (msg?.target !== 'background') return false;
  handle(msg, sender).then(
    (data) => sendResponse({ ok: true, data }),
    // Error messages here are our own strings; never include page content or keys.
    (e: unknown) =>
      sendResponse({ ok: false, error: e instanceof Error ? e.message : 'Unexpected error' }),
  );
  return true;
});
