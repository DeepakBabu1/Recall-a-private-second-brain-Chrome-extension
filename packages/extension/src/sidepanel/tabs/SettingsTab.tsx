import { useEffect, useState } from 'react';
import { DEFAULT_BLOCKED_DOMAINS, getDomain } from '@recall/core';
import { db } from '../../shared/db';
import { rpc } from '../../shared/messages';
import { saveSettings } from '../../shared/settings';
import type { AppSettings, ProviderId } from '../../shared/settings';
import { useSettings } from '../hooks';

const lines = (s: string) => [
  ...new Set(
    s
      .split(/[\n,]/)
      .map((x) =>
        x
          .trim()
          .toLowerCase()
          .replace(/^www\./, ''),
      )
      .filter(Boolean),
  ),
];

export function SettingsTab() {
  const [loaded] = useSettings();
  const [s, setS] = useState<AppSettings | null>(null);
  const [blocked, setBlocked] = useState('');
  const [allowed, setAllowed] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [showKey, setShowKey] = useState(false);

  useEffect(() => {
    if (loaded && !s) {
      setS(loaded);
      setBlocked(loaded.capture.blockedDomains.join('\n'));
      setAllowed(loaded.capture.allowedDomains.join('\n'));
    }
  }, [loaded, s]);

  if (!s) return <p className="muted">Loading…</p>;

  const persist = async (next: AppSettings, message = 'Saved.') => {
    setS(next);
    await saveSettings(next);
    setNote(message);
  };
  const cap = (patch: Partial<AppSettings['capture']>) =>
    persist({ ...s, capture: { ...s.capture, ...patch } });

  const forgetCurrent = async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const domain = getDomain(tab?.url ?? '');
    if (!domain) return setNote('No website in the active tab.');
    if (!window.confirm(`Delete everything saved from ${domain} and block it from future capture?`))
      return;
    const r = await rpc<{ deleted: number }>({ target: 'background', type: 'forget-site', domain });
    const fresh = (await chrome.storage.local.get('settings')).settings as AppSettings;
    setS(fresh);
    setBlocked(fresh.capture.blockedDomains.join('\n'));
    setNote(`Deleted ${r.deleted} pages from ${domain} and blocked it.`);
  };

  const wipe = async () => {
    if (
      !window.confirm(
        'Delete ALL saved pages, search index and conversations? This cannot be undone.',
      )
    )
      return;
    await rpc({ target: 'background', type: 'delete-everything' });
    setNote('Everything deleted.');
  };

  const download = (data: unknown, name: string) => {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = `${name}-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportAll = async () => {
    const [pages, conversations] = await Promise.all([
      db.pages.toArray(),
      db.conversations.toArray(),
    ]);
    download(
      {
        exportedAt: new Date().toISOString(),
        // The API key is deliberately excluded. Embeddings are derived data and are excluded too.
        settings: { capture: s.capture, llm: { provider: s.llm.provider, model: s.llm.model } },
        pages,
        conversations,
      },
      'recall-export',
    );
    setNote(`Exported ${pages.length} pages.`);
  };

  /** Metadata only: no article text, no questions/answers. Input for the analytics pipeline. */
  const exportMetadata = async () => {
    const pages = await db.pages.toArray();
    download(
      {
        exportedAt: new Date().toISOString(),
        kind: 'metadata-only',
        pages: pages.map((p) => ({
          id: p.id,
          url: p.url,
          title: p.title,
          domain: p.domain,
          firstSeenAt: p.firstSeenAt,
          lastSeenAt: p.lastSeenAt,
          visitTimestamps: p.visitTimestamps,
          wordCount: p.wordCount,
        })),
      },
      'recall-metadata',
    );
    setNote(`Exported metadata for ${pages.length} pages (no text).`);
  };

  return (
    <section className="stack">
      {note && (
        <p className="notice ok" role="status">
          {note}
        </p>
      )}

      <h2>Capture</h2>
      <label className="check">
        <input
          type="checkbox"
          checked={s.capture.autoCapture}
          onChange={(e) => cap({ autoCapture: e.target.checked })}
        />{' '}
        Auto-capture pages I read
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={s.capture.paused}
          onChange={(e) => cap({ paused: e.target.checked })}
        />{' '}
        Pause auto-capture
      </label>
      <label>
        Minimum time on page (seconds)
        <input
          type="number"
          min={5}
          max={600}
          value={s.capture.minDwellSeconds}
          onChange={(e) => cap({ minDwellSeconds: Math.max(5, Number(e.target.value) || 20) })}
        />
      </label>
      <label>
        Minimum article length (words)
        <input
          type="number"
          min={50}
          max={5000}
          value={s.capture.minWordCount}
          onChange={(e) => cap({ minWordCount: Math.max(50, Number(e.target.value) || 150) })}
        />
      </label>
      <p className="muted small">
        Never captured, regardless of settings: incognito tabs, chrome:// and other non-web pages,
        and sensitive hosts (banking, login, health portals).
      </p>

      <h2>Blocked sites</h2>
      <textarea
        rows={6}
        value={blocked}
        onChange={(e) => setBlocked(e.target.value)}
        aria-label="Blocked domains, one per line"
      />
      <div className="row gap">
        <button onClick={() => cap({ blockedDomains: lines(blocked) })}>Save blocklist</button>
        <button
          onClick={() => {
            setBlocked(DEFAULT_BLOCKED_DOMAINS.join('\n'));
          }}
        >
          Reset to defaults
        </button>
      </div>

      <label className="check">
        <input
          type="checkbox"
          checked={s.capture.allowlistMode}
          onChange={(e) => cap({ allowlistMode: e.target.checked })}
        />{' '}
        Allowlist mode: only capture the sites below
      </label>
      <textarea
        rows={3}
        value={allowed}
        placeholder="example.com"
        onChange={(e) => setAllowed(e.target.value)}
        aria-label="Allowed domains, one per line"
      />
      <button onClick={() => cap({ allowedDomains: lines(allowed) })}>Save allowlist</button>

      <h2>Your data</h2>
      <div className="row gap wrap">
        <button onClick={forgetCurrent}>Forget this site</button>
        <button onClick={exportAll}>Export JSON</button>
        <button onClick={exportMetadata}>Export metadata only</button>
        <button
          onClick={() =>
            rpc({ target: 'background', type: 'reindex-all' }).then(() =>
              setNote('Re-indexing queued.'),
            )
          }
        >
          Re-index all
        </button>
        <button className="danger" onClick={wipe}>
          Delete everything
        </button>
      </div>

      <h2>Language model</h2>
      <p className="muted small">
        Only the passages retrieved for your question are sent to this provider — never your full
        history. The key stays in this browser.
      </p>
      <label>
        Provider
        <select
          value={s.llm.provider}
          onChange={(e) =>
            persist({
              ...s,
              llm: {
                ...s.llm,
                provider: e.target.value as ProviderId,
                model:
                  e.target.value === 'groq'
                    ? 'openai/gpt-oss-120b'
                    : e.target.value === 'openai'
                      ? 'gpt-4o-mini'
                      : s.llm.model,
              },
            })
          }
        >
          <option value="groq">Groq</option>
          <option value="openai">OpenAI</option>
          <option value="custom">Custom (OpenAI-compatible URL)</option>
        </select>
      </label>
      {s.llm.provider === 'custom' && (
        <label>
          Base URL
          <input
            placeholder="http://localhost:11434/v1"
            value={s.llm.baseUrl}
            onChange={(e) => setS({ ...s, llm: { ...s.llm, baseUrl: e.target.value } })}
            onBlur={() => persist(s)}
          />
        </label>
      )}
      <label>
        Model
        <input
          value={s.llm.model}
          onChange={(e) => setS({ ...s, llm: { ...s.llm, model: e.target.value } })}
          onBlur={() => persist(s)}
        />
      </label>
      <label>
        API key
        <div className="row gap">
          <input
            type={showKey ? 'text' : 'password'}
            autoComplete="off"
            value={s.llm.apiKey}
            onChange={(e) => setS({ ...s, llm: { ...s.llm, apiKey: e.target.value } })}
            onBlur={() => persist(s, 'Key saved locally.')}
          />
          <button type="button" onClick={() => setShowKey(!showKey)}>
            {showKey ? 'Hide' : 'Show'}
          </button>
        </div>
      </label>
    </section>
  );
}
