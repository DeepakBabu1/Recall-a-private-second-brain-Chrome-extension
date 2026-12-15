import { describe, expect, it } from 'vitest';
import {
  LLMError,
  OpenAICompatibleProvider,
  answerQuestion,
  compactToolContext,
  computeReadingStats,
  siteFilterMatches,
  normalizeCitationMarks,
  parseCitations,
  runAgent,
} from '../src';
import type { AgentEnv, ChatMessage, ChatResponse, LLMProvider, SearchHit } from '../src';

const hit = (pageId: string, title: string, text: string): SearchHit => ({
  chunkId: pageId + '-0',
  pageId,
  chunkIndex: 0,
  text,
  title,
  url: `https://x.com/${pageId}`,
  domain: 'x.com',
  lastSeenAt: Date.UTC(2026, 0, 5),
  score: 1,
});

function env(over: Partial<AgentEnv> = {}): AgentEnv {
  return {
    search: async () => [hit('p1', 'Kafka EOS', 'Kafka supports exactly-once via transactions.')],
    getPage: async (id) =>
      id === 'p1'
        ? { id, title: 'Kafka EOS', url: 'https://x.com/p1', text: 'full text', lastSeenAt: 0 }
        : undefined,
    listTabs: async () => [{ tabId: 1, title: 'Tab', url: 'https://t.com' }],
    readTab: async () => null,
    pagesInRange: async () => [
      { id: 'p1', title: 'Kafka EOS', domain: 'x.com', url: 'https://x.com/p1', lastSeenAt: 0 },
    ],
    ...over,
  };
}

/** Scripted LLM: returns the queued responses in order and records what it was sent. */
function scripted(responses: (ChatResponse | Error)[]) {
  const calls: { messages: ChatMessage[]; hadTools: boolean }[] = [];
  const provider: LLMProvider = {
    name: 'mock',
    async chat(messages, opts) {
      calls.push({ messages: [...messages], hadTools: !!opts?.tools?.length });
      const r = responses.shift();
      if (!r) throw new Error('script exhausted');
      if (r instanceof Error) throw r;
      return r;
    },
  };
  return { provider, calls };
}
const call = (name: string, args: object, id = 'c' + Math.random()): ChatResponse => ({
  content: null,
  toolCalls: [{ id, name, arguments: JSON.stringify(args) }],
});
const say = (content: string): ChatResponse => ({ content, toolCalls: [] });

