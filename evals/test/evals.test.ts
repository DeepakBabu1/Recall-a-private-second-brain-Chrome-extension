import { describe, expect, it } from 'vitest';
import {
  loadCorpus,
  loadQuestions,
  mean,
  percentile,
  recallAtK,
  reciprocalRank,
  validateQuestions,
  isAnswerable,
} from '../src/lib';

describe('metrics', () => {
  it('recall@k counts expected pages in the top k', () => {
    expect(recallAtK(['a', 'b', 'c'], ['b', 'z'], 2)).toBe(0.5);
    expect(recallAtK(['a', 'b', 'c'], ['c'], 2)).toBe(0);
    expect(recallAtK(['a'], ['a'], 5)).toBe(1);
  });
  it('MRR uses the first relevant rank', () => {
    expect(reciprocalRank(['x', 'y', 'a'], ['a'])).toBeCloseTo(1 / 3);
    expect(reciprocalRank(['x'], ['a'])).toBe(0);
  });
  it('mean and percentile', () => {
    expect(mean([1, 2, 3])).toBe(2);
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([], 95)).toBe(0);
  });
});

describe('eval dataset', () => {
  const corpus = loadCorpus();
  const questions = loadQuestions();
  it('has the required size and mix', () => {
    expect(corpus.length).toBeGreaterThanOrEqual(50);
    expect(questions.filter(isAnswerable).length).toBeGreaterThanOrEqual(50);
    expect(questions.filter((q) => !isAnswerable(q)).length).toBeGreaterThanOrEqual(10);
  });
  it('every answerable question has valid, verifiable ground truth', () => {
    expect(validateQuestions(corpus, questions)).toEqual([]);
  });
});
