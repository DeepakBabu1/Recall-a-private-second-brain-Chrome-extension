# Recall — a private second brain for everything you read

**Recall is a Chrome extension that remembers what you read and answers questions about it — without your reading history ever leaving your browser.**

It captures the readable text of pages you choose to keep, indexes it locally (IndexedDB + an in-browser embedding model, no server), and lets you ask questions in a side panel. A tool-calling agent searches your history, reads pages and compares sources. Every claim in its answer carries a numbered **citation** back to the original page — or it says _"I couldn't find this"_ instead of guessing. A reproducible evaluation harness measures retrieval and answer quality.

|                                      Ask: cited answer + agent trace                                      |                                   Hybrid search                                   |                                     Library                                      |                                     Settings & privacy                                     |
| :-------------------------------------------------------------------------------------------------------: | :-------------------------------------------------------------------------------: | :------------------------------------------------------------------------------: | :----------------------------------------------------------------------------------------: |
| <img src="docs/screenshots/demo-ask-1.png" width="200" alt="Ask tab with a cited answer from real Groq"> | <img src="docs/screenshots/demo-search.png" width="200" alt="Hybrid search results"> | <img src="docs/screenshots/demo-library.png" width="200" alt="Saved pages list"> | <img src="docs/screenshots/demo-settings.png" width="200" alt="Privacy and LLM settings"> |

_Screenshots come from an automated run of the real extension in Chromium with a live Groq model ([`npm run e2e:live`](e2e/live.mjs))._

## Why Recall?

| The problem | What Recall does |
| --- | --- |
| You read something useful and can't find it weeks later. Browser history searches titles and URLs only. | Searches the **content** of what you read, by keywords and by meaning. |
| Cloud "AI memory" tools want your whole reading history on their servers. | Everything is stored and searched **on your device**. Only the few passages relevant to a question go to the LLM you choose — or none, with a local model. |
| AI answers can be confidently wrong. | Answers must cite sources; the **code** replaces uncited answers with "not found". |

## Features

- **Capture** — save a page with one click, or opt in to auto-capture after ~20 s of real reading. Readability extraction keeps the article and drops menus and ads.
- **Clean data** — URL normalisation (tracking params stripped), content-hash dedup, visit history, re-index only when content changes.
- **Hybrid search** — BM25 keyword + semantic vector search fused with Reciprocal Rank Fusion, with date/domain filters and highlighted snippets.
- **Cited Q&A agent** — five tools (`search_history`, `read_page`, `list_open_tabs`, `read_open_tab` with per-read consent, `get_reading_stats`), a capped loop, a live trace, weekly digest, saved conversations.
- **Privacy by design** — auto-capture off by default; incognito, banking, email, health, login and password-manager sites never captured; pause, forget a site, export, delete everything. See [docs/PRIVACY.md](docs/PRIVACY.md).
- **Pluggable LLM** — Groq (default), OpenAI, or any OpenAI-compatible URL such as a local Ollama server.
- **Measured** — a frozen 76-page corpus and 87 questions with machine-verified ground truth; BM25 vs vector vs hybrid, ablations and latency benchmarks.
- **Analytics (Phase 7)** — metadata-only export feeding a tested Python pipeline and an Airflow DAG ([`analytics/`](analytics)).

## Results

