import { useRef, useState } from 'react';
import { LLMError, runAgent, weeklyDigestQuestion } from '@recall/core';
import type { AgentStep, Citation, Conversation, ConversationTurn } from '@recall/core';
import { db } from '../../shared/db';
import { getSettings } from '../../shared/settings';
import { createAgentEnv, createProvider } from '../agentEnv';
import { useRefresh } from '../hooks';

function Answer({ text, citations }: { text: string; citations?: Citation[] }) {
  const byN = new Map((citations ?? []).map((c) => [c.n, c]));
  const parts = text.split(/(\[\d{1,3}\])/g);
  return (
    <p className="answer">
      {parts.map((p, i) => {
        const m = /^\[(\d+)\]$/.exec(p);
        const c = m ? byN.get(Number(m[1])) : undefined;
        return c ? (
          <a key={i} className="cite" href={c.url} target="_blank" rel="noreferrer" title={c.title}>
            [{c.n}]
          </a>
        ) : (
          <span key={i}>{p}</span>
        );
      })}
    </p>
  );
}

function Trace({ steps, live }: { steps: AgentStep[]; live?: boolean }) {
  if (!steps.length && !live) return null;
  return (
    <details className="trace" open={live}>
      <summary>
        {live
          ? 'Working…'
          : `Agent trace (${steps.filter((s) => s.kind === 'tool_call').length} tool calls)`}
      </summary>
      <ol>
        {steps.map((s, i) => (
          <li key={i} className={s.kind}>
            {s.kind === 'tool_call' && (
              <>
                <b>{s.tool}</b> <code>{JSON.stringify(s.args)}</code>
                {s.reason && <div className="muted small">{s.reason}</div>}
              </>
            )}
            {s.kind === 'tool_result' && <span className="muted">↳ {s.summary}</span>}
            {s.kind === 'error' && (
              <span className="err">
                ⚠ {s.tool ? `${s.tool}: ` : ''}
                {s.summary}
              </span>
            )}
            {s.kind === 'final' && <span className="muted">✓ {s.summary}</span>}
          </li>
        ))}
        {live && <li className="muted">…</li>}
      </ol>
    </details>
  );
}

export function AskTab() {
  const [convs, setConvs] = useState<Conversation[]>([]);
  const [current, setCurrent] = useState<Conversation | null>(null);
  const [input, setInput] = useState('');
  const [running, setRunning] = useState(false);
  const [live, setLive] = useState<AgentStep[]>([]);
  const [pendingQ, setPendingQ] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  useRefresh(async () => {
    const all = await db.conversations.orderBy('updatedAt').reverse().toArray();
    setConvs(all);
    setCurrent((c) => (c ? (all.find((x) => x.id === c.id) ?? null) : null));
  });

  const ask = async (question: string, label?: string) => {
    if (!question.trim() || running) return;
    setError(null);
    setRunning(true);
    setLive([]);
    setPendingQ(label ?? question);
    abort.current = new AbortController();
    try {
      const settings = await getSettings();
      const provider = createProvider(settings.llm);
      const result = await runAgent({
        provider,
        env: createAgentEnv(),
        question,
        history: current?.turns.map((t) => ({ role: t.role, content: t.content })) ?? [],
        maxToolCalls: 6,
        signal: abort.current.signal,
        onStep: (s) => setLive((l) => [...l, s]),
      });
      const now = Date.now();
      const turns: ConversationTurn[] = [
        { role: 'user', content: label ?? question, at: now },
        {
          role: 'assistant',
          content: result.text,
          citations: result.citations,
          trace: result.trace,
          at: now,
        },
      ];
      const conv: Conversation = current
        ? { ...current, updatedAt: now, turns: [...current.turns, ...turns] }
        : {
            id: crypto.randomUUID(),
            title: (label ?? question).slice(0, 60),
            createdAt: now,
            updatedAt: now,
            turns,
          };
      await db.conversations.put(conv);
      setCurrent(conv);
      setConvs((cs) => [conv, ...cs.filter((c) => c.id !== conv.id)]);
      setInput('');
    } catch (e) {
      setError(
        e instanceof LLMError && e.kind === 'aborted'
          ? 'Stopped.'
          : e instanceof Error
            ? e.message
            : 'Something went wrong.',
      );
    } finally {
      setRunning(false);
      setPendingQ(null);
      abort.current = null;
    }
  };

  const removeConv = async () => {
    if (!current) return;
    await db.conversations.delete(current.id);
    setCurrent(null);
    setConvs((cs) => cs.filter((c) => c.id !== current.id));
  };

  return (
    <section>
      <div className="row gap">
        <select
          value={current?.id ?? ''}
          onChange={(e) => setCurrent(convs.find((c) => c.id === e.target.value) ?? null)}
          aria-label="Conversation"
        >
          <option value="">New conversation</option>
          {convs.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
        </select>
        {current && (
          <button
            className="icon"
            title="Delete this conversation"
            aria-label="Delete conversation"
            onClick={removeConv}
          >
            ✕
          </button>
        )}
      </div>

      <div className="chat">
        {!current && !running && (
          <p className="muted">
            Ask about anything you've read, e.g. “What did I read about Kafka exactly-once last
            month?” or “Compare what two articles said about Delta Lake vs Iceberg.”
          </p>
        )}
        {current?.turns.map((t, i) =>
          t.role === 'user' ? (
            <div key={i} className="bubble user">
              {t.content}
            </div>
          ) : (
            <div key={i} className="bubble bot">
              <Answer text={t.content} citations={t.citations} />
              {t.citations && t.citations.length > 0 && (
                <ol className="sources">
                  {t.citations.map((c) => (
                    <li key={c.n}>
                      <a href={c.url} target="_blank" rel="noreferrer">
                        [{c.n}] {c.title}
                      </a>
                    </li>
                  ))}
                </ol>
              )}
              <Trace steps={t.trace ?? []} />
            </div>
          ),
        )}
        {running && (
          <>
            <div className="bubble user">{pendingQ}</div>
            <div className="bubble bot">
              <Trace steps={live} live />
            </div>
          </>
        )}
        {error && <p className="notice err">{error}</p>}
      </div>

      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          void ask(input);
        }}
      >
        <textarea
          rows={2}
          value={input}
          placeholder="Ask your history…"
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void ask(input);
            }
          }}
          disabled={running}
        />
        <div className="row gap">
          {running ? (
            <button type="button" onClick={() => abort.current?.abort()}>
              Stop
            </button>
          ) : (
            <>
              <button className="primary" disabled={!input.trim()}>
                Ask
              </button>
              <button
                type="button"
                onClick={() => void ask(weeklyDigestQuestion(Date.now()), 'Weekly digest')}
              >
                Weekly digest
              </button>
            </>
          )}
        </div>
      </form>
    </section>
  );
}
