import { describe, expect, it } from 'vitest';
import { MemoryPageRepo, ingestPage, normalizeUrl, contentHash } from '../src';

describe('normalizeUrl', () => {
  it('strips tracking params, fragment, www and trailing slash', () => {
    expect(normalizeUrl('https://www.Example.com/a/b/?utm_source=x&fbclid=1&id=2#top')).toBe(
      'https://example.com/a/b?id=2',
    );
  });
  it('sorts query params so order does not matter', () => {
    expect(normalizeUrl('https://a.com/p?b=2&a=1')).toBe(normalizeUrl('https://a.com/p?a=1&b=2'));
  });
  it('drops default ports', () => {
    expect(normalizeUrl('https://a.com:443/x')).toBe('https://a.com/x');
    expect(normalizeUrl('http://a.com:8080/x')).toBe('http://a.com:8080/x');
  });
  it('prefers a same-site canonical link', () => {
    expect(normalizeUrl('https://blog.a.com/p?x=1', 'https://blog.a.com/post/')).toBe(
      'https://blog.a.com/post',
    );
    expect(normalizeUrl('https://a.com/p', '/clean-path')).toBe('https://a.com/clean-path');
  });
  it('ignores a cross-site canonical (page-controlled input)', () => {
    expect(normalizeUrl('https://a.com/p', 'https://evil.com/p')).toBe('https://a.com/p');
  });
  it('ignores non-http canonicals and malformed urls', () => {
    expect(normalizeUrl('https://a.com/p', 'javascript:alert(1)')).toBe('https://a.com/p');
    expect(normalizeUrl('not a url')).toBe('not a url');
  });
  it('keeps the root slash', () => {
    expect(normalizeUrl('https://a.com/')).toBe('https://a.com/');
  });
});

const body = (s: string) => Array(40).fill(s).join(' ');
let n = 0;
const opts = (now: number) => ({ now, newId: () => `p${++n}` });

describe('ingestPage dedup', () => {
  it('creates, then records a revisit for unchanged content', async () => {
    const repo = new MemoryPageRepo();
    const a = await ingestPage(
      repo,
      { url: 'https://a.com/x?utm_medium=1', title: 'T', text: body('hello world') },
      opts(1000),
    );
    expect(a.action).toBe('created');
    const b = await ingestPage(
      repo,
      { url: 'https://a.com/x', title: 'T', text: body('hello  world') },
      opts(2000),
    );
    expect(b.action).toBe('revisit');
    expect(repo.pages.size).toBe(1);
    const page = [...repo.pages.values()][0]!;
    expect(page.visitTimestamps).toEqual([1000, 2000]);
    expect(page.firstSeenAt).toBe(1000);
    expect(page.lastSeenAt).toBe(2000);
  });

  it('marks changed content as updated and pending re-index', async () => {
    const repo = new MemoryPageRepo();
    await ingestPage(repo, { url: 'https://a.com/x', title: 'T', text: body('one') }, opts(1));
    const r = await ingestPage(
      repo,
      { url: 'https://a.com/x', title: 'T2', text: body('two') },
      opts(2),
    );
    expect(r.action).toBe('updated');
    expect(r.action === 'updated' && r.page.status).toBe('pending');
    expect(repo.pages.size).toBe(1);
  });

  it('merges identical content found at a different URL', async () => {
    const repo = new MemoryPageRepo();
    await ingestPage(repo, { url: 'https://a.com/x', title: 'T', text: body('same') }, opts(1));
    const r = await ingestPage(
      repo,
      { url: 'https://a.com/amp/x', title: 'T', text: body('same') },
      opts(2),
    );
    expect(r.action).toBe('revisit');
    expect(repo.pages.size).toBe(1);
  });

  it('rejects empty and too-short pages', async () => {
    const repo = new MemoryPageRepo();
    expect((await ingestPage(repo, { url: 'https://a.com', title: '', text: '  ' })).action).toBe(
      'rejected',
    );
    expect(
      (
        await ingestPage(
          repo,
          { url: 'https://a.com', title: '', text: 'few words' },
          { minWords: 50 },
        )
      ).action,
    ).toBe('rejected');
  });

  it('truncates huge pages and caps visit history', async () => {
    const repo = new MemoryPageRepo();
    const r = await ingestPage(
      repo,
      { url: 'https://a.com/h', title: 'H', text: 'word '.repeat(1000) },
      { maxChars: 100, maxVisits: 2 },
    );
    expect(r.action === 'created' && r.page.text.length).toBeLessThanOrEqual(100);
    await ingestPage(
      repo,
      { url: 'https://a.com/h', title: 'H', text: 'word '.repeat(1000) },
      { maxChars: 100, maxVisits: 2, now: 5 },
    );
    await ingestPage(
      repo,
      { url: 'https://a.com/h', title: 'H', text: 'word '.repeat(1000) },
      { maxChars: 100, maxVisits: 2, now: 6 },
    );
    expect([...repo.pages.values()][0]!.visitTimestamps).toEqual([5, 6]);
  });
});

describe('contentHash', () => {
  it('ignores whitespace and case, differs on content', async () => {
    expect(await contentHash('Hello   World')).toBe(await contentHash('hello world'));
    expect(await contentHash('a')).not.toBe(await contentHash('b'));
  });
});
