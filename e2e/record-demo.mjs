/* global chrome */
// Records a captioned demo video of the REAL extension with a REAL LLM (Groq).
//   GROQ_API_KEY=... npm run build && node e2e/record-demo.mjs
// Output: release/recall-demo.webm. The key is only placed in a throw-away browser profile.
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const key = process.env.GROQ_API_KEY;
if (!key) {
  console.error('Set GROQ_API_KEY to record the demo.');
  process.exit(2);
}
const here = dirname(fileURLToPath(import.meta.url));
const dist = resolve(here, '..', 'packages', 'extension', 'dist');
const outDir = resolve(here, '..', 'release');
mkdirSync(outDir, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VIEW = { width: 480, height: 860 };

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
    await sleep(700);
  }
}

const userDir = mkdtempSync(join(tmpdir(), 'recall-rec-'));
const videoDir = mkdtempSync(join(tmpdir(), 'recall-vid-'));
const launch = (record) =>
  chromium.launchPersistentContext(userDir, {
    channel: 'chromium',
    headless: true,
    viewport: VIEW,
    ...(record ? { recordVideo: { dir: videoDir, size: VIEW } } : {}),
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
  });
const extIdOf = async (ctx) => {
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker', { timeout: 30000 }));
  return new URL(sw.url()).host;
};
const rpcOn = (page) => (msg) =>
  page.evaluate(async (m) => {
    const r = await chrome.runtime.sendMessage({ target: 'background', ...m });
    if (!r?.ok) throw new Error(r?.error ?? 'no response');
    return r.data;
  }, msg);

