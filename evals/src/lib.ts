import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EMBEDDING_DIMS,
  EMBEDDING_MODEL,
  chunkText,
  createTransformersEmbedder,
} from '@recall/core';
import type { Embedder, HybridIndex } from '@recall/core';

const here = dirname(fileURLToPath(import.meta.url));
export const EVALS_DIR = join(here, '..');

export interface CorpusPage {
  id: string;
  theme: string;
  url: string;
  title: string;
  text: string;
}
export interface Question {
  id: string;
  style: 'keyword' | 'paraphrase' | 'unanswerable';
  question: string;
  answerable?: boolean;
  pages?: string[];
  evidence?: string[];
}

export function loadCorpus(): CorpusPage[] {
  return JSON.parse(readFileSync(join(EVALS_DIR, 'corpus', 'corpus.json'), 'utf8')) as CorpusPage[];
}
export function loadQuestions(): Question[] {
  return (
    JSON.parse(readFileSync(join(EVALS_DIR, 'corpus', 'questions.json'), 'utf8')) as {
      questions: Question[];
    }
  ).questions;
}
export const isAnswerable = (q: Question) => q.answerable !== false;

/** Ground-truth check: every expected page exists and contains at least one evidence phrase. */
export function validateQuestions(corpus: CorpusPage[], questions: Question[]): string[] {
  const byId = new Map(corpus.map((p) => [p.id, p]));
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const q of questions) {
    if (seen.has(q.id)) errors.push(`${q.id}: duplicate id`);
    seen.add(q.id);
    if (!isAnswerable(q)) continue;
    if (!q.pages?.length || !q.evidence?.length) {
      errors.push(`${q.id}: answerable question needs pages and evidence`);
      continue;
    }
    for (const pid of q.pages) {
      const p = byId.get(pid);
      if (!p) errors.push(`${q.id}: unknown page "${pid}"`);
      else if (!q.evidence.some((e) => p.text.toLowerCase().includes(e.toLowerCase()))) {
        errors.push(`${q.id}: page "${pid}" contains none of the evidence phrases`);
      }
    }
  }
  return errors;
}

// ---------- metrics ----------

/** Fraction of expected items found in the top-k of a ranked list (deduplicated). */
export function recallAtK(ranked: string[], expected: string[], k: number): number {
  const top = new Set(ranked.slice(0, k));
  return expected.filter((e) => top.has(e)).length / expected.length;
}

/** 1 / rank of the first expected item, 0 if absent. */
export function reciprocalRank(ranked: string[], expected: string[]): number {
  const exp = new Set(expected);
  const i = ranked.findIndex((r) => exp.has(r));
  return i < 0 ? 0 : 1 / (i + 1);
}

export function dedupe<T>(xs: T[]): T[] {
  return [...new Set(xs)];
}

export const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

export function percentile(xs: number[], p: number): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!;
}

// ---------- embeddings (Node) ----------

export async function createNodeEmbedder(): Promise<Embedder> {
  const { pipeline } = await import('@huggingface/transformers');
  const extractor = await pipeline('feature-extraction', EMBEDDING_MODEL, { dtype: 'q8' });
  return createTransformersEmbedder(
    extractor as unknown as Parameters<typeof createTransformersEmbedder>[0],
  );
}

const sha = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 20);

/** Disk-cached embeddings keyed by text hash, so re-running evals is fast and deterministic. */
export async function embedWithCache(
  texts: string[],
  embedder: Embedder,
  log = console.log,
): Promise<Float32Array[]> {
  const dir = join(EVALS_DIR, '.cache');
  mkdirSync(dir, { recursive: true });
  const keysFile = join(dir, `emb-${EMBEDDING_MODEL.replace(/\W/g, '_')}.json`);
  const binFile = keysFile.replace(/\.json$/, '.bin');
  const cache = new Map<string, Float32Array>();
  if (existsSync(keysFile) && existsSync(binFile)) {
    const keys = JSON.parse(readFileSync(keysFile, 'utf8')) as string[];
    const buf = readFileSync(binFile);
    const all = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
    keys.forEach((k, i) => cache.set(k, all.slice(i * EMBEDDING_DIMS, (i + 1) * EMBEDDING_DIMS)));
  }
  const keys = texts.map(sha);
  const missing = [...new Set(keys.filter((k) => !cache.has(k)))];
  if (missing.length) {
    const textByKey = new Map(keys.map((k, i) => [k, texts[i]!]));
    log(`embedding ${missing.length} new texts (${cache.size} cached)…`);
    const B = 64;
    for (let i = 0; i < missing.length; i += B) {
      const batch = missing.slice(i, i + B);
      const vecs = await embedder.embed(batch.map((k) => textByKey.get(k)!));
      batch.forEach((k, j) => cache.set(k, vecs[j]!));
      if ((i / B) % 5 === 0) log(`  ${Math.min(i + B, missing.length)}/${missing.length}`);
    }
    const ks = [...cache.keys()];
    const out = new Float32Array(ks.length * EMBEDDING_DIMS);
    ks.forEach((k, i) => out.set(cache.get(k)!, i * EMBEDDING_DIMS));
    writeFileSync(keysFile, JSON.stringify(ks));
    writeFileSync(binFile, Buffer.from(out.buffer));
  }
  return keys.map((k) => cache.get(k)!);
}

export interface BuiltIndex {
  index: HybridIndex;
  chunkCount: number;
  /** chunk id -> text, for evidence checks */
  chunkText: Map<string, string>;
}

export async function buildCorpusIndex(
  corpus: CorpusPage[],
  embedder: Embedder,
  HybridIndexCtor: typeof HybridIndex,
): Promise<BuiltIndex> {
  const index = new HybridIndexCtor();
  const all: { id: string; pageId: string; chunkIndex: number; text: string }[] = [];
  for (const p of corpus) {
    index.upsertPage({
      id: p.id,
      url: p.url,
      title: p.title,
      domain: 'en.wikipedia.org',
      visitTimestamps: [0],
      lastSeenAt: 0,
    });
    for (const c of chunkText(p.text))
      all.push({
        id: `${p.id}:${c.chunkIndex}`,
        pageId: p.id,
        chunkIndex: c.chunkIndex,
        text: c.text,
      });
  }
  const vecs = await embedWithCache(
    all.map((c) => c.text),
    embedder,
  );
  index.addChunks(all.map((c, i) => ({ ...c, embedding: vecs[i]! })));
  return { index, chunkCount: all.length, chunkText: new Map(all.map((c) => [c.id, c.text])) };
}
