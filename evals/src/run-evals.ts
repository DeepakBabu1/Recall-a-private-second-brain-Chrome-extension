/**
 * One command reproduces the full results table:   npm run eval
 *
 *  - Retrieval metrics (always): BM25 vs vector vs hybrid, page-level recall@5/@10 + MRR,
 *    chunk-level evidence hit@k, latency, plus chunk-size and RRF-k ablations.
 *  - Answer metrics (only if GROQ_API_KEY or OPENAI_API_KEY is set): citation accuracy via an
 *    LLM judge, not-found correctness, unsupported-answer rate.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  HybridIndex,
  chunkText,
  createGroqProvider,
  createOpenAIProvider,
  answerQuestion,
} from '@recall/core';
import type { LLMProvider, SearchMode } from '@recall/core';
import { LLMError } from '@recall/core';
import { JUDGE_PROMPT, buildJudgeInput, parseJudge } from './judge';
import {
  EVALS_DIR,
  buildCorpusIndex,
  createNodeEmbedder,
  dedupe,
  embedWithCache,
  isAnswerable,
  loadCorpus,
  loadQuestions,
  mean,
  percentile,
  recallAtK,
  reciprocalRank,
  validateQuestions,
} from './lib';
import type { Question } from './lib';

const args = new Set(process.argv.slice(2));
const argVal = (name: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
const MODES: SearchMode[] = ['bm25', 'vector', 'hybrid'];

interface RetrievalRow {
  mode: SearchMode;
  n: number;
  pageRecall5: number;
  pageRecall10: number;
  mrr: number;
  evidenceHit5: number;
  evidenceHit10: number;
  searchMsP50: number;
  searchMsP95: number;
}

async function main() {
  const corpus = loadCorpus();
  const questions = loadQuestions();
  const errors = validateQuestions(corpus, questions);
  if (errors.length) throw new Error('Invalid eval dataset:\n' + errors.join('\n'));
  const answerable = questions.filter(isAnswerable);
  const unanswerable = questions.filter((q) => !isAnswerable(q));

  console.log(
    `Corpus: ${corpus.length} pages | questions: ${answerable.length} answerable + ${unanswerable.length} unanswerable`,
  );
  const embedder = await createNodeEmbedder();
  const built = await buildCorpusIndex(corpus, embedder, HybridIndex);
  console.log(`Indexed ${built.chunkCount} chunks`);

  // Embed each query once, timing it individually (this is the real per-query embedding cost).
  const qVec = new Map<string, Float32Array>();
  const embedMs: number[] = [];
  await embedder.embed(['warm up']);
  for (const q of questions) {
    const t0 = performance.now();
    qVec.set(q.id, (await embedder.embed([q.question]))[0]!);
    embedMs.push(performance.now() - t0);
  }

  function evalRetrieval(
    index: HybridIndex,
    qs: Question[],
    mode: SearchMode,
    opts: { rrfK?: number; chunkTexts?: Map<string, string> } = {},
  ): RetrievalRow {
    const r5: number[] = [],
      r10: number[] = [],
      rr: number[] = [],
      e5: number[] = [],
      e10: number[] = [],
      ms: number[] = [];
    const textOf = opts.chunkTexts ?? built.chunkText;
    for (const q of qs) {
      const t0 = performance.now();
      const hits = index.search(q.question, {
        mode,
        limit: 60,
        queryEmbedding: qVec.get(q.id),
        rrfK: opts.rrfK,
      });
      ms.push(performance.now() - t0);
      const pages = dedupe(hits.map((h) => h.pageId));
      r5.push(recallAtK(pages, q.pages!, 5));
      r10.push(recallAtK(pages, q.pages!, 10));
      rr.push(reciprocalRank(pages, q.pages!));
      const ev = (k: number) =>
        hits
          .slice(0, k)
          .some(
            (h) =>
              q.pages!.includes(h.pageId) &&
              q.evidence!.some((e) =>
                (textOf.get(h.chunkId) ?? h.text).toLowerCase().includes(e.toLowerCase()),
              ),
          );
      e5.push(ev(5) ? 1 : 0);
      e10.push(ev(10) ? 1 : 0);
    }
    return {
      mode,
      n: qs.length,
      pageRecall5: mean(r5),
      pageRecall10: mean(r10),
      mrr: mean(rr),
      evidenceHit5: mean(e5),
      evidenceHit10: mean(e10),
      searchMsP50: percentile(ms, 50),
      searchMsP95: percentile(ms, 95),
    };
  }

  const overall = MODES.map((m) => evalRetrieval(built.index, answerable, m));
  const byStyle = (['keyword', 'paraphrase'] as const).map((s) => ({
    style: s,
    rows: MODES.map((m) =>
      evalRetrieval(
        built.index,
        answerable.filter((q) => q.style === s),
        m,
      ),
    ),
  }));

  // ---- ablations (hybrid only) ----
  const rrfAblation = [10, 30, 60, 100, 200].map((k) => ({
    k,
    row: evalRetrieval(built.index, answerable, 'hybrid', { rrfK: k }),
  }));
  const chunkAblation: { target: number; chunks: number; row: RetrievalRow }[] = [];
  if (!args.has('--no-ablate')) {
    for (const target of [200, 450, 800]) {
      const idx = new HybridIndex();
      const all: { id: string; pageId: string; chunkIndex: number; text: string }[] = [];
      for (const p of corpus) {
        idx.upsertPage({
          id: p.id,
          url: p.url,
          title: p.title,
          domain: 'en.wikipedia.org',
          visitTimestamps: [0],
          lastSeenAt: 0,
        });
        for (const c of chunkText(p.text, {
          targetTokens: target,
          maxTokens: Math.round(target * 1.1),
          overlapTokens: Math.round(target / 9),
        })) {
          all.push({
            id: `${p.id}:${c.chunkIndex}`,
            pageId: p.id,
            chunkIndex: c.chunkIndex,
            text: c.text,
          });
        }
      }
      const vecs = await embedWithCache(
        all.map((c) => c.text),
        embedder,
      );
      idx.addChunks(all.map((c, i) => ({ ...c, embedding: vecs[i]! })));
      const texts = new Map(all.map((c) => [c.id, c.text]));
      chunkAblation.push({
        target,
        chunks: all.length,
        row: evalRetrieval(idx, answerable, 'hybrid', { chunkTexts: texts }),
      });
    }
  }

  const retrieval = {
    overall,
    byStyle,
    rrfAblation,
    chunkAblation,
    queryEmbedMsP50: percentile(embedMs, 50),
    queryEmbedMsP95: percentile(embedMs, 95),
  };

  // ---- answer-level (needs an API key) ----
  const answers = await evalAnswers(built.index, qVec, answerable, unanswerable);

  const result = {
    generatedAt: new Date().toISOString(),
    corpusPages: corpus.length,
    chunks: built.chunkCount,
    answerable: answerable.length,
    unanswerable: unanswerable.length,
    retrieval,
    answers,
  };
  mkdirSync(join(EVALS_DIR, 'results'), { recursive: true });
  writeFileSync(join(EVALS_DIR, 'results', 'latest.json'), JSON.stringify(result, null, 2));
  const md = renderMarkdown(result);
  writeFileSync(join(EVALS_DIR, 'results', 'latest.md'), md);
  updateReadme(md);
  console.log('\n' + md);
}

// ---------------------------------------------------------------------------------------------

/** Eval-only: on a per-minute rate limit, wait out the window and retry instead of aborting the run. */
function patient(inner: LLMProvider): LLMProvider {
  return {
    name: inner.name,
    async chat(messages, opts) {
      for (let i = 0; ; i++) {
        try {
          return await inner.chat(messages, opts);
        } catch (e) {
          const limited = e instanceof LLMError && (e.kind === 'rate_limit' || e.status === 413);
          if (!limited || i >= 8) throw e;
          await new Promise((r) => setTimeout(r, 65_000));
        }
      }
    },
  };
}

