# Recall — a private second brain for everything you read

Recall is a Chrome extension that captures the readable content of the pages you read, indexes it
**entirely inside your browser** (IndexedDB + a local embedding model, no server), and lets you ask
questions in a side panel. A tool-calling agent searches your history, reads pages, checks open tabs
and compares sources, and every claim in its answer carries a numbered **citation** back to the
original page — or it honestly says it couldn't find the answer. An evaluation harness measures
retrieval and answer quality with real numbers.

> Built as a portfolio project spanning data engineering (ingestion, dedup, chunking, incremental
> indexing, job queues, storage trade-offs, benchmarks) and AI engineering (hybrid RAG, embeddings,
> citations, an agent loop, evaluation).

|                                    Ask (agent + citations + trace)                                     |                                  Hybrid search                                   |                                   Library                                   |                                  Settings / privacy                                  |
| :----------------------------------------------------------------------------------------------------: | :------------------------------------------------------------------------------: | :-------------------------------------------------------------------------: | :----------------------------------------------------------------------------------: |
| <img src="docs/screenshots/ask.png" width="200" alt="Ask tab with a cited answer and the agent trace"> | <img src="docs/screenshots/search.png" width="200" alt="Search with highlights"> | <img src="docs/screenshots/library.png" width="200" alt="Saved pages list"> | <img src="docs/screenshots/settings.png" width="200" alt="Privacy and LLM settings"> |

_(Screenshots are produced by the end-to-end test against the real extension; a screen-recorded demo GIF is still to do.)_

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

**Key design rule:** all logic (URL normalisation, dedup, chunking, hybrid search, privacy policy,
RAG prompts, the agent loop) lives in [`packages/core`](packages/core) — pure TypeScript with no
Chrome APIs. The extension is a thin shell around it, and the eval harness and unit tests import the
very same code. Rationale for each choice: [docs/DECISIONS.md](docs/DECISIONS.md).

```
recall/
├── packages/core/        pure TS: chunker, dedup, privacy gate, hybrid search, RAG, agent, LLM providers
├── packages/extension/   MV3 extension: manifest, content script, service worker, offscreen doc, side panel
├── evals/                corpus (76 Wikipedia pages), 87 questions, eval + benchmark runners
├── e2e/                  Playwright: loads the built extension into real Chromium
└── docs/                 DECISIONS.md (ADRs), PRIVACY.md, screenshots
```

## Setup

Requirements: Node 20+, Chrome/Chromium 116+.

```bash
npm install
npm run build            # -> packages/extension/dist
```

Then open `chrome://extensions`, enable **Developer mode**, **Load unpacked**, and choose
`packages/extension/dist`. Click the toolbar icon to open the side panel.

Full step-by-step install (Chrome/Edge/Brave), setup, troubleshooting and Web Store publishing: [docs/INSTALL.md](docs/INSTALL.md).

0. **Quick demo:** open **Library → Load demo data (19 sample articles)** to try everything without browsing.
   Presenting? See [docs/DEMO.md](docs/DEMO.md).
1. **Library → Save this page** on any article (or turn on auto-capture in **Settings**; it is off by default).
   The first save downloads the ~23 MB embedding model once.
2. **Settings → Language model**: pick Groq (default model `openai/gpt-oss-120b`) or OpenAI and paste your key (it stays in your browser), or choose
   _Custom_ and point at a local OpenAI-compatible server such as Ollama (`http://localhost:11434/v1`).
3. **Ask** a question, or press **Weekly digest**.

Development: `npm run dev` (Vite + CRXJS hot reload; load `packages/extension/dist` as above).

```bash
npm test            # 70+ unit tests (core, evals dataset)
npm run typecheck   # tsc for all packages (or: npm run lint)
npm run build && npm run -w @recall/e2e e2e     # real-browser end-to-end test (needs network once for the model)
npm run package     # build + zip to release/recall-vX.zip (Web Store upload)
npm run e2e:live    # real-LLM demo run (needs GROQ_API_KEY in the environment)
npm run eval        # reproduce the results table below
npm run bench       # reproduce the benchmark table below
```

## Features by phase

