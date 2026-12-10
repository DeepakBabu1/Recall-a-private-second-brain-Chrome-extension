import { useState } from 'react';
import type { Page } from '@recall/core';
import { db } from '../../shared/db';
import { rpc } from '../../shared/messages';
import type { ExtractedPage, IndexStatus, SaveResult } from '../../shared/messages';
import { useRefresh } from '../hooks';

const fmt = (t: number) =>
  new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

export function LibraryTab() {
  const [pages, setPages] = useState<Page[]>([]);
  const [filter, setFilter] = useState('');
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [status, setStatus] = useState<IndexStatus | null>(null);
  const [busy, setBusy] = useState(false);

  useRefresh(async () => {
    setPages(await db.pages.orderBy('lastSeenAt').reverse().toArray());
    rpc<IndexStatus>({ target: 'background', type: 'index-status' })
      .then(setStatus)
      .catch(() => setStatus(null));
  });

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await rpc<SaveResult>({ target: 'background', type: 'save-active-tab' });
      setMsg(
        r.ok
          ? {
              kind: 'ok',
              text:
                r.action === 'revisit'
                  ? `Already saved — recorded another visit: ${r.title}`
                  : `${r.action === 'updated' ? 'Updated' : 'Saved'}: ${r.title}`,
            }
          : { kind: 'err', text: r.error },
      );
    } catch (e) {
      setMsg({ kind: 'err', text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const loadDemo = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(chrome.runtime.getURL('demo-pages.json'));
      const pages = (await res.json()) as ExtractedPage[];
      const r = await rpc<{ added: number }>({ target: 'background', type: 'seed-demo', pages });
      setMsg({
        kind: 'ok',
        text: `Loaded ${r.added} sample articles. They are being indexed locally now.`,
      });
    } catch (e) {
      setMsg({ kind: 'err', text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (p: Page) => {
    await rpc({ target: 'background', type: 'delete-page', pageId: p.id });
  };

  const shown = pages.filter((p) => {
    const q = filter.trim().toLowerCase();
    return !q || p.title.toLowerCase().includes(q) || p.domain.includes(q);
  });

  return (
    <section>
      <button className="primary wide" onClick={save} disabled={busy}>
        {busy ? 'Saving…' : 'Save this page'}
      </button>
      <button className="wide" onClick={loadDemo} disabled={busy}>
        Load demo data (19 sample articles)
      </button>
      {msg && <p className={msg.kind === 'ok' ? 'notice ok' : 'notice err'}>{msg.text}</p>}
      <p className="muted small">
        {pages.length} pages
        {status && (
          <>
            {' '}
            · {status.chunks} chunks indexed{status.queued > 0 && <> · {status.queued} queued</>}
            {status.failed > 0 && <> · {status.failed} failed</>}
          </>
        )}
        {status?.modelState === 'loading' &&
          ' · loading embedding model (first run downloads ~23 MB)…'}
        {status?.modelState === 'error' && ` · embedding model error: ${status.modelError}`}
      </p>
      <input
        type="search"
        placeholder="Filter by title or domain"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      <ul className="list">
        {shown.map((p) => (
          <li key={p.id}>
            <div className="row">
              <a href={p.url} target="_blank" rel="noreferrer" className="title">
                {p.title}
              </a>
              <button
                className="icon"
                title="Delete this page and its index entries"
                aria-label={`Delete ${p.title}`}
                onClick={() => remove(p)}
              >
                ✕
              </button>
            </div>
            <div className="muted small">
              {p.domain} · {fmt(p.lastSeenAt)} · {p.visitTimestamps.length} visit
              {p.visitTimestamps.length === 1 ? '' : 's'} · {p.wordCount} words
              {p.status !== 'indexed' && <span className={`badge ${p.status}`}>{p.status}</span>}
            </div>
          </li>
        ))}
        {shown.length === 0 && (
          <li className="muted">
            {pages.length
              ? 'No matches.'
              : 'Nothing saved yet. Open an article and press “Save this page”, or enable auto-capture in Settings.'}
          </li>
        )}
      </ul>
    </section>
  );
}
