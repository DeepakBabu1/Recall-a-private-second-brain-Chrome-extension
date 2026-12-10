// Builds public/demo-pages.json from the frozen eval corpus (Wikipedia, CC BY-SA 4.0).
import { readFileSync, writeFileSync } from 'node:fs';
const corpus = JSON.parse(readFileSync(new URL('../../../evals/corpus/corpus.json', import.meta.url), 'utf8'));
const ids = ['apache-kafka','apache-spark','apache-parquet','apache-iceberg','data-lake','extract-transform-load','star-schema','cap-theorem','change-data-capture','retrieval-augmented-generation','vector-database','okapi-bm25','word-embedding','transformer-deep-learning','hierarchical-navigable-small-world','cosine-similarity','bloom-filter','bitcoin','world-wide-web'];
const MAX_WORDS = 1200;
const pages = ids.map((id) => {
  const p = corpus.find((c) => c.id === id);
  if (!p) throw new Error('missing ' + id);
  return { url: p.url, canonicalHref: null, title: p.title, byline: 'Wikipedia (CC BY-SA 4.0)', text: p.text.split(/\s+/).slice(0, MAX_WORDS).join(' ') };
});
writeFileSync(new URL('../public/demo-pages.json', import.meta.url), JSON.stringify(pages));
console.log('demo pages:', pages.length);
