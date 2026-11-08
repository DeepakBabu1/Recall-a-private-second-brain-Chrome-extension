export const STOPWORDS = new Set(
  (
    'a an and are as at be but by for from has have how i if in into is it its of on or that the ' +
    'their then there these they this to was were what when where which who why will with you your ' +
    'about did do does me my we our can could should would read last week month year'
  ).split(' '),
);

/** Cheap token estimate (~4 chars/token for English). Good enough for chunk budgeting. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function countWords(text: string): number {
  const m = text.trim().match(/\S+/g);
  return m ? m.length : 0;
}

export function queryTerms(query: string): string[] {
  return (query.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'-]*/gu) ?? []).filter(
    (t) => t.length > 1 && !STOPWORDS.has(t),
  );
}

export interface Snippet {
  text: string;
  /** [start, end) offsets into `text` of matched query terms. */
  ranges: [number, number][];
}

/** Window of `length` chars around the first match, with match ranges for highlighting. */
export function makeSnippet(text: string, query: string, length = 220): Snippet {
  const terms = queryTerms(query);
  const flat = text.replace(/\s+/g, ' ');
  const lower = flat.toLowerCase();
  let first = -1;
  for (const t of terms) {
    const i = lower.indexOf(t);
    if (i >= 0 && (first < 0 || i < first)) first = i;
  }
  let start = first < 0 ? 0 : Math.max(0, first - Math.floor(length / 4));
  if (start > 0) {
    const sp = flat.indexOf(' ', start);
    if (sp >= 0 && sp - start < 20) start = sp + 1;
  }
  const end = Math.min(flat.length, start + length);
  const prefix = start > 0 ? '… ' : '';
  const suffix = end < flat.length ? ' …' : '';
  const out = prefix + flat.slice(start, end) + suffix;
  const outLower = out.toLowerCase();
  const ranges: [number, number][] = [];
  for (const t of terms) {
    let from = 0;
    for (;;) {
      const i = outLower.indexOf(t, from);
      if (i < 0) break;
      ranges.push([i, i + t.length]);
      from = i + t.length;
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  return { text: out, ranges: merged };
}
