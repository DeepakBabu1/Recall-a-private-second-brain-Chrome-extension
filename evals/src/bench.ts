/**
 * Phase-3 benchmark: indexing time per page and query latency at 1k / 5k / 10k chunks.
 *   npm run bench
 * Chunk text is derived from the real corpus (words randomly substituted so documents differ);
 * vectors are real MiniLM embeddings plus noise. Numbers are Node (onnxruntime-node) — the
 * in-browser WASM embedder is slower for embedding but identical for the search path.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HybridIndex, chunkText, normalize } from '@recall/core';
import {
  EVALS_DIR,
  createNodeEmbedder,
  embedWithCache,
  loadCorpus,
  loadQuestions,
  mean,
  percentile,
} from './lib';

function rng(seed: number) {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

async function main() {
  const corpus = loadCorpus();
  const questions = loadQuestions();
  const embedder = await createNodeEmbedder();

  // Real chunk texts + vectors from the corpus as the generation seed.
  const chunks: { text: string; vec: Float32Array }[] = [];
  const texts: string[] = [];
  for (const p of corpus) for (const c of chunkText(p.text)) texts.push(c.text);
  const vecs = await embedWithCache(texts, embedder);
  texts.forEach((t, i) => chunks.push({ text: t, vec: vecs[i]! }));
  const vocab = [
    ...new Set(
      texts
        .join(' ')
        .toLowerCase()
        .match(/[a-z]{3,}/g) ?? [],
    ),
  ];

  const qVecs = await embedder.embed(questions.map((q) => q.question));
  await embedder.embed(['warm up']);

  const rows: Record<string, number | string>[] = [];
  for (const N of [1000, 5000, 10000]) {
    const r = rng(42);
    const idx = new HybridIndex();
    const pageCount = Math.ceil(N / 15);
    for (let p = 0; p < pageCount; p++) {
      idx.upsertPage({
        id: `p${p}`,
        url: `https://ex.com/${p}`,
        title: `Page ${p}`,
        domain: 'ex.com',
        visitTimestamps: [p * 1000],
        lastSeenAt: p * 1000,
      });
    }
    const docs = Array.from({ length: N }, (_, i) => {
      const b = chunks[i % chunks.length]!;
      const words = b.text
        .split(' ')
        .map((w) => (r() < 0.25 ? vocab[Math.floor(r() * vocab.length)]! : w));
      const v = new Float32Array(b.vec.length);
      for (let k = 0; k < v.length; k++) v[k] = b.vec[k]! + (r() - 0.5) * 0.08;
      return {
        id: `c${i}`,
        pageId: `p${i % pageCount}`,
        chunkIndex: Math.floor(i / pageCount),
        text: words.join(' '),
        embedding: normalize(v),
      };
    });
    const t0 = performance.now();
    idx.addChunks(docs);
    const buildMs = performance.now() - t0;
    const vectorMb = (N * 384 * 4) / 1e6; // float32 embeddings (exact, not a heap sample)

    const measure = (mode: 'bm25' | 'vector' | 'hybrid') => {
      const ts: number[] = [];
      for (let rep = 0; rep < 3; rep++) {
        questions.forEach((q, i) => {
          const s = performance.now();
          idx.search(q.question, { mode, limit: 10, queryEmbedding: qVecs[i], maxPerPage: 3 });
          ts.push(performance.now() - s);
        });
      }
      return ts;
    };
    const bm = measure('bm25'),
      ve = measure('vector'),
      hy = measure('hybrid');
    // filtered hybrid query ("last N days")
    const ft: number[] = [];
    questions.forEach((q, i) => {
      const s = performance.now();
      idx.search(q.question, {
        mode: 'hybrid',
        limit: 10,
        queryEmbedding: qVecs[i],
        filters: { dateFrom: (pageCount * 1000) / 2 },
      });
      ft.push(performance.now() - s);
    });
    rows.push({
      chunks: N,
      buildMs: Math.round(buildMs),
      buildMsPerChunk: +(buildMs / N).toFixed(3),
      vectorMb: +vectorMb.toFixed(1),
      bm25P50: +percentile(bm, 50).toFixed(2),
      bm25P95: +percentile(bm, 95).toFixed(2),
      vectorP50: +percentile(ve, 50).toFixed(2),
      vectorP95: +percentile(ve, 95).toFixed(2),
      hybridP50: +percentile(hy, 50).toFixed(2),
      hybridP95: +percentile(hy, 95).toFixed(2),
      filteredP50: +percentile(ft, 50).toFixed(2),
      filteredP95: +percentile(ft, 95).toFixed(2),
    });
    console.log(rows[rows.length - 1]);
  }

  // Indexing cost per page: chunk + embed ~1,500 words.
  const sample = corpus.slice(0, 12).map((p) => p.text.split(/\s+/).slice(0, 1500).join(' '));
  const chunkMs: number[] = [],
    embedMs: number[] = [],
    nChunks: number[] = [];
  for (const t of sample) {
    const a = performance.now();
    const cs = chunkText(t);
    const b = performance.now();
    await embedder.embed(cs.map((c) => c.text));
    const c = performance.now();
    chunkMs.push(b - a);
    embedMs.push(c - b);
    nChunks.push(cs.length);
  }
  const perPage = {
    words: 1500,
    chunks: +mean(nChunks).toFixed(1),
    chunkMs: +mean(chunkMs).toFixed(2),
    embedMsMean: Math.round(mean(embedMs)),
    embedMsP95: Math.round(percentile(embedMs, 95)),
  };
  console.log(perPage);

  const md = [
    `_Run ${new Date().toISOString().slice(0, 10)}; Node ${process.version}, ${process.platform}; ${questions.length} queries x3 per size; top-10 results; ms._`,
    '',
    '| Chunks | Index build (ms) | Vectors (MB) | BM25 p50/p95 | Vector p50/p95 | Hybrid p50/p95 | Hybrid + date filter p50/p95 |',
    '|---|---|---|---|---|---|---|',
    ...rows.map(
      (r) =>
        `| ${r.chunks} | ${r.buildMs} | ${r.vectorMb} | ${r.bm25P50} / ${r.bm25P95} | ${r.vectorP50} / ${r.vectorP95} | ${r.hybridP50} / ${r.hybridP95} | ${r.filteredP50} / ${r.filteredP95} |`,
    ),
    '',
    `Indexing one ~${perPage.words}-word page (${perPage.chunks} chunks): chunking ${perPage.chunkMs} ms, embedding ${perPage.embedMsMean} ms mean / ${perPage.embedMsP95} ms p95 (Node, int8 MiniLM). Query embedding is measured separately in the eval report.`,
  ].join('\n');
  writeFileSync(
    join(EVALS_DIR, 'results', 'bench.json'),
    JSON.stringify({ rows, perPage }, null, 2),
  );
  writeFileSync(join(EVALS_DIR, 'results', 'bench.md'), md);
  const readmePath = join(EVALS_DIR, '..', 'README.md');
  try {
    const text = readFileSync(readmePath, 'utf8');
    const s = '<!-- BENCH_START -->',
      e = '<!-- BENCH_END -->';
    const a = text.indexOf(s),
      b = text.indexOf(e);
    if (a >= 0 && b >= 0)
      writeFileSync(readmePath, text.slice(0, a + s.length) + '\n' + md + '\n' + text.slice(b));
  } catch {
    /* README optional */
  }
  console.log('\n' + md);
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