try {
  // ---- Phase 1 (not recorded): warm the embedding model, set the key, then wipe the data ----
  console.log('phase 1: warming the embedding model (not recorded)…');
  let ctx = await launch(false);
  let extId = await extIdOf(ctx);
  let panel = await ctx.newPage();
  await panel.goto(`chrome-extension://${extId}/src/sidepanel/index.html`);
  await panel.evaluate(async (k) => {
    const cur = (await chrome.storage.local.get('settings')).settings ?? {};
    await chrome.storage.local.set({
      settings: { ...cur, llm: { ...(cur.llm ?? {}), provider: 'groq', apiKey: k } },
    });
  }, key);
  await panel.reload();
  await panel.getByRole('tab', { name: 'Library' }).click();
  await panel.getByRole('button', { name: /Load demo data/ }).click();
  const rpc1 = rpcOn(panel);
  await until(
    async () => {
      const s = await rpc1({ type: 'index-status' });
      return s.pages >= 19 && s.queued === 0 && s.chunks > 0;
    },
    420000,
    'warm-up indexing',
  );
  await rpc1({ type: 'delete-everything' });
  await ctx.close();

  // ---- Phase 2 (recorded) ----
  console.log('phase 2: recording…');
  ctx = await launch(true);
  extId = await extIdOf(ctx);
  panel = await ctx.newPage();
  const rpc = rpcOn(panel);
  await panel.goto(`chrome-extension://${extId}/src/sidepanel/index.html`);

  const caption = async (text) => {
    await panel.evaluate((t) => {
      let el = document.getElementById('__cap');
      if (!el) {
        el = document.createElement('div');
        el.id = '__cap';
        el.style.cssText =
          'position:fixed;left:10px;right:10px;bottom:10px;z-index:99999;padding:10px 14px;border-radius:10px;' +
          'background:rgba(15,23,42,.92);color:#fff;font:600 14px/1.35 system-ui,sans-serif;text-align:center;' +
          'box-shadow:0 4px 18px rgba(0,0,0,.35);pointer-events:none';
        document.body.appendChild(el);
      }
      el.textContent = t;
    }, text);
  };
  const tab = async (name) => panel.getByRole('tab', { name }).click();

  await caption('Recall — a private second brain for everything you read');
  await sleep(4000);

  // 1. Library + demo data
  await tab('Library');
  await caption('Pages are saved and indexed on YOUR device — no server');
  await sleep(2500);
  await panel.getByRole('button', { name: /Load demo data/ }).click();
  await caption('Loading 19 sample articles: chunking + local AI embeddings…');
  await until(
    async () => {
      const s = await rpc({ type: 'index-status' });
      return s.pages >= 19 && s.queued === 0 && s.chunks > 0;
    },
    420000,
    'demo indexing',
  );
  await caption('Indexed locally. Nothing left the browser.');
  await sleep(4500);

  // 2. Search
  await tab('Search');
  await caption('Hybrid search: keywords + meaning, merged with Reciprocal Rank Fusion');
  await panel.locator('input[type=search]').click();
  await panel.keyboard.type('how do I find similar vectors quickly', { delay: 70 });
  await panel.keyboard.press('Enter');
  await panel.waitForSelector('.list li a.title', { timeout: 30000 });
  await sleep(2500);
  await caption('No shared keywords with the title — found by meaning (kw / sem rank badges)');
  await sleep(6500);

  // 3. Ask (answerable)
  await tab('Ask');
  await caption('Ask a question. An agent searches your pages and cites its sources.');
  await panel.locator('textarea').click();
  await panel.keyboard.type('Explain how HNSW works and why vector databases use it.', { delay: 55 });
  await sleep(800);
  await panel.keyboard.press('Enter');
  await caption('The agent calls search_history, reads the passages, then answers…');
  await panel.waitForSelector('.bubble.bot .answer', { timeout: 300000 });
  await sleep(1500);
  await caption('Every claim has a numbered citation that links to the source page');
  await panel.locator('.bubble.bot a.cite').first().hover().catch(() => {});
  await sleep(5500);
  await panel.locator('.trace summary').first().click().catch(() => {});
  await caption('The agent trace shows each tool call and why it was made');
  await sleep(6000);
  const askedAt = Date.now();

  // 4. Privacy (also lets the free-tier rate limit recover)
  await tab('Settings');
  await caption('Privacy by design: auto-capture is OFF by default');
  await sleep(4500);
  for (let i = 0; i < 6; i++) {
    await panel.mouse.wheel(0, 340);
    await sleep(1800);
  }
  await caption('Banks, email, health and incognito pages are never captured');
  await sleep(4500);
  await caption('Pause, forget a site, export, or delete everything — in one click');
  await sleep(5000);
  await panel.mouse.wheel(0, -3000);
  await tab('Library');
  await caption('Every saved page can be removed at any time');
  await sleep(4000);

  const wait = 75_000 - (Date.now() - askedAt);
  if (wait > 0) await sleep(wait);

  // 5. Ask (unanswerable)
  await tab('Ask');
  await caption('What if the answer is NOT in my pages?');
  await sleep(2500);
  await panel.locator('textarea').click();
  await panel.keyboard.type('What did I read about Italian pasta recipes?', { delay: 55 });
  await sleep(600);
  await panel.keyboard.press('Enter');
  const n = await panel.locator('.bubble.bot .answer').count();
  await until(async () => (await panel.locator('.bubble.bot .answer').count()) > n, 300000, 'refusal');
  await caption('It says so honestly instead of guessing — no citation, no answer');
  await sleep(7000);
  await caption('Recall · local-first · cited answers · measured: 98.7% evidence hit@5');
  await sleep(5000);

  await ctx.close();
  const vids = readdirSync(videoDir).filter((f) => f.endsWith('.webm'));
  console.log('videos recorded:', vids.length);
  // the longest file is the main panel page recording
  const { statSync } = await import('node:fs');
  vids.sort((a, b) => statSync(join(videoDir, b)).size - statSync(join(videoDir, a)).size);
  copyFileSync(join(videoDir, vids[0]), join(outDir, 'recall-demo.webm'));
  console.log('wrote', join(outDir, 'recall-demo.webm'));
} catch (e) {
  console.error('RECORD ERROR:', e.message);
  process.exitCode = 1;
} finally {
  for (const d of [userDir, videoDir]) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}
