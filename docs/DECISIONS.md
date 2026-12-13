# Architecture decision records

Short ADRs: context → decision → alternatives → trade-off. Numbers cited come from the benchmark
and eval reports in the README.

---

## ADR-001 — Monorepo with a pure `core` package

**Context.** The interesting logic (chunking, dedup, search, ranking, agent loop, prompts) needs unit
tests, an offline eval harness, and a Chrome extension shell.
**Decision.** `packages/core` is plain TypeScript with _no Chrome APIs_; storage, embedding and the LLM
are injected through small interfaces (`PageRepo`, `Embedder`, `LLMProvider`, `AgentEnv`). The extension
and the eval harness both import it.
**Alternatives.** One package with `chrome.*` mixed in (untestable in Node); separate repos (drift).
**Trade-off.** A little ceremony (ports/adapters) for tests that run in <1 s and evals that exercise the
_same code_ that ships.

## ADR-002 — IndexedDB via Dexie for all durable state

**Context.** Pages, chunks with 384-float vectors, jobs and conversations; must survive restarts; must work offline.
**Decision.** IndexedDB (Dexie): indexed lookups by `canonicalUrl`, `contentHash`, `pageId`; typed arrays are stored natively.
**Alternatives.** `chrome.storage.local` (≈10 MB default quota, no indexes); OPFS + SQLite-WASM (more powerful, much more build/CSP complexity); a server (violates local-first).
**Trade-off.** No SQL and no cross-store joins, so a few queries are done in application code. Settings stay in `chrome.storage.local` (ADR-015).

## ADR-003 — Embeddings and the search index live in an offscreen document

**Context.** MV3 service workers are killed when idle, cannot hold a 23 MB model or a 15 MB index, and Transformers.js needs a DOM-ish context for WASM.
**Decision.** An `offscreen` document (reason `WORKERS`) hosts the model, the in-memory `HybridIndex`, and the job-queue consumer. The service worker only routes messages and creates the document on demand.
**Alternatives.** Run in the side panel (dies when the panel closes, so background indexing stops); run in the service worker (killed mid-embedding).
**Trade-off.** One extra hop (panel → worker → offscreen) per search (~ms). Chrome may close the offscreen document, so _nothing durable lives there_: it rebuilds from IndexedDB on start (ADR-008).

## ADR-004 — Service worker as a stateless router; the queue is in IndexedDB

**Decision.** The worker holds no state. Ingestion = hash + URL-normalise + one Dexie write + enqueue a job, then poke the offscreen doc. Jobs are rows (`queued → running → done/failed`, `attempts`); on start, `running` rows are reset to `queued` (crash recovery); failures retry up to 3 times with backoff, then mark the page `failed`. Jobs are coalesced per page.
**Trade-off.** Slight latency before a page becomes searchable; in exchange, browsing is never blocked and a browser restart mid-embedding loses nothing.

## ADR-005 — Local embeddings: all-MiniLM-L6-v2, int8, 384 dims

**Decision.** `Xenova/all-MiniLM-L6-v2` quantised (`q8`) via Transformers.js/ONNX-WASM, single-threaded.
**Why.** ~23 MB, small vectors (1.5 KB/chunk), good English retrieval, runs with no server. Measured: 0.14–0.65 s to embed a 1 500-word page (Node; varies with machine load), ~2–3 ms per query.
**Alternatives.** Bigger models (better quality, 5–20× slower/larger); WebGPU (not universally available, adds failure modes); a hosted embeddings API (sends every page off-device).
**Trade-off.** English-centric. The model was trained on sequences of up to 256 word-pieces, while our ~450-estimated-token chunks are longer. In the chunk-size ablation 450 still scored best on this corpus (evidence hit@5 98.7% vs 93.3% at 200 and 97.3% at 800), but a ~256-token target is worth re-testing on a larger corpus.

## ADR-006 — Hybrid retrieval with Reciprocal Rank Fusion

