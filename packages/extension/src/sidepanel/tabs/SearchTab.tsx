import { useState } from 'react';
import { makeSnippet } from '@recall/core';
import type { SearchHit, SearchMode } from '@recall/core';
import { searchHistory } from '../agentEnv';

const RANGES = { any: 0, '24 hours': 1, '7 days': 7, '30 days': 30, '90 days': 90 } as const;

function Highlighted({ text, query }: { text: string; query: string }) {
  const s = makeSnippet(text, query);
  const out: React.ReactNode[] = [];
  let at = 0;
  s.ranges.forEach(([a, b], i) => {
    out.push(s.text.slice(at, a), <mark key={i}>{s.text.slice(a, b)}</mark>);
    at = b;
  });
  out.push(s.text.slice(at));
  return <p className="snippet">{out}</p>;
}

export function SearchTab() {
  const [q, setQ] = useState('');
  const [mode, setMode] = useState<SearchMode>('hybrid');
  const [range, setRange] = useState<keyof typeof RANGES>('any');
  const [domain, setDomain] = useState('');
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [meta, setMeta] = useState<{ ms: number; semantic: boolean } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!q.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      const days = RANGES[range];
      const r = await searchHistory(q, {
        mode,
        limit: 15,
        filters: {
          dateFrom: days ? Date.now() - days * 86_400_000 : undefined,
          domain: domain.trim() || undefined,
        },
      });
      setHits(r.hits);
      setMeta({ ms: r.latencyMs, semantic: r.embeddedQuery });
    } catch (e2) {
      setErr((e2 as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section>
      <form onSubmit={run} className="stack">
        <input
          type="search"
          placeholder="Search everything you've read…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          autoFocus
        />
        <div className="row gap">
          <select
            value={mode}
            onChange={(e) => setMode(e.target.value as SearchMode)}
            aria-label="Search mode"
          >
            <option value="hybrid">Hybrid</option>
            <option value="bm25">Keyword</option>
            <option value="vector">Semantic</option>
          </select>
          <select
            value={range}
            onChange={(e) => setRange(e.target.value as keyof typeof RANGES)}
            aria-label="Date range"
          >
            {Object.keys(RANGES).map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
          <input
            placeholder="domain"
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            aria-label="Domain filter"
          />
          <button className="primary" disabled={busy}>
            {busy ? '…' : 'Search'}
          </button>
        </div>
      </form>
      {err && <p className="notice err">{err}</p>}
      {meta && hits && (
        <p className="muted small">
          {hits.length} results in {meta.ms} ms
          {mode !== 'bm25' && !meta.semantic && ' · semantic model unavailable, used keywords only'}
        </p>
      )}
      <ul className="list">
        {hits?.map((h) => (
          <li key={h.chunkId}>
            <a href={h.url} target="_blank" rel="noreferrer" className="title">
              {h.title}
            </a>
            <div className="muted small">
              {h.domain} · {new Date(h.lastSeenAt).toLocaleDateString()}
              {h.bm25Rank && <span className="badge">kw #{h.bm25Rank}</span>}
              {h.vectorRank && <span className="badge">sem #{h.vectorRank}</span>}
            </div>
            <Highlighted text={h.text} query={q} />
          </li>
        ))}
        {hits?.length === 0 && <li className="muted">No results.</li>}
      </ul>
    </section>
  );
}
