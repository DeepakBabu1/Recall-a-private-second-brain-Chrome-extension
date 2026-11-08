export const EMBEDDING_MODEL = 'Xenova/all-MiniLM-L6-v2';
export const EMBEDDING_DIMS = 384;

export interface Embedder {
  readonly dims: number;
  embed(texts: string[]): Promise<Float32Array[]>;
}

/** Minimal shape of the Transformers.js feature-extraction pipeline output. */
interface TensorLike {
  data: Float32Array | number[];
  dims: number[];
}
type FeatureExtractor = (
  input: string | string[],
  opts: { pooling: 'mean'; normalize: boolean },
) => Promise<TensorLike>;

/**
 * Wraps an already-created Transformers.js `feature-extraction` pipeline.
 * The pipeline is injected so `core` stays free of the heavy dependency and bundler concerns:
 * the extension and the eval harness each construct it with their own environment settings.
 */
export function createTransformersEmbedder(extractor: FeatureExtractor, batchSize = 16): Embedder {
  return {
    dims: EMBEDDING_DIMS,
    async embed(texts) {
      const out: Float32Array[] = [];
      for (let i = 0; i < texts.length; i += batchSize) {
        const batch = texts.slice(i, i + batchSize);
        const t = await extractor(batch, { pooling: 'mean', normalize: true });
        const dim = t.dims[t.dims.length - 1]!;
        const data = t.data instanceof Float32Array ? t.data : Float32Array.from(t.data);
        for (let j = 0; j < batch.length; j++) out.push(data.slice(j * dim, (j + 1) * dim));
      }
      return out;
    },
  };
}
