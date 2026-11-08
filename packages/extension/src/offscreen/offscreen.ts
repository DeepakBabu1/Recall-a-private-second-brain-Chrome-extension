/**
 * Offscreen document: owns the embedding model, the in-memory search index, and the job queue
 * consumer. All durable state is in IndexedDB, so this document can be torn down at any time.
 */
import { env, pipeline } from '@huggingface/transformers';
import { EMBEDDING_MODEL, HybridIndex, chunkText, createTransformersEmbedder } from '@recall/core';
import type { Chunk, Embedder, Job, Page } from '@recall/core';
import { db } from '../shared/db';
import type { IndexStatus, OffscreenRequest, SearchResponse } from '../shared/messages';

// MV3 pages cannot load scripts/wasm from a CDN, so ONNX runtime files are bundled in /ort.
env.allowLocalModels = false;
env.useBrowserCache = true;
env.useWasmCache = false; // the cache path uses blob: URLs, which extension CSP forbids
const onnx = env.backends.onnx as unknown as { wasm: { wasmPaths: unknown; numThreads: number } };
onnx.wasm.wasmPaths = {
  mjs: chrome.runtime.getURL('ort/ort-wasm-simd-threaded.mjs'),
  wasm: chrome.runtime.getURL('ort/ort-wasm-simd-threaded.wasm'),
};
onnx.wasm.numThreads = 1; // no cross-origin isolation => no SharedArrayBuffer

const index = new HybridIndex();
let modelState: IndexStatus['modelState'] = 'idle';
let modelError: string | undefined;
let embedderPromise: Promise<Embedder> | null = null;

function getEmbedder(): Promise<Embedder> {
  embedderPromise ??= (async () => {
    modelState = 'loading';
    try {
      const extractor = await pipeline('feature-extraction', EMBEDDING_MODEL, {
        dtype: 'q8',
        device: 'wasm',
      });
      modelState = 'ready';
      return createTransformersEmbedder(
        extractor as unknown as Parameters<typeof createTransformersEmbedder>[0],
      );
    } catch (e) {
      modelState = 'error';
      modelError = e instanceof Error ? e.message.slice(0, 200) : 'Model failed to load';
      embedderPromise = null; // allow a retry on the next job/query
      throw e;
    }
  })();
  return embedderPromise;
}

const toIndexed = (p: Page) => ({
  id: p.id,
  url: p.url,
  title: p.title,
  domain: p.domain,
  visitTimestamps: p.visitTimestamps,
  lastSeenAt: p.lastSeenAt,
});

/** Rebuild the in-memory index from IndexedDB (BM25 is rebuilt; vectors are loaded as stored). */
const ready = (async () => {
  await db.pages.each((p) => index.upsertPage(toIndexed(p)));
  const batch: Chunk[] = [];
  const flush = () => {
    if (!batch.length) return;
    index.addChunks(
      batch
        .splice(0)
        .filter((c) => index.getPage(c.pageId))
        .map((c) => ({
          id: c.id,
          pageId: c.pageId,
          chunkIndex: c.chunkIndex,
          text: c.text,
          embedding: c.embedding,
        })),
    );
  };
  await db.chunks.each((c) => {
    batch.push(c);
    if (batch.length >= 500) flush();
  });
  flush();
  // Crash recovery: anything left 'running' was interrupted.
  await db.jobs.where('status').equals('running').modify({ status: 'queued' });
})();

function broadcast(): void {
  chrome.runtime.sendMessage({ target: 'broadcast', type: 'data-changed' }).catch(() => {});
}

