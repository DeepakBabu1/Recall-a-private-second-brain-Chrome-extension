import { describe, expect, it } from 'vitest';
import { buildJudgeInput, parseJudge } from '../src/judge';

describe('parseJudge', () => {
  it('parses plain JSON', () => {
    const r = parseJudge(
      '{"claims":[{"text":"a","cited":[1,2],"supported":true},{"text":"b","cited":[],"supported":false}]}',
    );
    expect(r).toEqual([
      { text: 'a', cited: [1, 2], supported: true },
      { text: 'b', cited: [], supported: false },
    ]);
  });
  it('tolerates code fences and surrounding prose', () => {
    const r = parseJudge(
      'Here you go:\n```json\n{"claims":[{"text":"a","cited":[1],"supported":true}]}\n```',
    );
    expect(r?.[0]?.supported).toBe(true);
  });
  it('treats anything other than literal true as unsupported', () => {
    expect(
      parseJudge('{"claims":[{"text":"a","cited":[1],"supported":"yes"}]}')?.[0]?.supported,
    ).toBe(false);
  });
  it('returns null for unusable output', () => {
    expect(parseJudge('I cannot do that')).toBeNull();
    expect(parseJudge('{"nope":1}')).toBeNull();
    expect(parseJudge('{broken')).toBeNull();
  });
  it('builds numbered source blocks', () => {
    expect(buildJudgeInput('ans [1]', [{ n: 1, title: 'T', text: 'body' }])).toContain(
      '[1] T\nbody',
    );
  });
});