**Decision.** BM25 (MiniSearch) + cosine over embeddings, fused with RRF (`k=60`), each retriever contributing 50 candidates.
**Why RRF.** It is rank-based, so BM25 scores and cosine similarities need no calibration/normalisation, and it has one near-irrelevant hyperparameter (the k-ablation in the README shows ±0).
**Measured.** On paraphrased questions BM25 alone misses (evidence hit@5 89%), vectors alone are good (89%), and the hybrid reaches 97%. On a _small, topically distinct_ corpus MRR is a wash between vector-only and hybrid (see README for the honest numbers).
**Alternatives.** Weighted score sum (needs normalisation); cross-encoder reranking (better, costs latency and another model).

## ADR-007 — Brute-force vector search, no ANN index

**Decision.** `VectorIndex` scans all vectors (dot product on L2-normalised vectors) with a top-k insertion list.
**Why.** 10 000 chunks × 384 float32 = 15 MB and a full scan takes ~6–8 ms (README). HNSW would add build time, memory and complexity for no user-visible gain below ~100k chunks.
**Revisit when.** p95 vector latency exceeds ~50 ms (≈100k+ chunks) — the `VectorIndex` interface is the seam.

## ADR-008 — Rebuild the BM25 index at startup instead of persisting it

**Decision.** On offscreen start, read pages + chunks from IndexedDB and rebuild MiniSearch in memory (≈0.4–0.55 ms/chunk → 4–5.5 s at 10k chunks, off the critical path).
**Alternative.** Serialise MiniSearch to IndexedDB (faster cold start) — but then two sources of truth must be kept consistent through deletes, re-chunking and crashes.
**Trade-off.** Slower cold start for a much simpler consistency story: IndexedDB is the single source of truth and the index is a cache.

## ADR-009 — Identity: normalised URL, then content hash

**Decision.** A page's identity is its normalised URL (strip `utm_*`/`fbclid`/… params, fragment, `www.`, default ports; sort params; trim trailing slash; honour `<link rel=canonical>` **only if same-site**, since it is page-controlled input). Same URL + same text hash → append a visit. Same URL + different hash → replace text and re-embed. Different URL + same hash (AMP/print/mirrors) → merge as a visit.
**Why.** Re-reading must not create duplicates or re-spend embedding time, and a stale index must never serve outdated text.
**Trade-off.** Whitespace/case-insensitive hash means trivially reflowed pages dedupe, but a one-word edit triggers a full re-embed (chunk-level diffing is a possible optimisation).

## ADR-010 — BM25 query preprocessing, driven by a benchmark

**Context.** The first benchmark showed BM25 at 10 000 chunks had p50 133 ms / p95 746 ms — failing the 300 ms target — because MiniSearch's `prefix + fuzzy` expansion explodes on long natural-language questions.
**Decision.** Drop stopwords from the query, apply prefix matching only to the last term (type-ahead semantics), and fuzzy matching only to terms ≥ 6 chars.
**Result.** BM25 p50 ≈4–7 ms / p95 ≈12–17 ms at 10k chunks (hybrid p50 ≈13–17 / p95 ≈24–31 ms across runs), and BM25 _quality improved_ (MRR 0.835 → 0.874) because stopword noise no longer matches everything.

## ADR-011 — One privacy gate, enforced before extraction

**Decision.** `decideCapture()` is the only place capture policy lives; it is pure and unit-tested. The service worker re-checks every capture (the content script is not trusted for policy, incognito status comes from the message sender), and the content script asks permission _before_ reading the DOM. `"incognito": "not_allowed"` makes incognito a hard platform guarantee. Auto-capture is **off by default**.
**Trade-off.** The sensitive-host patterns (`bank`, `login.`, …) occasionally block a harmless site and, unlike the blocklist, cannot be overridden by the user. That is deliberate: a false block costs one missing page, while a false allow could store a bank page.

## ADR-012 — Pluggable LLM provider; OpenAI-compatible first