async function embedPage(job: Job): Promise<void> {
  const page = await db.pages.get(job.pageId);
  if (!page) return; // deleted while queued
  const textChunks = chunkText(page.text);
  if (textChunks.length === 0) throw new Error('Page produced no chunks');
  const embedder = await getEmbedder();
  const vectors = await embedder.embed(textChunks.map((c) => c.text));
  const now = Date.now();
  const rows: Chunk[] = textChunks.map((c, i) => ({
    id: `${page.id}:${c.chunkIndex}`,
    pageId: page.id,
    chunkIndex: c.chunkIndex,
    text: c.text,
    tokenCount: c.tokenCount,
    embedding: vectors[i]!,
    createdAt: now,
  }));
  // Page may have been deleted or changed while we were embedding.
  const fresh = await db.pages.get(page.id);
  if (!fresh || fresh.contentHash !== page.contentHash) return;
  await db.transaction('rw', db.pages, db.chunks, async () => {
    await db.chunks.where('pageId').equals(page.id).delete();
    await db.chunks.bulkPut(rows);
    await db.pages.update(page.id, { status: 'indexed', error: undefined });
  });
  index.upsertPage(toIndexed(fresh));
  index.clearChunks(page.id);
  index.addChunks(
    rows.map((c) => ({
      id: c.id,
      pageId: c.pageId,
      chunkIndex: c.chunkIndex,
      text: c.text,
      embedding: c.embedding,
    })),
  );
}

let draining = false;
let drainAgain = false;

async function processQueue(): Promise<void> {
  if (draining) {
    drainAgain = true;
    return;
  }
  draining = true;
  try {
    await ready;
    do {
      drainAgain = false;
      for (;;) {
        const queued = await db.jobs.where('status').equals('queued').sortBy('createdAt');
        const job = queued[0];
        if (!job) break;
        await db.jobs.update(job.id, { status: 'running', attempts: job.attempts + 1 });
        try {
          if (job.type === 'embed_page' || job.type === 'reindex') await embedPage(job);
          else if (job.type === 'delete_page') index.removePage(job.pageId);
          await db.jobs.update(job.id, { status: 'done' });
        } catch (e) {
          // Error text comes from our code / the runtime, never from page content.
          const msg = e instanceof Error ? e.message.slice(0, 200) : 'Job failed';
          const giveUp = job.attempts + 1 >= 3;
          await db.jobs.update(job.id, { status: giveUp ? 'failed' : 'queued', error: msg });
          if (giveUp) await db.pages.update(job.pageId, { status: 'failed', error: msg });
          else await new Promise((r) => setTimeout(r, 2000 * (job.attempts + 1)));
        }
        broadcast();
        await new Promise((r) => setTimeout(r, 0)); // yield
      }
    } while (drainAgain);
  } finally {
    draining = false;
  }
}

async function search(msg: Extract<OffscreenRequest, { type: 'search' }>): Promise<SearchResponse> {
  await ready;
  const t0 = performance.now();
  let queryEmbedding: Float32Array | undefined;
  if (msg.mode !== 'bm25') {
    try {
      queryEmbedding = (await (await getEmbedder()).embed([msg.query]))[0];
    } catch {
      queryEmbedding = undefined; // degrade gracefully to keyword search
    }
  }
  const hits = index.search(msg.query, {
    mode: msg.mode,
    limit: msg.limit ?? 10,
    filters: msg.filters,
    maxPerPage: msg.maxPerPage,
    queryEmbedding,
  });
  return { hits, latencyMs: Math.round(performance.now() - t0), embeddedQuery: !!queryEmbedding };
}

async function status(): Promise<IndexStatus> {
  await ready;
  return {
    ready: true,
    pages: index.pageCount,
    chunks: index.chunkCount,
    queued: await db.jobs.where('status').anyOf('queued', 'running').count(),
    failed: await db.jobs.where('status').equals('failed').count(),
    modelState,
    modelError,
  };
}

chrome.runtime.onMessage.addListener((msg: OffscreenRequest, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen') return false;
  const run = async (): Promise<unknown> => {
    switch (msg.type) {
      case 'process-queue':
        void processQueue(); // fire-and-forget: the caller must not wait for embeddings
        return null;
      case 'remove-page':
        await ready;
        index.removePage(msg.pageId);
        return null;
      case 'reset-index':
        await ready;
        index.clear(); // the caller has already cleared IndexedDB
        return null;
      case 'search':
        return search(msg);
      case 'status':
        return status();
    }
  };
  run().then(
    (data) => sendResponse({ ok: true, data }),
    (e: unknown) =>
      sendResponse({ ok: false, error: e instanceof Error ? e.message : 'Unexpected error' }),
  );
  return true;
});

void processQueue(); // pick up any jobs left from a previous session