describe('runAgent', () => {
  it('searches, then answers with a valid citation and a visible trace', async () => {
    const { provider } = scripted([
      call('search_history', { query: 'kafka', reason: 'find kafka notes' }),
      say('Kafka supports exactly-once with transactions [1].'),
    ]);
    const steps: string[] = [];
    const r = await runAgent({
      provider,
      env: env(),
      question: 'q',
      onStep: (s) => steps.push(s.kind),
    });
    expect(r.notFound).toBe(false);
    expect(r.citations).toEqual([
      { n: 1, pageId: 'p1', url: 'https://x.com/p1', title: 'Kafka EOS' },
    ]);
    expect(steps).toEqual(['tool_call', 'tool_result', 'final']);
    expect(r.trace[0]).toMatchObject({
      tool: 'search_history',
      reason: 'find kafka notes',
      args: { query: 'kafka' },
    });
    expect(r.toolCallsUsed).toBe(1);
  });

  it('turns an uncited answer into an honest not-found', async () => {
    const { provider } = scripted([say('Kafka is great.')]);
    const r = await runAgent({ provider, env: env(), question: 'q' });
    expect(r.notFound).toBe(true);
    expect(r.citations).toEqual([]);
  });

  it('asks once for citations when a grounded answer forgot them', async () => {
    const { provider, calls } = scripted([
      call('search_history', { query: 'kafka' }),
      say('Kafka supports exactly-once delivery.'),
      say('Kafka supports exactly-once delivery [1].'),
    ]);
    const r = await runAgent({ provider, env: env(), question: 'q' });
    expect(r.notFound).toBe(false);
    expect(r.citations.map((c) => c.n)).toEqual([1]);
    expect(calls).toHaveLength(3);
    expect(calls[2]!.hadTools).toBe(false);
  });

  it('still refuses when the repair attempt is also uncited', async () => {
    const { provider } = scripted([
      call('search_history', { query: 'kafka' }),
      say('Kafka supports exactly-once delivery.'),
      say('Still no marks.'),
    ]);
    const r = await runAgent({ provider, env: env(), question: 'q' });
    expect(r.notFound).toBe(true);
    expect(r.citations).toEqual([]);
  });

  it('honours the NOT_FOUND token', async () => {
    const { provider } = scripted([call('search_history', { query: 'x' }), say('NOT_FOUND')]);
    expect(
      (await runAgent({ provider, env: env({ search: async () => [] }), question: 'q' })).notFound,
    ).toBe(true);
  });

  it('ignores hallucinated citation numbers', async () => {
    const { provider } = scripted([
      call('search_history', { query: 'k' }),
      say('Fact [1] and invented [9].'),
    ]);
    const r = await runAgent({ provider, env: env(), question: 'q' });
    expect(r.citations.map((c) => c.n)).toEqual([1]);
  });

  it('caps tool calls and forces a final answer (never loops forever)', async () => {
    const forever = Array.from({ length: 20 }, () => call('search_history', { query: 'again' }));
    const { provider, calls } = scripted([...forever.slice(0, 5), say('Done [1].')]);
    const r = await runAgent({ provider, env: env(), question: 'q', maxToolCalls: 2 });
    expect(r.toolCallsUsed).toBe(2);
    expect(r.budgetExhausted).toBe(true);
    expect(calls.length).toBeLessThanOrEqual(6);
    expect(calls.at(-1)!.hadTools).toBe(false);
  });

  it('reports tool errors to the model instead of crashing', async () => {
    const { provider, calls } = scripted([
      call('read_page', { pageId: 'missing' }),
      call('search_history', { query: 'k' }),
      say('Recovered [1].'),
    ]);
    const r = await runAgent({ provider, env: env(), question: 'q' });
    expect(r.notFound).toBe(false);
    expect(r.trace.some((s) => s.kind === 'error' && s.summary?.includes('No saved page'))).toBe(
      true,
    );
    expect(JSON.stringify(calls[1]!.messages)).toContain('ERROR: No saved page');
  });

  it('survives unknown tools, bad JSON arguments and throwing environments', async () => {
    const bad: ChatResponse = {
      content: null,
      toolCalls: [
        { id: 'a', name: 'search_history', arguments: '{not json' },
        { id: 'b', name: 'nope', arguments: '{}' },
      ],
    };
    const { provider } = scripted([bad, call('search_history', { query: 'k' }), say('ok [1]')]);
    const r = await runAgent({
      provider,
      env: env({
        search: async (q) => {
          if (!q) throw new Error('boom');
          return [hit('p1', 'T', 'x')];
        },
      }),
      question: 'q',
    });
    expect(r.trace.filter((s) => s.kind === 'error').length).toBe(2);
    expect(r.notFound).toBe(false);
  });

  it('read_open_tab respects a denial', async () => {
    const { provider, calls } = scripted([call('read_open_tab', { tabId: 1 }), say('NOT_FOUND')]);
    await runAgent({ provider, env: env(), question: 'q' });
    expect(JSON.stringify(calls[1]!.messages)).toContain('denied');
  });

  it('supports multi-step comparison with stable citation numbers', async () => {
    const e = env({
      search: async (q) => [
        q.includes('iceberg')
          ? hit('p2', 'Iceberg', 'Iceberg text')
          : hit('p1', 'Delta', 'Delta text'),
      ],
    });
    const { provider } = scripted([
      call('search_history', { query: 'delta' }),
      call('search_history', { query: 'iceberg' }),
      say('Delta says A [1]; Iceberg says B [2].'),
    ]);
    const r = await runAgent({ provider, env: e, question: 'compare' });
    expect(r.citations.map((c) => c.pageId)).toEqual(['p1', 'p2']);
  });

  it('propagates LLM errors after recording them', async () => {
    const { provider } = scripted([new LLMError('rate_limit', 'Rate limit reached.')]);
    const steps: string[] = [];
    await expect(
      runAgent({ provider, env: env(), question: 'q', onStep: (s) => steps.push(s.kind) }),
    ).rejects.toThrow('Rate limit');
    expect(steps).toEqual(['error']);
  });

  it('strips old citation marks from history and respects toolFilter', async () => {
    const { provider, calls } = scripted([say('NOT_FOUND')]);
    await runAgent({
      provider,
      env: env(),
      question: 'q2',
      history: [{ role: 'assistant', content: 'Earlier claim [3].' }],
      toolFilter: (n) => n !== 'read_open_tab',
    });
    expect(JSON.stringify(calls[0]!.messages)).not.toContain('[3]');
  });
});

