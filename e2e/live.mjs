/* global chrome */
// LIVE end-to-end demo run: real extension + bundled demo data + a REAL LLM (Groq).
//   GROQ_API_KEY=... npm run build && npm run e2e:live
// The key is read from the environment and only ever placed in a throw-away browser profile.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const key = process.env.GROQ_API_KEY;
if (!key) {
  console.error('Set GROQ_API_KEY to run the live demo test.');
  process.exit(2);
}
const here = dirname(fileURLToPath(import.meta.url));
const dist = resolve(here, '..', 'packages', 'extension', 'dist');
const shots = resolve(here, '..', 'docs', 'screenshots');
mkdirSync(shots, { recursive: true });

let failures = 0;
const ok = (c, m) => {
  console.log(`${c ? 'PASS' : 'FAIL'}  ${m}`);
  if (!c) failures++;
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
    await sleep(1000);
  }
}

const userDir = mkdtempSync(join(tmpdir(), 'recall-live-'));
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
  const panel = await context.newPage();
  await panel.setViewportSize({ width: 420, height: 800 });
  await panel.goto(`chrome-extension://${extId}/src/sidepanel/index.html`);
  const rpc = (msg) =>
    panel.evaluate(async (m) => {
      const r = await chrome.runtime.sendMessage({ target: 'background', ...m });
      if (!r?.ok) throw new Error(r?.error ?? 'no response');
      return r.data;
    }, msg);

  // configure Groq the way a user would (provider + key in Settings storage)
  await panel.evaluate(async (k) => {
    const cur = (await chrome.storage.local.get('settings')).settings ?? {};
    await chrome.storage.local.set({
      settings: { ...cur, llm: { ...(cur.llm ?? {}), provider: 'groq', apiKey: k } },
    });
  }, key);
  await panel.reload();

  // 1. load demo data through the real button
  await panel.getByRole('tab', { name: 'Library' }).click();
  await panel.getByRole('button', { name: /Load demo data/ }).click();
  await panel.waitForSelector('.notice.ok', { timeout: 60000 });
  ok(true, 'demo data loaded via the Library button');
  const status = await until(
    async () => {
      const s = await rpc({ type: 'index-status' });
      return s.pages >= 19 && s.queued === 0 && s.chunks > 0 ? s : null;
    },
    420000,
    'all demo pages embedded',
  );
  const idbAll = (store) =>
    panel.evaluate(
      (st) =>
        new Promise((resolve, reject) => {
          const o = indexedDB.open('recall');
          o.onsuccess = () => {
            const q = o.result.transaction(st).objectStore(st).getAll();
            q.onsuccess = () => resolve(q.result);
            q.onerror = () => reject(q.error);
          };
          o.onerror = () => reject(o.error);
        }),
      store,
    );
  const jobs = await idbAll('jobs');
  const pgs = await idbAll('pages');
  console.log('   pages by status:', JSON.stringify(pgs.reduce((a, p) => ((a[p.status] = (a[p.status] ?? 0) + 1), a), {})));
  for (const j of jobs.filter((x) => x.status === 'failed').slice(0, 3)) console.log('   failed job:', JSON.stringify(j).slice(0, 300));
  console.log('   model:', status.modelState, status.modelError ?? '');
  ok(status.failed === 0, `19 articles indexed locally (${status.chunks} chunks, ${status.failed} failed)`);
  await sleep(500);
  await panel.screenshot({ path: join(shots, 'demo-library.png') });

  // 2. search tab
  await panel.getByRole('tab', { name: 'Search' }).click();
  await panel.fill('input[type=search]', 'how do I find similar vectors quickly');
  await panel.keyboard.press('Enter');
  await panel.waitForSelector('mark, .list li a', { timeout: 30000 });
  const first = await panel.locator('.list li a.title').first().textContent();
  ok(
    /vector|nearest|hierarchical|embedding|cosine/i.test(first ?? ''),
    `semantic search finds relevant article for a paraphrased query (${first})`,
  );
  await panel.screenshot({ path: join(shots, 'demo-search.png') });

  // 3. ask real questions
  await panel.getByRole('tab', { name: 'Ask' }).click();
  // Groq's free tier allows ~8k tokens/minute; one cited answer uses ~4-6k, so pace the questions.
  const ask = async (q, shot) => {
    await sleep(Number(process.env.ASK_GAP_MS ?? 65000));
    const n = await panel.locator('.bubble.bot').count();
    await panel.fill('textarea', q);
    await panel.keyboard.press('Enter');
    await until(
      async () => (await panel.locator('.bubble.bot .answer').count()) > n,
      300000,
      `answer to: ${q}`,
    );
    const text = await panel.locator('.bubble.bot .answer').last().textContent();
    const cites = await panel.locator('.bubble.bot').last().locator('a.cite').count();
    const traceTxt = await panel.locator('.bubble.bot').last().locator('.trace').textContent().catch(() => '');
    console.log('   TRACE:', (traceTxt ?? '').replace(/\s+/g, ' ').slice(0, 500));
    await panel.screenshot({ path: join(shots, shot) });
    return { text: text ?? '', cites };
  };

  let a = await ask('Which of my articles explain BM25 and word embeddings, and how do they differ?', 'demo-ask-1.png').catch((e) => ({ text: String(e), cites: 0 }));
  console.log('   ANSWER 1:', a.text.slice(0, 300).replace(/\s+/g, ' '));
  ok(a.cites > 0, `answer 1 carries ${a.cites} citation(s)`);

  a = await ask('Explain how HNSW works and why vector databases use it.', 'demo-ask-2.png');
  console.log('   ANSWER 2:', a.text.slice(0, 300).replace(/\s+/g, ' '));
  ok(a.cites > 0 && /graph|layer|neighbo/i.test(a.text), `answer 2 is grounded and cited (${a.cites} citations)`);

  a = await ask('What did I read about Italian pasta recipes?', 'demo-ask-3.png');
  console.log('   ANSWER 3:', a.text.slice(0, 200).replace(/\s+/g, ' '));
  ok(
    a.cites === 0 && /couldn.t find|not find|no .*(saved|notes|information)|NOT_FOUND/i.test(a.text),
    'unanswerable question honestly returns "not found" (no hallucination)',
  );

  await panel.getByRole('tab', { name: 'Settings' }).click();
  await panel.waitForSelector('h2');
  await panel.screenshot({ path: join(shots, 'demo-settings.png'), fullPage: true });
} catch (e) {
  console.error('LIVE ERROR:', e.message);
  failures++;
} finally {
  await context.close();
  try {
    rmSync(userDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}
console.log(failures ? `\n${failures} FAILED` : '\nLive demo run passed');
process.exit(failures ? 1 : 0);
