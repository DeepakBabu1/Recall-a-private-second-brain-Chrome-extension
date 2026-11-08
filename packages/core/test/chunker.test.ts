import { describe, expect, it } from 'vitest';
import { chunkText, estimateTokens } from '../src';

const para = (i: number, words = 60) =>
  `Paragraph ${i}. ` + Array.from({ length: words }, (_, k) => `w${i}x${k}`).join(' ') + '.';

describe('chunkText', () => {
  it('returns nothing for empty input', () => {
    expect(chunkText('  \n\n ')).toEqual([]);
  });

  it('keeps a short document as one chunk', () => {
    const c = chunkText(para(1, 20));
    expect(c).toHaveLength(1);
    expect(c[0]!.chunkIndex).toBe(0);
  });

  it('respects the size budget and indexes sequentially', () => {
    const text = Array.from({ length: 30 }, (_, i) => para(i)).join('\n\n');
    const chunks = chunkText(text);
    expect(chunks.length).toBeGreaterThan(1);
    chunks.forEach((c, i) => {
      expect(c.chunkIndex).toBe(i);
      expect(c.tokenCount).toBeLessThanOrEqual(520 + 60);
    });
  });

  it('overlaps consecutive chunks', () => {
    const text = Array.from({ length: 20 }, (_, i) => para(i)).join('\n\n');
    const [a, b] = chunkText(text);
    const tail = a!.text.split(' ').slice(-3).join(' ');
    expect(b!.text).toContain(tail);
    // the overlap is at the very start of the next chunk and is bounded (~50 tokens)
    expect(b!.text.indexOf(tail)).toBeLessThan(250);
  });

  it('never loses content (every paragraph appears in some chunk)', () => {
    const paras = Array.from({ length: 15 }, (_, i) => para(i));
    const joined = chunkText(paras.join('\n\n'))
      .map((c) => c.text)
      .join('\n');
    for (const p of paras) expect(joined).toContain(p);
  });

  it('splits an oversized paragraph on sentences', () => {
    const sentence = 'This is a sentence about data pipelines. ';
    const chunks = chunkText(sentence.repeat(200), {
      targetTokens: 100,
      maxTokens: 120,
      overlapTokens: 10,
    });
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) expect(estimateTokens(c.text)).toBeLessThanOrEqual(135);
  });

  it('hard-splits a single giant token run without hanging', () => {
    const chunks = chunkText(('x'.repeat(30) + ' ').repeat(500), {
      targetTokens: 50,
      maxTokens: 60,
      overlapTokens: 5,
    });
    expect(chunks.length).toBeGreaterThan(5);
  });

  it('does not emit an overlap-only trailing chunk', () => {
    const text = Array.from({ length: 12 }, (_, i) => para(i)).join('\n\n');
    const chunks = chunkText(text);
    const last = chunks[chunks.length - 1]!;
    const prev = chunks[chunks.length - 2]!;
    expect(last.text).not.toBe(prev.text.slice(-last.text.length));
  });
});
