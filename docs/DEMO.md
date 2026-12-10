# Demo & presentation guide

A 7–8 minute live demo plus a 5-minute Q&A. Everything below works offline except the LLM call.

## Before you present (10 minutes, once)

1. `npm install` then `npm run build` (≈10 s).
2. Chrome → `chrome://extensions` → enable **Developer mode** → **Load unpacked** → choose
   `packages/extension/dist`. Pin the Recall icon.
3. Open the side panel (click the icon) → **Settings** → provider **Groq**, paste your key,
   model `openai/gpt-oss-120b` → **Save**.
4. **Library** → **Load demo data (19 sample articles)**. Wait until the header reads
   `19 pages · ~150 chunks indexed` (first run also downloads the 23 MB embedding model once; after that
   it is cached and works offline).
5. Do one practice question so the model and the LLM connection are warm.

Fallback if the network fails on stage: the screenshots in `docs/screenshots/demo-*.png`
show the real answers from the live run.

## Rate-limit warning (important on stage)

A free Groq key allows **8 000 tokens per minute**. One cited answer uses ~4–6k tokens, so asking two
questions back-to-back makes the second one pause (~up to a minute) while the client waits and retries
automatically. Plan for it: **leave ~60 s between Ask questions** (use that time to talk, or demo
Search/Library in between), or ask your questions in the order of the script below. Searching is local
and has no limit. A paid/Dev-tier key removes the wait.

## The story (what to say)

> "You read hundreds of articles and forget where you saw things. Browser history only searches
> titles. Cloud AI memory tools want your whole history on their servers. Recall is a private
> second brain: it indexes what you read **on your own machine**, and answers questions with
> citations — or says it doesn't know."

## Live script

| # | Do this | Say this |
|---|---------|----------|
| 1 | **Settings** tab: show auto-capture **off by default**, blocklist, "Delete everything", Export. | "Privacy first. Nothing is captured until I opt in, banks/mail/health are never captured, incognito is blocked by the browser itself." |
| 2 | **Library**: show the 19 pages, chunk count. | "These are indexed locally: chunked, embedded with a 23 MB model running in the browser — no server." |
| 3 | **Search** tab: type `how do I find similar vectors quickly` (no shared keywords with the article titles). Point at the `kw #` / `sem #` badges. | "Hybrid search: keyword BM25 plus semantic vectors, fused with Reciprocal Rank Fusion. The semantic side finds it even though the words differ." |
| 4 | Search `idempotent` or `Kafka` in **Keyword** mode, then **Semantic** mode. | "Each retriever has strengths; hybrid is best — I measured it (slide: 98.7 % vs 93.3 %)." |
| 5 | **Ask** tab: *"Explain how HNSW works and why vector databases use it."* Expand the **trace**. | "It's an agent: it decides to call `search_history`, reads the results, and answers. The trace shows each tool call and why." |
| 6 | Click a **[1]** citation. | "Every claim links to the source page, so you can verify." |
| 7 | Ask: *"What did I read about Italian pasta recipes?"* | "It refuses to guess. If no citation supports an answer, the code replaces it with 'not found'." |
| 8 | Ask: *"Which of my articles explain BM25 and word embeddings, and how do they differ?"* | "It searches twice, once per side, and cites both." |
| 9 | Open a real article in another tab → **Library → Save this page** → watch it appear. | "In real use, you save pages or turn on auto-capture, with dwell-time so bounces aren't stored." |
| 10 | (Optional) Settings → **Delete everything**. | "One click wipes it all." |

## Numbers to quote (all reproducible: `npm run eval`, `npm run bench`)

- 76-page frozen Wikipedia corpus, 75 answerable + 12 unanswerable questions, evidence phrases machine-verified.
- Chunk-level evidence hit@5: **BM25 93.3 % → Vector 94.7 % → Hybrid 98.7 %**.
- Paraphrased questions: BM25 89.2 %, vector 89.2 %, **hybrid 97.3 %**.
- 10 000 chunks: hybrid search **p50 ≈ 13 ms, p95 ≈ 24 ms**; embedding a page 0.14–0.65 s.
- 78 unit tests, 33 mock-LLM end-to-end browser checks, plus a live run against real Groq (`npm run e2e:live`).

## Likely questions

| Question | Answer |
|----------|--------|
| Why not just send everything to ChatGPT? | Privacy and cost: only the retrieved passages (≤ ~6 chunks) leave the machine, and only when you ask. |
| Why hybrid, not just vectors? | Vectors miss exact terms/IDs; BM25 misses paraphrases. Measured: hybrid wins on both. |
| Why RRF? | Rank-based: no score calibration between BM25 and cosine; one hyper-parameter, insensitive (±0 in k ablation). |
| Why brute-force vector search? | 10 k chunks scan in ~7 ms. HNSW only pays off past ~100 k. Interface is the seam to swap. |
| How do you stop hallucinations? | Citations required by the prompt **and** enforced in code; no valid citation → "not found"; retrieved text is delimited and treated as untrusted. |
| What happens when Chrome kills the service worker (MV3)? | Worker is stateless; durable job queue in IndexedDB; heavy work in an offscreen document; crash recovery re-queues running jobs. |
| What are the limits? | English-centric model, small corpus, LLM-judge metrics are fallible, broad host permission. See `docs/DECISIONS.md`. |
| What next? | Phase 7: metadata-only sync and an Airflow DAG for nightly re-index/quality reports; chunk-diff re-embedding; per-site permissions. |