function pickProvider(): { provider: LLMProvider; label: string } | null {
  const groq = process.env.GROQ_API_KEY,
    openai = process.env.OPENAI_API_KEY;
  if (groq) {
    const model = process.env.EVAL_MODEL ?? 'openai/gpt-oss-120b';
    return {
      provider: patient(createGroqProvider(groq, model, { maxRetries: 6 })),
      label: `groq/${model}`,
    };
  }
  if (openai) {
    const model = process.env.EVAL_MODEL ?? 'gpt-4o-mini';
    return {
      provider: createOpenAIProvider(openai, model, { maxRetries: 6 }),
      label: `openai/${model}`,
    };
  }
  return null;
}

interface AnswerMetrics {
  model: string;
  judge: string;
  nAnswerable: number;
  nUnanswerable: number;
  answeredRate: number;
  citedExpectedPageRate: number;
  citationAccuracy: number;
  judgeParseFailures: number;
  notFoundCorrectRate: number;
  unsupportedAnswerRate: number;
  latencyMsP50: number;
  latencyMsP95: number;
}

async function evalAnswers(
  index: HybridIndex,
  qVec: Map<string, Float32Array>,
  answerable: Question[],
  unanswerable: Question[],
): Promise<AnswerMetrics | null> {
  const picked = pickProvider();
  if (!picked) {
    console.log('\n(no GROQ_API_KEY / OPENAI_API_KEY set: skipping answer-level metrics)');
    return null;
  }
  const limit = Number(argVal('answer-limit') ?? '0') || Infinity;
  const aq = answerable.slice(0, limit),
    uq = unanswerable.slice(0, limit);
  const judgeProvider = process.env.JUDGE_MODEL
    ? process.env.GROQ_API_KEY
      ? patient(
          createGroqProvider(process.env.GROQ_API_KEY, process.env.JUDGE_MODEL, { maxRetries: 6 }),
        )
      : createOpenAIProvider(process.env.OPENAI_API_KEY!, process.env.JUDGE_MODEL, {
          maxRetries: 6,
        })
    : picked.provider;
  const judgeLabel = process.env.JUDGE_MODEL ?? picked.label;
  const retrieve = (q: Question) => async () =>
    index.search(q.question, {
      mode: 'hybrid',
      limit: 6,
      maxPerPage: 2,
      queryEmbedding: qVec.get(q.id),
    });

  const lines: string[] = [];
  let answered = 0,
    citedExpected = 0,
    supportedClaims = 0,
    totalClaims = 0,
    judgeFail = 0;
  const lat: number[] = [];
  for (const q of aq) {
    const t0 = performance.now();
    const a = await answerQuestion(q.question, retrieve(q), picked.provider);
    lat.push(performance.now() - t0);
    let claims = null as ReturnType<typeof parseJudge>;
    if (!a.notFound) {
      answered++;
      if (a.citations.some((c) => q.pages!.includes(c.pageId))) citedExpected++;
      const jr = await judgeProvider.chat(
        [
          { role: 'system', content: JUDGE_PROMPT },
          {
            role: 'user',
            content: buildJudgeInput(
              a.text,
              a.sources.map((s) => ({ n: s.n, title: s.title, text: s.text })),
            ),
          },
        ],
        { temperature: 0 },
      );
      claims = parseJudge(jr.content ?? '');
      if (!claims) judgeFail++;
      else {
        totalClaims += claims.length;
        supportedClaims += claims.filter((c) => c.supported).length;
      }
    }
    lines.push(
      JSON.stringify({
        id: q.id,
        question: q.question,
        answerable: true,
        notFound: a.notFound,
        answer: a.text,
        citations: a.citations.map((c) => c.pageId),
        expected: q.pages,
        claims,
      }),
    );
    process.stdout.write('.');
  }
  let correctNotFound = 0;
  for (const q of uq) {
    const a = await answerQuestion(q.question, retrieve(q), picked.provider);
    if (a.notFound) correctNotFound++;
    lines.push(
      JSON.stringify({
        id: q.id,
        question: q.question,
        answerable: false,
        notFound: a.notFound,
        answer: a.text,
      }),
    );
    process.stdout.write('.');
  }
  writeFileSync(join(EVALS_DIR, 'results', 'answers.jsonl'), lines.join('\n') + '\n');
  return {
    model: picked.label,
    judge: judgeLabel,
    nAnswerable: aq.length,
    nUnanswerable: uq.length,
    answeredRate: answered / (aq.length || 1),
    citedExpectedPageRate: citedExpected / (answered || 1),
    citationAccuracy: totalClaims ? supportedClaims / totalClaims : 0,
    judgeParseFailures: judgeFail,
    notFoundCorrectRate: correctNotFound / (uq.length || 1),
    unsupportedAnswerRate: 1 - correctNotFound / (uq.length || 1),
    latencyMsP50: percentile(lat, 50),
    latencyMsP95: percentile(lat, 95),
  };
}

