export function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i]! * b[i]!;
  return s;
}

export function normalize(v: Float32Array): Float32Array {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i]! * v[i]!;
  n = Math.sqrt(n) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i]! / n;
  return out;
}

export function cosine(a: Float32Array, b: Float32Array): number {
  let d = 0,
    na = 0,
    nb = 0;
  for (let i = 0; i < a.length; i++) {
    d += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return d / (Math.sqrt(na) * Math.sqrt(nb) || 1);
}

/**
 * Brute-force vector index. Embeddings are L2-normalised on insert so cosine == dot product.
 * 10k × 384 floats ≈ 15 MB and a full scan takes a few ms; see docs/DECISIONS.md (ADR-007).
 */
export class VectorIndex {
  private vectors = new Map<string, Float32Array>();

  get size(): number {
    return this.vectors.size;
  }

  add(id: string, embedding: Float32Array): void {
    this.vectors.set(id, normalize(embedding));
  }

  remove(id: string): void {
    this.vectors.delete(id);
  }

  has(id: string): boolean {
    return this.vectors.has(id);
  }

  search(
    query: Float32Array,
    k: number,
    accept?: (id: string) => boolean,
  ): { id: string; score: number }[] {
    const q = normalize(query);
    // Maintain a small sorted top-k list instead of sorting everything.
    const top: { id: string; score: number }[] = [];
    for (const [id, v] of this.vectors) {
      if (accept && !accept(id)) continue;
      const score = dot(q, v);
      if (top.length < k || score > top[top.length - 1]!.score) {
        let i = top.length;
        while (i > 0 && top[i - 1]!.score < score) i--;
        top.splice(i, 0, { id, score });
        if (top.length > k) top.pop();
      }
    }
    return top;
  }
}