describe('answerQuestion (single-shot RAG)', () => {
  it('answers with citations built from retrieved hits only', async () => {
    const { provider, calls } = scripted([say('Exactly-once uses transactions [1].')]);
    const a = await answerQuestion(
      'q',
      async () => [hit('p1', 'Kafka', 'txn text'), hit('p1', 'Kafka', 'more')],
      provider,
    );
    expect(a.notFound).toBe(false);
    expect(a.sources).toHaveLength(1);
    expect(JSON.stringify(calls[0]!.messages)).toContain('txn text');
  });
  it('asks once for citations when the first answer has none', async () => {
    const { provider, calls } = scripted([
      say('Uses transactions.'),
      say('Uses transactions [1].'),
    ]);
    const a = await answerQuestion('q', async () => [hit('p1', 'Kafka', 'txn text')], provider);
    expect(a.notFound).toBe(false);
    expect(a.citations).toHaveLength(1);
    expect(calls).toHaveLength(2);
  });
  it('does not retry when the model says NOT_FOUND, and refuses if the retry is uncited', async () => {
    const one = scripted([say('NOT_FOUND')]);
    expect(
      (await answerQuestion('q', async () => [hit('p1', 'K', 't')], one.provider)).notFound,
    ).toBe(true);
    expect(one.calls).toHaveLength(1);
    const two = scripted([say('No marks.'), say('Still none.')]);
    expect(
      (await answerQuestion('q', async () => [hit('p1', 'K', 't')], two.provider)).notFound,
    ).toBe(true);
  });
  it('does not call the LLM when nothing is retrieved', async () => {
    const { provider, calls } = scripted([]);
    const a = await answerQuestion('q', async () => [], provider);
    expect(a.notFound).toBe(true);
    expect(calls).toHaveLength(0);
  });
});

describe('helpers', () => {
  it('parseCitations flags invalid numbers', () => {
    const r = parseCitations('a [1] b [2][1] c [7]', [
      { n: 1, pageId: 'a', url: 'u', title: 't' },
      { n: 2, pageId: 'b', url: 'u2', title: 't2' },
    ]);
    expect(r.citations.map((c) => c.n)).toEqual([1, 2]);
    expect(r.invalid).toEqual([7]);
  });
  it('computeReadingStats counts domains and recurring title terms', () => {
    const s = computeReadingStats([
      { title: 'Kafka streams guide', domain: 'a.com' },
      { title: 'Kafka exactly-once', domain: 'a.com' },
      { title: 'Iceberg basics', domain: 'b.com' },
    ]);
    expect(s.topDomains[0]).toEqual({ domain: 'a.com', count: 2 });
    expect(s.topTerms[0]).toEqual({ term: 'kafka', count: 2 });
  });
});

