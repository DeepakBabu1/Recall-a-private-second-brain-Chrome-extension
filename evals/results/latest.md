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