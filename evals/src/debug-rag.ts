// Debug helper: replays one single-shot RAG question and prints the raw model replies.
import { HybridIndex, answerQuestion, createGroqProvider } from '@recall/core';
import type { ChatMessage, ChatOptions, LLMProvider } from '@recall/core';
import { buildCorpusIndex, createNodeEmbedder, loadCorpus } from './lib';

const key = process.env.GROQ_API_KEY;
if (!key) throw new Error('GROQ_API_KEY required');
const question = process.argv[2] ?? 'What properties make up ACID transactions?';
const embedder = await createNodeEmbedder();
const built = await buildCorpusIndex(loadCorpus(), embedder, HybridIndex);
const real = createGroqProvider(key, process.env.EVAL_MODEL, { maxRetries: 6 });
const logging: LLMProvider = {
  name: real.name,
  async chat(m: ChatMessage[], o?: ChatOptions) {
    const r = await real.chat(m, o);
    console.log('--- reply ---\n', JSON.stringify(r.content));
    return r;
  },
};
const a = await answerQuestion(
  question,
  async () => {
    const [qv] = await embedder.embed([question]);
    return built.index.search(question, { mode: 'hybrid', limit: 6, maxPerPage: 2, queryEmbedding: qv });
  },
  logging,
);
console.log('notFound:', a.notFound, '| sources:', a.sources.map((s) => s.title).join(', '));
