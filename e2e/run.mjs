/* global chrome */
// End-to-end test: loads the BUILT extension (packages/extension/dist) into real Chromium.
//   npm run build && npm run e2e
// First run downloads the embedding model (~23 MB) from Hugging Face inside the extension.
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = dirname(fileURLToPath(import.meta.url));
const dist = resolve(here, '..', 'packages', 'extension', 'dist');

const para = (s, n = 6) =>
  Array.from(
    { length: n },
    (_, i) =>
      `<p>${s} (detail ${i + 1}). ${'The system keeps a durable log of every record so consumers can replay history deterministically and independently of one another. '.repeat(2)}</p>`,
  ).join('\n');
const ARTICLES = {
  '/kafka': {
    title: 'Kafka exactly-once semantics explained',
    body: `<h1>Kafka exactly-once semantics explained</h1>${para('Kafka transactions and idempotent producers give exactly-once delivery between topics', 8)}`,
  },
  '/iceberg': {
    title: 'Iceberg table format snapshots',
    body: `<h1>Iceberg table format snapshots</h1>${para('Iceberg tracks table snapshots and manifests so readers always see a consistent view of a data lake table', 8)}`,
  },
  '/auto': {
    title: 'Auto captured article about compaction',
    body: `<h1>Auto captured article about compaction</h1>${para('Compaction rewrites many small files into fewer large files to speed up scans', 8)}`,
  },
};
const html = (a, path, port) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${a.title}</title><link rel="canonical" href="http://localhost:${port}${path}"></head><body><nav>Home | About | Contact</nav><article>${a.body}</article><footer>Copyright</footer></body></html>`;

let failures = 0;
const ok = (cond, msg) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`);
  if (!cond) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, timeout, label) {
  const t0 = Date.now();
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      /* retry */
    }
    if (Date.now() - t0 > timeout) throw new Error(`timeout waiting for: ${label}`);
    await sleep(500);
  }
}

// ---- local servers: article site + mock OpenAI-compatible LLM ----
const site = createServer((req, res) => {
  const path = (req.url ?? '/').split('?')[0];
  const a = ARTICLES[path];
  res.writeHead(a ? 200 : 404, { 'content-type': 'text/html' });
  res.end(a ? html(a, path, site.address().port) : 'not found');
}).listen(0);
const llmCalls = [];
const llm = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const j = JSON.parse(body || '{}');
    llmCalls.push(j);
    const last = j.messages[j.messages.length - 1];
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
    const msg =
      last.role === 'tool'
        ? {
            content:
              'Kafka achieves exactly-once delivery with transactions and idempotent producers [1].',
          }
        : {
            content: null,
            tool_calls: [
              {
                id: 'call_1',
                type: 'function',
                function: {
                  name: 'search_history',
                  arguments: JSON.stringify({
                    query: 'kafka exactly-once',
                    reason: 'Look for notes on Kafka delivery guarantees',
                  }),
                },
              },
            ],
          };
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', ...msg } }] }));
  });
}).listen(0);
await sleep(200);
const SITE = `http://localhost:${site.address().port}`;
const SITE_ALT = `http://127.0.0.1:${site.address().port}`;
const LLM = `http://127.0.0.1:${llm.address().port}/v1`;