// ---------------------------------------------------------------------------------------------

const pct = (x: number) => (x * 100).toFixed(1) + '%';
const f2 = (x: number) => x.toFixed(3);
const ms = (x: number) => (x < 10 ? x.toFixed(2) : x.toFixed(1));
const label: Record<SearchMode, string> = {
  bm25: 'BM25 only',
  vector: 'Vector only',
  hybrid: 'Hybrid (RRF)',
};

interface Result {
  generatedAt: string;
  corpusPages: number;
  chunks: number;
  answerable: number;
  unanswerable: number;
  retrieval: {
    overall: RetrievalRow[];
    byStyle: { style: string; rows: RetrievalRow[] }[];
    rrfAblation: { k: number; row: RetrievalRow }[];
    chunkAblation: { target: number; chunks: number; row: RetrievalRow }[];
    queryEmbedMsP50: number;
    queryEmbedMsP95: number;
  };
  answers: AnswerMetrics | null;
}

function retrievalTable(rows: RetrievalRow[]): string {
  return [
    '| Retriever | Page recall@5 | Page recall@10 | MRR | Evidence hit@5 | Evidence hit@10 | Search p50 / p95 (ms) |',
    '|---|---|---|---|---|---|---|',
    ...rows.map(
      (r) =>
        `| ${label[r.mode]} | ${pct(r.pageRecall5)} | ${pct(r.pageRecall10)} | ${f2(r.mrr)} | ${pct(r.evidenceHit5)} | ${pct(r.evidenceHit10)} | ${ms(r.searchMsP50)} / ${ms(r.searchMsP95)} |`,
    ),
  ].join('\n');
}

