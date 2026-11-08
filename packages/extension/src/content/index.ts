import { Readability } from '@mozilla/readability';
import type { CaptureConfigResponse, ExtractedPage } from '../shared/messages';

/**
 * Content script: extraction only. It asks the service worker whether this URL may be
 * captured BEFORE reading any page content, and does no heavy processing.
 */

function blocksToText(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const parts: string[] = [];
  doc.body
    .querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,pre,blockquote,figcaption,td,th')
    .forEach((el) => {
      // Skip containers whose text is already covered by a nested block element.
      if (el.querySelector('p,li,pre,blockquote,h1,h2,h3,h4,h5,h6')) return;
      const t = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (t) parts.push(t);
    });
  if (parts.length === 0) return (doc.body.textContent ?? '').replace(/\s+/g, ' ').trim();
  return parts.join('\n\n');
}

export function extractPage(): ExtractedPage | null {
  try {
    const clone = document.cloneNode(true) as Document;
    const article = new Readability(clone, { charThreshold: 300 }).parse();
    if (!article?.content) return null;
    const canonical =
      document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href ?? null;
    return {
      url: location.href,
      canonicalHref: canonical,
      title: (article.title || document.title || '').trim(),
      byline: article.byline?.trim() || null,
      text: blocksToText(article.content),
    };
  } catch {
    return null;
  }
}

chrome.runtime.onMessage.addListener((msg: { type?: string }, _sender, sendResponse) => {
  if (msg?.type === 'extract-page') {
    sendResponse({ page: extractPage() });
  }
  return false;
});

// ---- auto-capture with dwell time ----
let activeSeconds = 0;
let timer: number | undefined;
let currentUrl = location.href;
let dwellTarget = 0;
let minWords = 0;
let sent = false;

function isActive(): boolean {
  return document.visibilityState === 'visible' && document.hasFocus();
}

async function arm(): Promise<void> {
  window.clearInterval(timer);
  activeSeconds = 0;
  sent = false;
  let cfg: CaptureConfigResponse | undefined;
  try {
    const res = (await chrome.runtime.sendMessage({
      target: 'background',
      type: 'capture-config',
      url: location.href,
    })) as { ok: boolean; data?: CaptureConfigResponse } | undefined;
    cfg = res?.ok ? res.data : undefined;
  } catch {
    return; // extension reloaded or worker unavailable
  }
  if (!cfg || !cfg.allowed) return;
  dwellTarget = cfg.dwellSeconds;
  minWords = cfg.minWords;
  timer = window.setInterval(tick, 1000);
}

function tick(): void {
  if (location.href !== currentUrl) {
    currentUrl = location.href; // SPA navigation: restart the dwell clock
    void arm();
    return;
  }
  if (sent || !isActive()) return;
  activeSeconds++;
  if (activeSeconds < dwellTarget) return;
  sent = true;
  window.clearInterval(timer);
  const page = extractPage();
  if (!page) return;
  if (page.text.split(/\s+/).length < minWords) return; // not an article
  void chrome.runtime
    .sendMessage({ target: 'background', type: 'captured', page, auto: true })
    .catch(() => {});
}

void arm();