describe('OpenAICompatibleProvider', () => {
  const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  const base = {
    name: 'groq',
    baseUrl: 'https://api.test/v1',
    model: 'm',
    apiKey: 'SECRET',
    sleep: async () => {},
  };

  it('parses content and tool calls and sends tools', async () => {
    let sent: { tools?: unknown[] } = {};
    const p = new OpenAICompatibleProvider({
      ...base,
      fetchImpl: (async (_u: string, init: RequestInit) => {
        sent = JSON.parse(init.body as string);
        return ok({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  { id: 't1', function: { name: 'search_history', arguments: '{"query":"a"}' } },
                ],
              },
            },
          ],
        });
      }) as unknown as typeof fetch,
    });
    const r = await p.chat([{ role: 'user', content: 'hi' }], {
      tools: [{ name: 'search_history', description: 'd', parameters: {} }],
    });
    expect(r.toolCalls[0]).toEqual({
      id: 't1',
      name: 'search_history',
      arguments: '{"query":"a"}',
    });
    expect(sent.tools).toHaveLength(1);
  });

  it('retries 429 then succeeds', async () => {
    let n = 0;
    const p = new OpenAICompatibleProvider({
      ...base,
      fetchImpl: (async () =>
        ++n < 3
          ? new Response('{}', { status: 429 })
          : ok({ choices: [{ message: { content: 'hi' } }] })) as unknown as typeof fetch,
    });
    expect((await p.chat([{ role: 'user', content: 'x' }])).content).toBe('hi');
    expect(n).toBe(3);
  });

  it('maps 401 to an auth error without leaking the key', async () => {
    const p = new OpenAICompatibleProvider({
      ...base,
      fetchImpl: (async () =>
        new Response('{"error":{"message":"bad"}}', { status: 401 })) as unknown as typeof fetch,
    });
    const err = (await p.chat([{ role: 'user', content: 'x' }]).then(
      () => new Error('should have thrown'),
      (e: unknown) => e,
    )) as LLMError;
    expect(err.kind).toBe('auth');
    expect(String(err.message)).not.toContain('SECRET');
  });

  it('gives up after maxRetries on network failure', async () => {
    const p = new OpenAICompatibleProvider({
      ...base,
      maxRetries: 1,
      fetchImpl: (async () => {
        throw new TypeError('offline');
      }) as unknown as typeof fetch,
    });
    await expect(p.chat([{ role: 'user', content: 'x' }])).rejects.toMatchObject({
      kind: 'network',
    });
  });
});

describe('compactToolContext', () => {
  it('shrinks the oldest tool results to citation headers once over budget', () => {
    const big = (n: number) =>
      `[${n}] "Title ${n}" — x.com, read 2026-01-01 (pageId: p${n})\n${'body '.repeat(400)}`;
    const msgs: ChatMessage[] = [
      { role: 'user', content: 'q' },
      { role: 'tool', toolCallId: 'a', content: big(1) },
      { role: 'tool', toolCallId: 'b', content: big(2) },
    ];
    compactToolContext(msgs, 2500);
    expect(msgs[1]!.content).toContain('[1] "Title 1"');
    expect(msgs[1]!.content).not.toContain('body body');
    expect(msgs[2]!.content).toContain('body body'); // newest kept while under budget
  });
  it('leaves small contexts untouched', () => {
    const msgs: ChatMessage[] = [{ role: 'tool', toolCallId: 'a', content: 'short' }];
    compactToolContext(msgs);
    expect(msgs[0]!.content).toBe('short');
  });
});

describe('normalizeCitationMarks', () => {
  it('rewrites provider-specific citation styles to [n]', () => {
    expect(normalizeCitationMarks('A【1†L1-L4】 and B【4†L2】.')).toBe('A[1] and B[4].');
    expect(normalizeCitationMarks('C [1, 4] D')).toBe('C [1][4] D');
    expect(normalizeCitationMarks('plain [2] stays')).toBe('plain [2] stays');
  });
  it('lets an answer in the 【n†…】 style count as cited', async () => {
    const { provider } = scripted([
      call('search_history', { query: 'kafka' }),
      say('Kafka supports exactly-once delivery【1†L1-L3】.'),
    ]);
    const r = await runAgent({ provider, env: env(), question: 'q' });
    expect(r.notFound).toBe(false);
    expect(r.text).toContain('[1]');
  });
});

