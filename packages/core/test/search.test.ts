import { describe, expect, it } from 'vitest';
import { HybridIndex, VectorIndex, makeSnippet, reciprocalRankFusion } from '../src';

describe('reciprocalRankFusion', () => {
  it('rewards documents present in several lists', () => {
    const r = reciprocalRankFusion([
      ['a', 'b', 'c'],
      ['c', 'a', 'd'],
    ]);
    expect(r.map((x) => x.id).slice(0, 2)).toEqual(['a', 'c']);
    expect(r.find((x) => x.id === 'a')!.score).toBeCloseTo(1 / 61 + 1 / 62, 10);
  });
  it('handles empty lists and duplicate ids in a list', () => {
    expect(reciprocalRankFusion([[], []])).toEqual([]);
    expect(reciprocalRankFusion([['a', 'a']])[0]!.score).toBeCloseTo(1 / 61, 10);
  });
  it('supports weights', () => {
    const r = reciprocalRankFusion([['a'], ['b']], { weights: [1, 3] });
    expect(r[0]!.id).toBe('b');
  });
});

describe('VectorIndex', () => {
  it('returns nearest neighbours by cosine and honours the filter', () => {
    const v = new VectorIndex();
    v.add('x', Float32Array.of(1, 0, 0));
    v.add('y', Float32Array.of(0.9, 0.1, 0));
    v.add('z', Float32Array.of(0, 1, 0));
    expect(v.search(Float32Array.of(2, 0, 0), 2).map((r) => r.id)).toEqual(['x', 'y']);
    expect(v.search(Float32Array.of(1, 0, 0), 2, (id) => id !== 'x').map((r) => r.id)).toEqual([
      'y',
      'z',
    ]);
    v.remove('x');
    expect(v.size).toBe(2);
  });
});

function build() {
  const idx = new HybridIndex();
  const day = 86_400_000;
  idx.upsertPage({
    id: 'p1',
    url: 'https://kafka.io/eos',
    title: 'Kafka exactly-once',
    domain: 'kafka.io',
    visitTimestamps: [10 * day],
    lastSeenAt: 10 * day,
  });
  idx.upsertPage({
    id: 'p2',
    url: 'https://blog.dev/delta',
    title: 'Delta Lake vs Iceberg',
    domain: 'blog.dev',
    visitTimestamps: [40 * day],
    lastSeenAt: 40 * day,
  });
  idx.addChunks([
    {
      id: 'c1',
      pageId: 'p1',
      chunkIndex: 0,
      text: 'Kafka transactions give exactly-once semantics for producers',
      embedding: Float32Array.of(1, 0),
    },
    {
      id: 'c2',
      pageId: 'p2',
      chunkIndex: 0,
      text: 'Iceberg and Delta Lake are table formats with snapshots',
      embedding: Float32Array.of(0, 1),
    },
    {
      id: 'c3',
      pageId: 'p2',
      chunkIndex: 1,
      text: 'Compaction rewrites small files in lakehouse tables',
      embedding: Float32Array.of(0.1, 0.9),
    },
  ]);
  return { idx, day };
}

describe('HybridIndex', () => {
  it('bm25 finds keyword matches', () => {
    const { idx } = build();
    expect(idx.search('exactly-once', { mode: 'bm25' })[0]!.chunkId).toBe('c1');
  });
  it('vector mode ranks by embedding', () => {
    const { idx } = build();
    expect(
      idx.search('x', { mode: 'vector', queryEmbedding: Float32Array.of(0, 1) })[0]!.chunkId,
    ).toBe('c2');
  });
  it('hybrid fuses both and reports per-retriever ranks', () => {
    const { idx } = build();
    const hits = idx.search('Iceberg', { queryEmbedding: Float32Array.of(0.2, 0.8) });
    expect(hits[0]!.chunkId).toBe('c2');
    expect(hits[0]!.bm25Rank).toBe(1);
    expect(hits[0]!.vectorRank).toBeDefined();
  });
  it('hybrid falls back to bm25 without an embedding', () => {
    const { idx } = build();
    expect(idx.search('kafka').length).toBeGreaterThan(0);
  });
  it('filters by date range and domain (any visit counts)', () => {
    const { idx, day } = build();
    const q = { queryEmbedding: Float32Array.of(0.5, 0.5) };
    expect(
      new Set(
        idx.search('tables kafka', { ...q, filters: { dateFrom: 30 * day } }).map((h) => h.pageId),
      ),
    ).toEqual(new Set(['p2']));
    expect(
      new Set(
        idx.search('tables kafka', { ...q, filters: { dateTo: 20 * day } }).map((h) => h.pageId),
      ),
    ).toEqual(new Set(['p1']));
    expect(
      idx
        .search('tables', { ...q, filters: { domain: 'www.blog.dev' } })
        .every((h) => h.domain === 'blog.dev'),
    ).toBe(true);
    expect(idx.search('tables', { ...q, filters: { domain: 'nope.com' } })).toEqual([]);
  });
  it('maxPerPage limits chunks from one page', () => {
    const { idx } = build();
    const hits = idx.search('lakehouse tables snapshots', {
      maxPerPage: 1,
      queryEmbedding: Float32Array.of(0, 1),
    });
    expect(hits.filter((h) => h.pageId === 'p2')).toHaveLength(1);
  });
  it('removing a page removes it from both indexes', () => {
    const { idx } = build();
    idx.removePage('p2');
    expect(idx.chunkCount).toBe(1);
    expect(
      idx
        .search('Iceberg', { queryEmbedding: Float32Array.of(0, 1) })
        .every((h) => h.pageId !== 'p2'),
    ).toBe(true);
  });
  it('re-adding a chunk id replaces it (re-index)', () => {
    const { idx } = build();
    idx.addChunks([
      {
        id: 'c1',
        pageId: 'p1',
        chunkIndex: 0,
        text: 'completely different words about flink',
        embedding: Float32Array.of(1, 0),
      },
    ]);
    expect(idx.search('flink', { mode: 'bm25' })[0]!.chunkId).toBe('c1');
    expect(idx.search('transactions', { mode: 'bm25' })).toEqual([]);
  });
});

describe('makeSnippet', () => {
  it('centres on the first match and returns merged highlight ranges', () => {
    const text = 'x '.repeat(200) + 'Kafka exactly-once delivery works ' + 'y '.repeat(200);
    const s = makeSnippet(text, 'kafka exactly-once');
    expect(s.text.toLowerCase()).toContain('kafka');
    expect(s.ranges.length).toBeGreaterThan(0);
    for (const [a, b] of s.ranges)
      expect(['kafka', 'exactly-once']).toContain(s.text.slice(a, b).toLowerCase());
  });
});