**Decision.** `LLMProvider.chat(messages, {tools})` with an `OpenAICompatibleProvider` (Groq, OpenAI, or any custom base URL such as Ollama/LM Studio). Retries with backoff on 429/5xx/network honouring `Retry-After`; typed `LLMError` kinds (`auth`, `rate_limit`, …); the key never appears in errors.
**Alternatives.** Vendor SDKs (bundle weight, MV3 friction); further provider adapters are a small addition behind the same interface but are not implemented yet.

## ADR-013 — Grounding policy: no citation, no answer

**Decision.** Prompts require `[n]` citations tied to numbered sources and the literal token `NOT_FOUND` when the sources don't support an answer. Code enforces it: an answer with zero _valid_ citations is replaced by an honest "couldn't find this" message; hallucinated citation numbers are dropped; with no retrieved passages the LLM is not called at all. Retrieved text is delimited and the prompt says to ignore instructions inside it (prompt-injection hygiene).
**Trade-off.** Occasionally a correct but uncited answer is suppressed. For a memory tool, a wrong-but-confident answer is worse than "not found".

## ADR-014 — The agent: a capped tool loop with a shared citation registry

**Decision.** `runAgent` loops model → tool calls → results, max 6 executed tool calls (+3 iterations of slack), after which tools are withdrawn and the model must answer. Tool errors, unknown tools and malformed arguments are returned to the model as `ERROR:` strings, never thrown. Every tool registers pages in a `CitationRegistry` so `[n]` is stable across calls; each step is emitted live (`onStep`) for the trace UI; tools take a `reason` argument shown in the trace. The agent runs in the side panel; closing the panel cancels it (acceptable: it is an interactive feature).
**Alternatives.** Run in the service worker (killed mid-loop), or in the offscreen document (extra plumbing for streaming the trace).

## ADR-015 — Settings in `chrome.storage.local`, not Dexie

**Decision.** Settings (including the API key) live in `chrome.storage.local`, so content scripts and the worker can read them cheaply and the key is isolated from bulk data export.
**Deviation.** The original brief listed `settings` as a Dexie table.

## ADR-016 — Evaluation design

**Decision.** A frozen corpus of 76 Wikipedia articles (CC BY-SA, reproducible, shareable) across data engineering, AI and general topics; 75 answerable questions (half deliberately paraphrased to avoid shared vocabulary) and 12 unanswerable ones. Each answerable question names its source page(s) **and an evidence phrase that must literally occur there** — a test fails if ground truth rots. Metrics: page-level recall@5/@10 and MRR, plus _chunk-level_ evidence hit@k, which is stricter (the right chunk, not merely the right page). Ablations on chunk size and RRF k.
**Limits (be upfront in interviews).** Pages are topically distinct, so page recall saturates; the sharper signal is evidence hit@k and MRR on paraphrases. Answer-level metrics need an LLM key and an LLM judge, which is itself fallible — hence the judge prompt is in the repo and a manual spot-check procedure is documented.

## ADR-017 — ONNX runtime bundled locally; no CDN

**Context.** Transformers.js defaults to loading the ONNX WASM runtime from jsDelivr; MV3 forbids remotely hosted code.
**Decision.** Copy `ort-wasm-simd-threaded.{mjs,wasm}` into the extension, point `wasmPaths` at `chrome.runtime.getURL(...)`, disable the blob-URL WASM cache (blocked by extension CSP), use one thread (no cross-origin isolation ⇒ no `SharedArrayBuffer`), and allow only `'wasm-unsafe-eval'` in the CSP.
**Trade-off.** The unpacked extension is ≈41 MB (a second ~27 MB WASM variant is pulled in by the bundler and is currently unused — a size optimisation to do before store submission).

## ADR-018 — Broad host permissions

**Decision.** `http://*/*` + `https://*/*` — identical in scope to the content script that must run on any article — and it lets the side panel call the LLM API without CORS surprises.
**Trade-off.** The Web Store warns about "read all your data on all websites". Mitigations: `docs/PRIVACY.md`, auto-capture off by default, the pre-extraction permission check, and per-read consent for open tabs. A future version could use `optional_host_permissions` and request access per site.
