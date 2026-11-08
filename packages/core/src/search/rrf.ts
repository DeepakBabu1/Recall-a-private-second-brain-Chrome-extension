/**
 * Reciprocal Rank Fusion: score(d) = Σ_lists weight / (k + rank_in_list(d)), ranks 1-based.
 * Rank-based, so BM25 scores and cosine similarities never need to be put on the same scale.
 * k=60 is the value from the original Cormack et al. paper.
 */
export function reciprocalRankFusion(
  rankedLists: string[][],
  opts: { k?: number; weights?: number[] } = {},
): { id: string; score: number }[] {
  const k = opts.k ?? 60;
  const scores = new Map<string, number>();
  rankedLists.forEach((list, li) => {
    const w = opts.weights?.[li] ?? 1;
    const seen = new Set<string>();
    list.forEach((id, i) => {
      if (seen.has(id)) return; // a doc only counts once per list
      seen.add(id);
      scores.set(id, (scores.get(id) ?? 0) + w / (k + i + 1));
    });
  });
  return [...scores.entries()]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}
