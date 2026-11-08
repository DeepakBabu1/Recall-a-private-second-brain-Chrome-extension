_Generated 2026-11-08 on 76 Wikipedia pages (1107 chunks), 75 answerable + 12 unanswerable questions. Embeddings: all-MiniLM-L6-v2 (q8)._

#### Retrieval (all answerable questions)

| Retriever | Page recall@5 | Page recall@10 | MRR | Evidence hit@5 | Evidence hit@10 | Search p50 / p95 (ms) |
|---|---|---|---|---|---|---|
| BM25 only | 97.3% | 100.0% | 0.874 | 93.3% | 97.3% | 1.09 / 3.75 |
| Vector only | 100.0% | 100.0% | 0.928 | 94.7% | 98.7% | 0.54 / 1.21 |
| Hybrid (RRF) | 100.0% | 100.0% | 0.922 | 98.7% | 98.7% | 1.66 / 7.64 |

#### Retrieval — keyword questions (n=38)

| Retriever | Page recall@5 | Page recall@10 | MRR | Evidence hit@5 | Evidence hit@10 | Search p50 / p95 (ms) |
|---|---|---|---|---|---|---|
| BM25 only | 100.0% | 100.0% | 0.982 | 97.4% | 100.0% | 0.59 / 1.49 |
| Vector only | 100.0% | 100.0% | 1.000 | 100.0% | 100.0% | 0.52 / 0.84 |
| Hybrid (RRF) | 100.0% | 100.0% | 0.987 | 100.0% | 100.0% | 1.01 / 2.27 |

#### Retrieval — paraphrase questions (n=37)

| Retriever | Page recall@5 | Page recall@10 | MRR | Evidence hit@5 | Evidence hit@10 | Search p50 / p95 (ms) |
|---|---|---|---|---|---|---|
| BM25 only | 94.6% | 100.0% | 0.762 | 89.2% | 94.6% | 1.05 / 2.41 |
| Vector only | 100.0% | 100.0% | 0.855 | 89.2% | 97.3% | 0.44 / 0.71 |
| Hybrid (RRF) | 100.0% | 100.0% | 0.856 | 97.3% | 97.3% | 2.20 / 4.25 |

Query embedding cost (not included above): p50 2.51 ms, p95 8.93 ms (Node/onnxruntime-node).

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

_Not run: set `GROQ_API_KEY` or `OPENAI_API_KEY` and re-run `npm run eval`._