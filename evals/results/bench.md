_Run 2026-11-08; Node v26.13.0, win32; 87 queries x3 per size; top-10 results; ms._

| Chunks | Index build (ms) | Vectors (MB) | BM25 p50/p95 | Vector p50/p95 | Hybrid p50/p95 | Hybrid + date filter p50/p95 |
|---|---|---|---|---|---|---|
| 1000 | 340 | 1.5 | 0.92 / 3.13 | 0.57 / 0.97 | 1.63 / 3.79 | 1.54 / 3.76 |
| 5000 | 2317 | 7.7 | 3.58 / 8.55 | 4.62 / 5.77 | 8.24 / 13.27 | 6.31 / 11.05 |
| 10000 | 4229 | 15.4 | 3.82 / 11.54 | 6.19 / 11.27 | 13.07 / 23.51 | 13.67 / 23.2 |

Indexing one ~1500-word page (4.2 chunks): chunking 0.13 ms, embedding 136 ms mean / 229 ms p95 (Node, int8 MiniLM). Query embedding is measured separately in the eval report.