| Phase | What's there                                                                                                                                                                                                                                                 |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1     | Save page (Readability), URL normalisation + tracking-param stripping, content-hash dedup (revisits append timestamps; changed pages re-index), library list with delete                                                                                     |
| 2     | Opt-in auto-capture after a dwell time on real article text; incognito/`chrome://`/default blocklist/sensitive-host rules; editable block- and allowlists; pause; _forget this site_; _delete everything_; JSON export — see [PRIVACY.md](docs/PRIVACY.md)   |
| 3     | Paragraph-aware chunker (~450 tokens, ~50 overlap); persistent IndexedDB job queue consumed by an offscreen document (retries, crash recovery); local MiniLM embeddings; BM25 + vector + RRF hybrid search with date/domain filters and highlighted snippets |
| 4     | `LLMProvider` interface (Groq/OpenAI/custom URL), local key storage, citation-required prompts, honest "not found"; **only retrieved passages are sent to the LLM**                                                                                          |
| 5     | Tool-calling agent (`search_history`, `read_page`, `list_open_tabs`, `read_open_tab` with per-read consent, `get_reading_stats`), capped loop, live trace, weekly digest, saved/continuable conversations                                                    |
| 6     | Frozen corpus + question set with machine-verified ground truth, retrieval metrics (BM25 vs vector vs hybrid), ablations, LLM-judge citation accuracy, latency                                                                                               |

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
_Generated 2026-12-09 on 76 Wikipedia pages (1107 chunks), 75 answerable + 12 unanswerable questions. Embeddings: all-MiniLM-L6-v2 (q8)._

#### Retrieval (all answerable questions)

| Retriever | Page recall@5 | Page recall@10 | MRR | Evidence hit@5 | Evidence hit@10 | Search p50 / p95 (ms) |
|---|---|---|---|---|---|---|
| BM25 only | 97.3% | 100.0% | 0.874 | 93.3% | 97.3% | 1.41 / 4.24 |
| Vector only | 100.0% | 100.0% | 0.928 | 94.7% | 98.7% | 0.64 / 1.07 |
| Hybrid (RRF) | 100.0% | 100.0% | 0.922 | 98.7% | 98.7% | 2.19 / 9.33 |

#### Retrieval — keyword questions (n=38)

| Retriever | Page recall@5 | Page recall@10 | MRR | Evidence hit@5 | Evidence hit@10 | Search p50 / p95 (ms) |
|---|---|---|---|---|---|---|
| BM25 only | 100.0% | 100.0% | 0.982 | 97.4% | 100.0% | 0.78 / 2.49 |
| Vector only | 100.0% | 100.0% | 1.000 | 100.0% | 100.0% | 0.52 / 1.16 |
| Hybrid (RRF) | 100.0% | 100.0% | 0.987 | 100.0% | 100.0% | 1.26 / 2.57 |

#### Retrieval — paraphrase questions (n=37)

| Retriever | Page recall@5 | Page recall@10 | MRR | Evidence hit@5 | Evidence hit@10 | Search p50 / p95 (ms) |
|---|---|---|---|---|---|---|
| BM25 only | 94.6% | 100.0% | 0.762 | 89.2% | 94.6% | 4.64 / 18.4 |
| Vector only | 100.0% | 100.0% | 0.855 | 89.2% | 97.3% | 1.58 / 17.2 |
| Hybrid (RRF) | 100.0% | 100.0% | 0.856 | 97.3% | 97.3% | 11.9 / 30.6 |

Query embedding cost (not included above): p50 2.97 ms, p95 8.21 ms (Node/onnxruntime-node).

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

Answer model: `groq/openai/gpt-oss-120b`; judge: `groq/openai/gpt-oss-120b`. Questions: 6 answerable, 6 unanswerable.

| Metric | Value |
|---|---|
| Answered (not "not found") on answerable questions | 16.7% |
| Answers citing an expected source page | 100.0% |
| Citation accuracy (judge: claim supported by cited chunk) | 100.0% |
| Correct "not found" on unanswerable questions | 100.0% |
| Answered without support (unanswerable) | 0.0% |
| End-to-end latency p50 / p95 (ms) | 16974 / 22643 |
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

- **Unit tests (Vitest)** for the chunker, URL normalisation, dedup/ingest, RRF, vector + hybrid index (filters,
  deletion, re-index), privacy gate, LLM provider (retry/rate limit/auth), RAG citation parsing, the agent loop
  with a scripted mock LLM (tool cap, tool errors, bad arguments, hallucinated citations), eval metrics and dataset validity.
- **End-to-end (Playwright)** loads the built extension into Chromium and verifies save → dedupe → local embedding →
  semantic + keyword search → blocklist/`chrome://` refusal → dwell-time auto-capture → agent answer with citation and
  trace (against a mock OpenAI-compatible server) → delete / forget-site / delete-everything.

## What I'd do next

- **Phase 7 (partly done):** Settings → _Export metadata only_ (no text, no questions) feeds [`analytics/`](analytics/):
  a validated extract→transform→load pipeline with unit tests and an Airflow DAG (`analytics/dags/`). The DAG is
  syntax-checked but has **not** been run under a real Airflow install, and there is no sync backend yet.
- Build a second, messier eval corpus (near-duplicate topics, long-tail pages) and add a cross-encoder reranker ablation.
- Chunk-level diffing so a one-word page edit doesn't re-embed the whole page; persist the BM25 index for faster cold start.
- Anthropic provider adapter; streaming answers; `optional_host_permissions` per site; shrink the unpacked size (~41 MB, mostly WASM).
- Record a demo GIF and prepare the Chrome Web Store listing (the zip is built by `npm run package`).