Full tables, ablations and caveats are further down ([Benchmark](#benchmark-phase-3), [Evaluation](#evaluation-phase-6)).

- **Retrieval (75 answerable questions, chunk-level evidence hit@5):** BM25 93.3% · vector 94.7% · **hybrid 98.7%**. On paraphrased questions: 89.2% · 89.2% · **97.3%**.
- **Speed:** hybrid search over 10 000 chunks, p50 ≈ 13 ms / p95 ≈ 24 ms; embedding one page takes 0.14–0.65 s on-device.
- **Grounding:** see the Answers table in the Evaluation section for the answer-level sample (small; treat it as a smoke test).
- **Quality gates:** 80 unit tests, a mock-LLM browser E2E, a live-LLM browser run, strict TypeScript, ESLint.

## Architecture

```
┌──────────────┐   page content    ┌───────────────────┐   jobs    ┌────────────────────┐
│ Content       │ ───────────────▶ │ Service worker     │ ────────▶ │ Offscreen document  │
│ script        │                  │ (message router,   │           │ (chunking,          │
│ (Readability) │ ◀── allowed? ─── │  privacy gate)     │           │  embeddings, index) │
└──────────────┘                   └───────────────────┘           └─────────┬──────────┘
                                             │                               │
                                             ▼                               ▼
                                   ┌──────────────────────────────────────────────┐
                                   │ IndexedDB (Dexie): pages, chunks, jobs,       │
                                   │ conversations         (settings: chrome.storage)
                                   └──────────────────────────────────────────────┘
                                             ▲
                                             │ reads / search via worker
                                   ┌───────────────────┐   tool calls   ┌───────────┐
                                   │ Side panel (React) │ ─────────────▶ │ LLM API   │
                                   │ + agent loop       │ ◀───────────── │ (Groq…)   │
                                   └───────────────────┘   only retrieved └───────────┘
                                                             passages
```

1. The **content script** asks the service worker whether the page is allowed _before_ reading it, then extracts the article text.
2. The **service worker** is a stateless router (Manifest V3 kills idle workers): it applies the privacy gate, dedups, writes to IndexedDB and enqueues a job.
3. The **offscreen document** consumes the durable job queue: chunks the text, embeds it locally, and maintains the in-memory hybrid index. IndexedDB is the single source of truth; the index is a rebuildable cache.
4. The **side panel** runs the agent. Only retrieved passages are sent to the LLM.

**Key design rule:** all logic lives in [`packages/core`](packages/core) — pure TypeScript with no Chrome APIs — so the extension, unit tests and eval harness run the very same code. Rationale for every choice: [docs/DECISIONS.md](docs/DECISIONS.md) (18 ADRs).

## Tech stack

| Area | Tools |
| --- | --- |
| Language & build | TypeScript (strict), Vite + CRXJS, npm workspaces |
| Extension | Chrome Manifest V3, React, Mozilla Readability, Dexie (IndexedDB) |
| Retrieval | Transformers.js (`all-MiniLM-L6-v2`, int8, 384-dim, ONNX/WASM), MiniSearch (BM25), Reciprocal Rank Fusion |
| LLM | Provider interface; Groq `openai/gpt-oss-120b` (default), OpenAI, custom OpenAI-compatible URL |
| Quality | Vitest, Playwright, ESLint, Prettier, tsx eval and benchmark harness |
| Data engineering | Python (stdlib) analytics pipeline, Apache Airflow DAG |

```
recall/
├── packages/core/        pure TS: chunker, dedup, privacy gate, hybrid search, RAG, agent, LLM providers
├── packages/extension/   MV3 extension: manifest, content script, service worker, offscreen doc, side panel
├── evals/                corpus (76 Wikipedia pages), 87 questions, eval + benchmark runners
├── e2e/                  Playwright: mock-LLM suite (run.mjs) and live-LLM demo run (live.mjs)
├── analytics/            metadata-only reading analytics: pipeline, tests, Airflow DAG
├── scripts/              packaging (zip for the Chrome Web Store)
└── docs/                 INSTALL.md, DEMO.md, DECISIONS.md (ADRs), PRIVACY.md, screenshots
```

## Quick start

Requirements: Node 20+, Chrome/Edge/Brave 116+.

```bash
git clone <this repository>
cd recall
npm install
npm run build            # -> packages/extension/dist
```

1. Open `chrome://extensions`, enable **Developer mode**, **Load unpacked**, choose `packages/extension/dist`, and pin Recall.
2. Click the icon to open the side panel → **Settings → Language model** → choose Groq and paste your [API key](https://console.groq.com) (stored only in your browser). Or choose _Custom_ and point at a local server such as Ollama (`http://localhost:11434/v1`).
3. **Library → Load demo data** indexes 19 sample articles (the first run downloads the 23 MB embedding model once).
4. Open **Ask** and try: _"Which of my articles explain BM25 and word embeddings, and how do they differ?"_

Full guide with troubleshooting and Web Store publishing: [docs/INSTALL.md](docs/INSTALL.md). Presenting it? [docs/DEMO.md](docs/DEMO.md).

> **Rate limits:** a free Groq key allows 8 000 tokens per minute. One cited answer uses ~4–6k, so leave about a minute between questions.

## Commands

```bash
npm test             # 80 unit tests (core logic, eval dataset integrity)
npm run typecheck    # strict TypeScript across all packages
npm run lint         # ESLint
npm run build        # build the extension
npm run package      # build + zip to release/ (Chrome Web Store upload)
npm run e2e          # real-Chromium E2E with a mock LLM (needs network once for the model)
npm run e2e:live     # same browser run with a REAL LLM: GROQ_API_KEY=... npm run e2e:live
npm run eval         # reproduce the retrieval + answer tables below (answers need GROQ_API_KEY)
npm run bench        # reproduce the latency benchmark below
python -m unittest discover -s analytics/tests   # analytics pipeline tests
```

Development: `npm run dev` (Vite + CRXJS hot reload).

## Benchmark (Phase 3)

Target: search over 10 000 chunks in under ~300 ms. Reproduce with `npm run bench`.

<!-- BENCH_START -->

_Run 2026-11-08; Node v26.13.0, win32; 87 queries x3 per size; top-10 results; ms._

| Chunks | Index build (ms) | Vectors (MB) | BM25 p50/p95 | Vector p50/p95 | Hybrid p50/p95 | Hybrid + date filter p50/p95 |
| ------ | ---------------- | ------------ | ------------ | -------------- | -------------- | ---------------------------- |
| 1000   | 340              | 1.5          | 0.92 / 3.13  | 0.57 / 0.97    | 1.63 / 3.79    | 1.54 / 3.76                  |
| 5000   | 2317             | 7.7          | 3.58 / 8.55  | 4.62 / 5.77    | 8.24 / 13.27   | 6.31 / 11.05                 |
| 10000  | 4229             | 15.4         | 3.82 / 11.54 | 6.19 / 11.27   | 13.07 / 23.51  | 13.67 / 23.2                 |

Indexing one ~1500-word page (4.2 chunks): chunking 0.13 ms, embedding 136 ms mean / 229 ms p95 (Node, int8 MiniLM). Query embedding is measured separately in the eval report.
<!-- BENCH_END -->

Search latency excludes query embedding (≈2–3 ms in Node; measured in the eval report). Chunk text is
derived from the real corpus with random word substitution and vectors are real MiniLM embeddings plus
noise, so the numbers reflect realistic index sizes rather than 10k distinct documents.
In-browser WASM embedding is slower than Node's native runtime; the search path is identical.

## Evaluation (Phase 6)

Reproduce with `npm run eval` (embeddings are cached under `evals/.cache`; the first run takes a few minutes).

<!-- EVAL_RESULTS_START -->
_Generated 2026-12-13 on 76 Wikipedia pages (1107 chunks), 75 answerable + 12 unanswerable questions. Embeddings: all-MiniLM-L6-v2 (q8)._

#### Retrieval (all answerable questions)

| Retriever | Page recall@5 | Page recall@10 | MRR | Evidence hit@5 | Evidence hit@10 | Search p50 / p95 (ms) |
|---|---|---|---|---|---|---|
| BM25 only | 97.3% | 100.0% | 0.874 | 93.3% | 97.3% | 1.79 / 8.60 |
| Vector only | 100.0% | 100.0% | 0.928 | 94.7% | 98.7% | 0.60 / 1.56 |
| Hybrid (RRF) | 100.0% | 100.0% | 0.922 | 98.7% | 98.7% | 2.37 / 13.5 |

#### Retrieval — keyword questions (n=38)

| Retriever | Page recall@5 | Page recall@10 | MRR | Evidence hit@5 | Evidence hit@10 | Search p50 / p95 (ms) |
|---|---|---|---|---|---|---|
| BM25 only | 100.0% | 100.0% | 0.982 | 97.4% | 100.0% | 0.66 / 2.44 |
| Vector only | 100.0% | 100.0% | 1.000 | 100.0% | 100.0% | 0.52 / 0.86 |
| Hybrid (RRF) | 100.0% | 100.0% | 0.987 | 100.0% | 100.0% | 1.53 / 3.97 |

#### Retrieval — paraphrase questions (n=37)

| Retriever | Page recall@5 | Page recall@10 | MRR | Evidence hit@5 | Evidence hit@10 | Search p50 / p95 (ms) |
|---|---|---|---|---|---|---|
| BM25 only | 94.6% | 100.0% | 0.762 | 89.2% | 94.6% | 1.57 / 4.56 |
| Vector only | 100.0% | 100.0% | 0.855 | 89.2% | 97.3% | 0.64 / 1.25 |
| Hybrid (RRF) | 100.0% | 100.0% | 0.856 | 97.3% | 97.3% | 2.83 / 5.68 |

Query embedding cost (not included above): p50 3.24 ms, p95 13.3 ms (Node/onnxruntime-node).

#### Ablation: RRF constant k (hybrid)

| k | Page recall@5 | MRR | Evidence hit@5 |
|---|---|---|---|
| 10 | 100.0% | 0.922 | 98.7% |
| 30 | 100.0% | 0.922 | 98.7% |
| 60 | 100.0% | 0.922 | 98.7% |
| 100 | 100.0% | 0.922 | 98.7% |
| 200 | 100.0% | 0.922 | 98.7% |

#### Ablation: chunk size (hybrid)

| Target tokens | Chunks | Page recall@5 | MRR | Evidence hit@5 |
|---|---|---|---|---|
| 200 | 2612 | 98.7% | 0.907 | 92.0% |
| 450 | 1107 | 100.0% | 0.922 | 98.7% |
| 800 | 589 | 100.0% | 0.927 | 98.7% |

#### Answers (single-shot RAG, hybrid top-6)

Answer model: `groq/openai/gpt-oss-120b`; judge: `groq/openai/gpt-oss-120b`. Questions: 8 answerable, 8 unanswerable.

| Metric | Value |
|---|---|
| Answered (not "not found") on answerable questions | 100.0% |
| Answers citing an expected source page | 100.0% |
| Citation accuracy (judge: claim supported by cited chunk) | 94.1% |
| Correct "not found" on unanswerable questions | 100.0% |
| Answered without support (unanswerable) | 0.0% |
| End-to-end latency p50 / p95 (ms) | 19667 / 31014 |
| Judge output unparseable | 0 |
<!-- EVAL_RESULTS_END -->

**How to read this honestly.**

- The corpus is 76 topically distinct Wikipedia articles, so _page_ recall saturates for the good retrievers.
  The sharper signals are **MRR** and **evidence hit@k** (is the _chunk_ containing the answer in the top-k?),
  and the **paraphrase** split, where questions deliberately share no vocabulary with the source.
- Hybrid beats either retriever alone on evidence hit@5 for paraphrased questions; vector-only has a slightly
  higher MRR on this small corpus. A real browsing history has many near-duplicate topics, which is where
  hybrid retrieval should matter more — building a messier corpus from personal history is the next step.
- Ground truth is machine-checked: every answerable question's expected page must literally contain its
  evidence phrase (`npm test` fails otherwise). Corpus text is CC BY-SA 4.0 from Wikipedia ([build script](evals/src/build-corpus.ts)).
- **Answer-level metrics** (citation accuracy, correct "not found", unsupported-answer rate) use an LLM judge
  ([prompt](evals/src/judge.ts)) and need `GROQ_API_KEY` or `OPENAI_API_KEY`. If the table above says "Not run",
  they have not been run for this commit. After a run, spot-check ~10 rows of `evals/results/answers.jsonl` by hand
  (compare each judged claim with the cited source text) before trusting the judge's number.

## Privacy summary

Everything is stored and searched locally. Auto-capture is off by default; incognito, `chrome://`, banking /
email / health / government / password-manager sites are never captured; you can pause, forget a site, delete
everything, or export. Only the passages retrieved for your question are sent to your chosen LLM provider, never
your full history; your API key is never logged or exported. Details: [docs/PRIVACY.md](docs/PRIVACY.md).

## Testing

- **Unit tests (Vitest, 80)** — chunker, URL normalisation, dedup/ingest, RRF, vector + hybrid index (filters, deletion, re-index), privacy gate, LLM provider (retry, rate limit, auth, 413), RAG citation parsing and normalisation, the agent loop with a scripted mock LLM (tool cap, tool errors, bad arguments, hallucinated citations, citation repair, context compaction), eval metrics and dataset validity.
- **End-to-end (Playwright)** — `e2e/run.mjs` loads the built extension into Chromium and verifies save → dedupe → local embedding → semantic + keyword search → blocklist/`chrome://` refusal → dwell-time auto-capture → cited agent answer (mock OpenAI-compatible server) → delete / forget-site / delete-everything. `e2e/live.mjs` repeats the flow with the bundled demo data and a real Groq model.
- **Analytics (Python `unittest`)** — validation, weekly bucketing, idempotent output.

## Known limitations

- The embedding model is English-centric, and the eval corpus is small and topically distinct, so page-level recall saturates; evidence hit@k and the paraphrase split are the informative numbers.
- Answer-level metrics use a small sample (8 + 8 questions) and an LLM judge that shares a model with the answerer; treat them as a smoke test, not a benchmark. The answer latency in that table includes waiting on Groq's free-tier rate limit, so it is not a speed benchmark. Live testing showed models vary in citation style (e.g. `【1†L1-L4】`); Recall normalises these, retries once when marks are missing, and otherwise refuses.
- Recall only knows pages you saved: it does not record search queries or browsing history, and script-heavy pages (e.g. video sites) may yield little text.
- Broad host permission (`http://*/*`, `https://*/*`) is needed to read pages you choose to save; the Web Store will flag it (see [ADR-018](docs/DECISIONS.md)).
- The Airflow DAG is unit-tested at the logic level but has not been run under a real Airflow installation; there is no sync backend.
- The unpacked extension is ~41 MB (an unused ~27 MB WASM variant can be dropped before store submission).

## Roadmap

- A second, messier eval corpus and a cross-encoder reranker ablation.
- Chunk-level diffing (re-embed only what changed); persist the BM25 index for faster cold start.
- Streaming answers; additional LLM provider adapters; per-site optional host permissions.
- Run the Phase 7 DAG on real Airflow; opt-in metadata sync.
- Demo GIF and Chrome Web Store listing.

## Credits

Evaluation corpus text is from Wikipedia under CC BY-SA 4.0 ([build script](evals/src/build-corpus.ts)). Built with Mozilla Readability, Dexie, MiniSearch, Transformers.js and the Xenova/all-MiniLM-L6-v2 model.