describe('siteFilterMatches', () => {
  it('keeps exact and subdomain matches', () => {
    expect(siteFilterMatches('en.wikipedia.org', 'wikipedia.org')).toBe(true);
    expect(siteFilterMatches('example.com', 'www.example.com')).toBe(true);
    expect(siteFilterMatches('notexample.com', 'example.com')).toBe(false);
  });
  it('tolerates a misspelt site name (takeyouforward vs takeuforward)', () => {
    expect(siteFilterMatches('takeuforward.org', 'takeyouforward.org')).toBe(true);
    expect(siteFilterMatches('takeuforward.org', 'takeuforward')).toBe(true);
  });
  it('does not match unrelated sites', () => {
    expect(siteFilterMatches('github.com', 'gitlab.com')).toBe(false);
    expect(siteFilterMatches('bbc.com', 'cnn.com')).toBe(false);
  });
});

describe('get_reading_stats for finding a just-saved page', () => {
  it('lists the most recent pages first so the right title is visible', async () => {
    const e = env({
      pagesInRange: async () => [
        { id: 'old', title: 'Old', domain: 'a.com', url: 'https://a.com', lastSeenAt: 1000 },
        {
          id: 'new',
          title: 'Detect a loop in LL',
          domain: 'takeuforward.org',
          url: 'https://takeuforward.org/x',
          lastSeenAt: 9000,
        },
      ],
    });
    const { provider, calls } = scripted([
      call('get_reading_stats', { dateFrom: '2026-01-01', dateTo: '2026-12-31' }),
      say('NOT_FOUND'),
    ]);
    await runAgent({
      provider,
      env: e,
      question: 'what was the question on the site I just saved',
    });
    const toolMsg = calls[1]!.messages.find((m) => m.role === 'tool')!.content ?? '';
    expect(toolMsg.indexOf('Detect a loop in LL')).toBeLessThan(toolMsg.indexOf('"Old"'));
  });
});

describe('stray tool call after the tool budget is spent', () => {
  it('nudges the model to answer in text instead of failing on a provider 400', async () => {
    let n = 0;
    const provider: LLMProvider = {
      name: 'mock',
      async chat(messages, o) {
        n++;
        if (n <= 2) return call('search_history', { query: 'x' + n });
        // tools withdrawn: a real provider (Groq) rejects a tool call made without tools
        const nudged = messages[messages.length - 1]!.content?.includes('no longer call tools');
        if (!o?.tools && !nudged)
          throw new LLMError(
            'bad_request',
            'Request rejected (400): Tool choice is none, but model called a tool',
            400,
          );
        return say('Kafka supports exactly-once delivery [1].');
      },
    };
    const r = await runAgent({ provider, env: env(), question: 'q', maxToolCalls: 2 });
    expect(r.notFound).toBe(false);
    expect(r.citations).toHaveLength(1);
  });
});

describe('read_page identifiers', () => {
  it('accepts a citation number as well as a pageId, and stats list real page ids', async () => {
    const { provider, calls } = scripted([
      call('get_reading_stats', { dateFrom: '2026-01-01', dateTo: '2026-12-31' }),
      call('read_page', { pageId: '[1]' }),
      say('Kafka text [1].'),
    ]);
    const r = await runAgent({ provider, env: env(), question: 'q' });
    expect(r.notFound).toBe(false);
    const statsOut = calls[1]!.messages.find((m) => m.role === 'tool')!.content ?? '';
    expect(statsOut).toContain('(pageId: p1)');
    const readOut = calls[2]!.messages.filter((m) => m.role === 'tool').pop()!.content ?? '';
    expect(readOut).toContain('full text');
  });
});