const userDir = mkdtempSync(join(tmpdir(), 'recall-e2e-'));
const context = await chromium.launchPersistentContext(userDir, {
  channel: 'chromium',
  headless: true,
  args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
});
try {
  const sw =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent('serviceworker', { timeout: 30000 }));
  const extId = new URL(sw.url()).host;
  ok(!!extId, `extension loaded (id ${extId.slice(0, 8)}…)`);

  const panel = await context.newPage();
  await panel.setViewportSize({ width: 420, height: 760 });
  const shots = resolve(here, '..', 'docs', 'screenshots');
  mkdirSync(shots, { recursive: true });
  await panel.goto(`chrome-extension://${extId}/src/sidepanel/index.html`);
  const rpc = (msg) =>
    panel.evaluate(async (m) => {
      const r = await chrome.runtime.sendMessage({ target: 'background', ...m });
      if (!r?.ok) throw new Error(r?.error ?? 'no response');
      return r.data;
    }, msg);
  const idbAll = (store) =>
    panel.evaluate(
      (s) =>
        new Promise((resolve, reject) => {
          const open = indexedDB.open('recall');
          open.onsuccess = () => {
            const q = open.result.transaction(s).objectStore(s).getAll();
            q.onsuccess = () => resolve(q.result);
            q.onerror = () => reject(q.error);
          };
          open.onerror = () => reject(open.error);
        }),
      store,
    );
  const setSettings = (patch) =>
    panel.evaluate(async (p) => {
      const cur = (await chrome.storage.local.get('settings')).settings ?? {};
      const next = {
        ...cur,
        capture: { ...(cur.capture ?? {}), ...(p.capture ?? {}) },
        llm: { ...(cur.llm ?? {}), ...(p.llm ?? {}) },
      };
      await chrome.storage.local.set({ settings: next });
    }, patch);
  const open = async (url) => {
    const p = await context.newPage();
    await p.goto(url);
    await p.bringToFront();
    return p;
  };

  // ---------- manual save + dedupe ----------
  await open(`${SITE}/kafka?utm_source=newsletter&fbclid=abc`);
  let r = await rpc({ type: 'save-active-tab' });
  ok(r.ok && r.action === 'created', `manual save creates a page (${JSON.stringify(r)})`);
  let pages = await idbAll('pages');
  ok(pages.length === 1, 'one page stored');
  ok(
    !pages[0].canonicalUrl.includes('utm_') && !pages[0].canonicalUrl.includes('fbclid'),
    `tracking params stripped (${pages[0].canonicalUrl})`,
  );
  ok(
    pages[0].text.includes('idempotent producers') && !pages[0].text.includes('Copyright'),
    'Readability extracted the article body only (no nav/footer)',
  );
  r = await rpc({ type: 'save-active-tab' });
  ok(r.ok && r.action === 'revisit', 'saving the same page again is a revisit, not a duplicate');
  pages = await idbAll('pages');
  ok(
    pages.length === 1 && pages[0].visitTimestamps.length === 2,
    'visit timestamps appended (2 visits, 1 page)',
  );

  // ---------- embedding + search ----------
  const status = await until(
    async () => {
      const s = await rpc({ type: 'index-status' });
      return s.chunks > 0 && s.queued === 0 ? s : null;
    },
    240000,
    'page indexed (model download + embedding)',
  );
  ok(
    status.modelState === 'ready' && status.chunks > 0,
    `page chunked + embedded locally (${status.chunks} chunks, model ${status.modelState})`,
  );
  const chunks = await idbAll('chunks');
  ok(
    chunks.every((c) => c.embedding?.length === 384),
    'every chunk stored with a 384-dim embedding',
  );
  await open(`${SITE}/iceberg`);
  r = await rpc({ type: 'save-active-tab' });
  ok(r.ok, 'second page saved');
  await until(
    async () =>
      (await rpc({ type: 'index-status' })).pages === 2 &&
      (await rpc({ type: 'index-status' })).queued === 0,
    120000,
    'second page indexed',
  );
  let s = await rpc({
    type: 'search',
    query: 'how do table snapshots work in a data lake',
    limit: 5,
  });
  ok(
    s.embeddedQuery && s.hits[0]?.title.includes('Iceberg'),
    `semantic/hybrid search ranks the right page first (${s.hits[0]?.title}, ${s.latencyMs} ms)`,
  );
  s = await rpc({ type: 'search', query: 'idempotent producers', mode: 'bm25', limit: 5 });
  ok(s.hits[0]?.title.includes('Kafka'), 'keyword search finds exact phrase');
  s = await rpc({
    type: 'search',
    query: 'snapshots',
    limit: 5,
    filters: { domain: 'example.org' },
  });
  ok(s.hits.length === 0, 'domain filter excludes non-matching pages');

  // ---------- privacy: blocklist, pause, incognito rule ----------
  await setSettings({ capture: { blockedDomains: ['127.0.0.1'] } });
  await open(`${SITE_ALT}/kafka`);
  r = await rpc({ type: 'save-active-tab' });
  ok(!r.ok && /blocklist/i.test(r.error), `blocked domain refused for manual save (${r.error})`);
  await setSettings({ capture: { blockedDomains: [] } });
  const chromePage = await context.newPage();
  await chromePage.goto('chrome://version').catch(() => {});
  await chromePage.bringToFront();
  r = await rpc({ type: 'save-active-tab' });
  ok(!r.ok, `chrome:// pages are never captured (${r.error})`);

  // ---------- auto-capture with dwell time ----------
  await setSettings({
    capture: { autoCapture: true, minDwellSeconds: 5, minWordCount: 50, blockedDomains: [] },
  });
  const before = (await idbAll('pages')).length;
  const auto = await open(`${SITE}/auto`);
  await sleep(2500);
  ok((await idbAll('pages')).length === before, 'nothing captured before the dwell time elapses');
  await until(
    async () => (await idbAll('pages')).length === before + 1,
    30000,
    'auto-capture after dwell',
  );
  ok(true, 'auto-capture stored the page after dwell time');
  await setSettings({ capture: { paused: true } });
  await auto.close();
  await sleep(300);
  await setSettings({ capture: { autoCapture: false, paused: false } });

  // ---------- agent (UI, mock LLM) ----------
  await panel.bringToFront();
  await setSettings({ llm: { provider: 'custom', baseUrl: LLM, model: 'mock', apiKey: '' } });
  await panel.reload();
  await panel.fill('textarea', 'What did I read about Kafka exactly-once?');
  await panel.keyboard.press('Enter');
  await panel.waitForSelector('.bubble.bot .answer', { timeout: 60000 });
  const answer = await panel.textContent('.bubble.bot .answer');
  ok(
    /exactly-once/.test(answer ?? ''),
    `agent answered in the side panel (${(answer ?? '').slice(0, 60)}…)`,
  );
  ok(
    (await panel.locator('.bubble.bot a.cite').count()) === 1,
    'answer has a clickable numbered citation',
  );
  const href = await panel.getAttribute('.bubble.bot a.cite', 'href');
  ok(
    href?.startsWith(SITE) && href.includes('/kafka'),
    `citation links to the source page (${href})`,
  );
  await panel.locator('.trace summary').first().click();
  ok(/search_history/.test(await panel.textContent('.trace')), 'agent trace shows the tool call');
  ok(
    llmCalls.length === 2 && llmCalls[0].tools?.length === 5,
    'LLM was called twice with 5 tools available',
  );
  const toolMsg = llmCalls[1].messages.find((m) => m.role === 'tool')?.content ?? '';
  const passages = (toolMsg.match(/\(pageId:/g) ?? []).length;
  ok(
    passages > 0 && passages <= 6 && toolMsg.length <= 6 * 1700,
    `LLM received only the retrieved passages (${passages} passages, ${toolMsg.length} chars), never the full history`,
  );
  const convs = await idbAll('conversations');
  ok(convs.length === 1 && convs[0].turns.length === 2, 'conversation saved for later');

  // ---------- screenshots for the README ----------
  await panel.screenshot({ path: join(shots, 'ask.png') });
  await panel.getByRole('tab', { name: 'Library' }).click();
  await panel.waitForSelector('.list li');
  await panel.screenshot({ path: join(shots, 'library.png') });
  await panel.getByRole('tab', { name: 'Search' }).click();
  await panel.fill('input[type=search]', 'how do table snapshots work');
  await panel.keyboard.press('Enter');
  await panel.waitForSelector('mark');
  await panel.screenshot({ path: join(shots, 'search.png') });
  await panel.getByRole('tab', { name: 'Settings' }).click();
  await panel.waitForSelector('h2');
  await panel.screenshot({ path: join(shots, 'settings.png'), fullPage: true });
  ok(true, 'screenshots written to docs/screenshots');

  // ---------- delete, forget, export, wipe ----------
  pages = await idbAll('pages');
  const victim = pages.find((p) => p.title.includes('Iceberg'));
  await rpc({ type: 'delete-page', pageId: victim.id });
  ok((await idbAll('pages')).length === pages.length - 1, 'delete removes the page');
  ok(
    (await idbAll('chunks')).every((c) => c.pageId !== victim.id),
    'delete removes its chunks',
  );
  s = await rpc({ type: 'search', query: 'table snapshots manifests', limit: 5 });
  ok(
    s.hits.every((h) => h.pageId !== victim.id),
    'deleted page no longer appears in search',
  );
  const fg = await rpc({ type: 'forget-site', domain: 'localhost' });
  ok(
    fg.deleted >= 1 && (await idbAll('pages')).length === 0,
    `forget-site deleted ${fg.deleted} pages`,
  );
  const settingsAfter = await panel.evaluate(
    async () => (await chrome.storage.local.get('settings')).settings,
  );
  ok(settingsAfter.capture.blockedDomains.includes('localhost'), 'forgotten site is now blocked');
  await rpc({ type: 'delete-everything' });
  ok(
    (await idbAll('chunks')).length === 0 && (await idbAll('conversations')).length === 0,
    'delete-everything empties all stores',
  );
  s = await rpc({ type: 'search', query: 'kafka', limit: 5 });
  ok(s.hits.length === 0, 'search index is empty after delete-everything');
} catch (e) {
  console.error('E2E ERROR:', e.message);
  failures++;
} finally {
  await context.close();
  site.close();
  llm.close();
  try {
    rmSync(userDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}
console.log(failures ? `\n${failures} FAILED` : '\nAll E2E checks passed');
process.exit(failures ? 1 : 0);
