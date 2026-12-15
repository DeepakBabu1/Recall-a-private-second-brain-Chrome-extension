// Debug helper: runs the real agent against the eval corpus with a real LLM and prints raw model output.
//   GROQ_API_KEY=... npx tsx src/debug-agent.ts "your question"
import { HybridIndex, createGroqProvider, runAgent } from '@recall/core';
import type { ChatMessage, ChatOptions, LLMProvider } from '@recall/core';
import { buildCorpusIndex, createNodeEmbedder, embedWithCache, loadCorpus } from './lib';

const key = process.env.GROQ_API_KEY;
if (!key) throw new Error('GROQ_API_KEY required');
const question = process.argv[2] ?? 'Explain how HNSW works and why vector databases use it.';

const corpus = loadCorpus();
const embedder = await createNodeEmbedder();
void embedWithCache;
const built = await buildCorpusIndex(corpus, embedder, HybridIndex);
const real = createGroqProvider(key, process.env.EVAL_MODEL, { maxRetries: 6 });
const logging: LLMProvider = {
  name: real.name,
  async chat(messages: ChatMessage[], opts?: ChatOptions) {
    const res = await real.chat(messages, opts);
    console.log('--- LLM reply ---');
    console.log('content:', JSON.stringify(res.content));
    console.log('toolCalls:', JSON.stringify(res.toolCalls));
    return res;
  },
};
const byId = new Map(corpus.map((p) => [p.id, p]));
// Optional scenario: a just-saved page from a site whose name the user spells differently than its host.
const extra = process.env.EXTRA_PAGE
  ? {
      id: 'tuf-1',
      title: '22. Detect a loop in LL',
      domain: 'takeuforward.org',
      url: 'https://takeuforward.org/practice/dsa/detect-a-loop-in-ll',
      lastSeenAt: Date.now(),
      text: 'Given the head of a singly linked list. Return true if a loop exists in the linked list or return false. A loop exists in a linked list if some node in the list can be reached again by continuously following the next pointer.',
    }
  : null;
const result = await runAgent({
  provider: logging,
  question,
  env: {
    search: async (q, filters, limit) => {
      const qv = await embedder.embed([q]);
      return built.index.search(q, { mode: 'hybrid', limit, filters, queryEmbedding: qv[0], maxPerPage: 2 });
    },
    getPage: async (id) => {
      if (extra && id === extra.id) return extra;
      const p = byId.get(id);
      return p ? { id: p.id, title: p.title, url: p.url, text: p.text, lastSeenAt: 0 } : undefined;
    },
    listTabs: async () => [],
    readTab: async () => null,
    pagesInRange: async () =>
      extra ? [{ id: extra.id, title: extra.title, domain: extra.domain, url: extra.url, lastSeenAt: extra.lastSeenAt }] : [],
  },
});
console.log('=== RESULT ===');
console.log(JSON.stringify({ notFound: result.notFound, text: result.text, citations: result.citations.length }, null, 1));