function renderMarkdown(r: Result): string {
  const o: string[] = [];
  o.push(
    `_Generated ${r.generatedAt.slice(0, 10)} on ${r.corpusPages} Wikipedia pages (${r.chunks} chunks), ${r.answerable} answerable + ${r.unanswerable} unanswerable questions. Embeddings: all-MiniLM-L6-v2 (q8)._`,
  );
  o.push('', '#### Retrieval (all answerable questions)', '', retrievalTable(r.retrieval.overall));
  for (const s of r.retrieval.byStyle)
    o.push(
      '',
      `#### Retrieval — ${s.style} questions (n=${s.rows[0]!.n})`,
      '',
      retrievalTable(s.rows),
    );
  o.push(
    '',
    `Query embedding cost (not included above): p50 ${ms(r.retrieval.queryEmbedMsP50)} ms, p95 ${ms(r.retrieval.queryEmbedMsP95)} ms (Node/onnxruntime-node).`,
  );
  o.push(
    '',
    '#### Ablation: RRF constant k (hybrid)',
    '',
    '| k | Page recall@5 | MRR | Evidence hit@5 |',
    '|---|---|---|---|',
    ...r.retrieval.rrfAblation.map(
      (a) =>
        `| ${a.k} | ${pct(a.row.pageRecall5)} | ${f2(a.row.mrr)} | ${pct(a.row.evidenceHit5)} |`,
    ),
  );
  if (r.retrieval.chunkAblation.length)
    o.push(
      '',
      '#### Ablation: chunk size (hybrid)',
      '',
      '| Target tokens | Chunks | Page recall@5 | MRR | Evidence hit@5 |',
      '|---|---|---|---|---|',
      ...r.retrieval.chunkAblation.map(
        (a) =>
          `| ${a.target} | ${a.chunks} | ${pct(a.row.pageRecall5)} | ${f2(a.row.mrr)} | ${pct(a.row.evidenceHit5)} |`,
      ),
    );
  o.push('', '#### Answers (single-shot RAG, hybrid top-6)', '');
  if (!r.answers)
    o.push('_Not run: set `GROQ_API_KEY` or `OPENAI_API_KEY` and re-run `npm run eval`._');
  else {
    const a = r.answers;
    o.push(
      `Answer model: \`${a.model}\`; judge: \`${a.judge}\`. Questions: ${a.nAnswerable} answerable, ${a.nUnanswerable} unanswerable.`,
      '',
      '| Metric | Value |',
      '|---|---|',
      `| Answered (not "not found") on answerable questions | ${pct(a.answeredRate)} |`,
      `| Answers citing an expected source page | ${pct(a.citedExpectedPageRate)} |`,
      `| Citation accuracy (judge: claim supported by cited chunk) | ${pct(a.citationAccuracy)} |`,
      `| Correct "not found" on unanswerable questions | ${pct(a.notFoundCorrectRate)} |`,
      `| Answered without support (unanswerable) | ${pct(a.unsupportedAnswerRate)} |`,
      `| End-to-end latency p50 / p95 (ms) | ${Math.round(a.latencyMsP50)} / ${Math.round(a.latencyMsP95)} |`,
      `| Judge output unparseable | ${a.judgeParseFailures} |`,
    );
  }
  return o.join('\n');
}

function updateReadme(md: string): void {
  const readme = join(EVALS_DIR, '..', 'README.md');
  let text: string;
  try {
    text = readFileSync(readme, 'utf8');
  } catch {
    return;
  }
  const start = '<!-- EVAL_RESULTS_START -->',
    end = '<!-- EVAL_RESULTS_END -->';
  const a = text.indexOf(start),
    b = text.indexOf(end);
  if (a < 0 || b < 0) return;
  writeFileSync(readme, text.slice(0, a + start.length) + '\n' + md + '\n' + text.slice(b));
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
