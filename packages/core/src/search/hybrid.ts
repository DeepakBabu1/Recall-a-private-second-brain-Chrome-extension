import MiniSearch from 'minisearch';
import { queryTerms } from '../text';
import type { SearchFilters, SearchHit, SearchMode } from '../types';
import { reciprocalRankFusion } from './rrf';
import { VectorIndex } from './vector';

export interface IndexedPage {
  id: string;
  url: string;
  title: string;
  domain: string;
  visitTimestamps: number[];
  lastSeenAt: number;
}

export interface IndexedChunk {
  id: string;
  pageId: string;
  chunkIndex: number;
  text: string;
  embedding?: Float32Array;
}

export interface HybridSearchOptions {
  mode?: SearchMode;
  limit?: number;
  filters?: SearchFilters;
  /** Required for 'vector' and 'hybrid'. If missing in hybrid mode, falls back to BM25 only. */
  queryEmbedding?: Float32Array;
  /** Candidates pulled from each retriever before fusion. */
  candidates?: number;
  /** Cap on chunks per page in the final list (diversity). */
  maxPerPage?: number;
  /** RRF constant (default 60). Exposed for ablations. */
  rrfK?: number;
}

/** BM25 (MiniSearch) + brute-force vectors, fused with RRF. Pure; no Chrome APIs. */
export class HybridIndex {
  private pages = new Map<string, IndexedPage>();
  private chunks = new Map<string, IndexedChunk>();
  private chunksByPage = new Map<string, Set<string>>();
  private lexical = HybridIndex.makeLexical();
  private vectors = new VectorIndex();

  private static makeLexical() {
    return new MiniSearch<{ id: string; text: string; title: string; pageId: string }>({
      fields: ['text', 'title'],
      storeFields: ['pageId'],
      idField: 'id',
      searchOptions: { boost: { title: 2 }, combineWith: 'OR' },
    });
  }

  /** Drop everything (used by "delete everything"). */
  clear(): void {
    this.pages.clear();
    this.chunks.clear();
    this.chunksByPage.clear();
    this.lexical = HybridIndex.makeLexical();
    this.vectors = new VectorIndex();
  }

  get chunkCount(): number {
    return this.chunks.size;
  }
  get pageCount(): number {
    return this.pages.size;
  }
  getPage(id: string): IndexedPage | undefined {
    return this.pages.get(id);
  }

  upsertPage(page: IndexedPage): void {
    this.pages.set(page.id, page);
  }

  addChunks(chunks: IndexedChunk[]): void {
    const docs = [];
    for (const c of chunks) {
      const page = this.pages.get(c.pageId);
      if (!page) throw new Error(`addChunks: unknown page ${c.pageId}`);
      if (this.chunks.has(c.id)) this.removeChunk(c.id);
      this.chunks.set(c.id, c);
      let set = this.chunksByPage.get(c.pageId);
      if (!set) this.chunksByPage.set(c.pageId, (set = new Set()));
      set.add(c.id);
      if (c.embedding) this.vectors.add(c.id, c.embedding);
      docs.push({ id: c.id, text: c.text, title: page.title, pageId: c.pageId });
    }
    this.lexical.addAll(docs);
  }

  private removeChunk(id: string): void {
    const c = this.chunks.get(id);
    if (!c) return;
    if (this.lexical.has(id)) this.lexical.discard(id);
    this.vectors.remove(id);
    this.chunks.delete(id);
    this.chunksByPage.get(c.pageId)?.delete(id);
  }

  /** Remove all chunks (but keep page metadata) — used before re-chunking a changed page. */
  clearChunks(pageId: string): void {
    for (const id of [...(this.chunksByPage.get(pageId) ?? [])]) this.removeChunk(id);
    this.chunksByPage.delete(pageId);
  }

  removePage(pageId: string): void {
    this.clearChunks(pageId);
    this.pages.delete(pageId);
  }

  private pageMatches(pageId: string, f?: SearchFilters): boolean {
    const p = this.pages.get(pageId);
    if (!p) return false;
    if (!f) return true;
    if (f.domain) {
      const d = f.domain.toLowerCase().replace(/^www\./, '');
      if (p.domain !== d && !p.domain.endsWith('.' + d)) return false;
    }
    if (f.dateFrom !== undefined || f.dateTo !== undefined) {
      const lo = f.dateFrom ?? -Infinity;
      const hi = f.dateTo ?? Infinity;
      if (!p.visitTimestamps.some((t) => t >= lo && t <= hi)) return false;
    }
    return true;
  }

  search(query: string, opts: HybridSearchOptions = {}): SearchHit[] {
    const mode = opts.mode ?? 'hybrid';
    const limit = opts.limit ?? 10;
    const candidates = opts.candidates ?? 50;
    const accept = (chunkId: string) => {
      const c = this.chunks.get(chunkId);
      return !!c && this.pageMatches(c.pageId, opts.filters);
    };

    let bm25: string[] = [];
    if (mode !== 'vector' && query.trim()) {
      // Natural-language questions are full of stopwords; dropping them and limiting fuzzy/prefix
      // expansion keeps BM25 fast at 10k+ chunks (see docs/DECISIONS.md ADR-010).
      const terms = queryTerms(query);
      const q = terms.length ? terms.join(' ') : query;
      bm25 = this.lexical
        .search(q, {
          prefix: (_t, i, all) => i === all.length - 1,
          fuzzy: (t) => (t.length >= 6 ? 0.15 : false),
          filter: (r) => this.pageMatches(r.pageId as string, opts.filters),
        })
        .slice(0, candidates)
        .map((r) => r.id as string);
    }
    let vec: string[] = [];
    if (mode !== 'bm25' && opts.queryEmbedding) {
      vec = this.vectors.search(opts.queryEmbedding, candidates, accept).map((r) => r.id);
    }

    const bm25Rank = new Map(bm25.map((id, i) => [id, i + 1]));
    const vecRank = new Map(vec.map((id, i) => [id, i + 1]));
    const fused = reciprocalRankFusion(
      mode === 'hybrid' ? [bm25, vec] : [mode === 'bm25' ? bm25 : vec],
      {
        k: opts.rrfK,
      },
    );

    const hits: SearchHit[] = [];
    const perPage = new Map<string, number>();
    for (const { id, score } of fused) {
      const c = this.chunks.get(id);
      const p = c && this.pages.get(c.pageId);
      if (!c || !p) continue;
      const n = perPage.get(c.pageId) ?? 0;
      if (opts.maxPerPage && n >= opts.maxPerPage) continue;
      perPage.set(c.pageId, n + 1);
      hits.push({
        chunkId: c.id,
        pageId: c.pageId,
        chunkIndex: c.chunkIndex,
        text: c.text,
        title: p.title,
        url: p.url,
        domain: p.domain,
        lastSeenAt: p.lastSeenAt,
        score,
        bm25Rank: bm25Rank.get(id),
        vectorRank: vecRank.get(id),
      });
      if (hits.length >= limit) break;
    }
    return hits;
  }
}
