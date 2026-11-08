import { contentHash } from './hash';
import { countWords } from './text';
import type { Page } from './types';
import { getDomain, normalizeUrl } from './url';

/** Storage port. Dexie implements it in the extension; MemoryPageRepo in tests/evals. */
export interface PageRepo {
  getByCanonicalUrl(canonicalUrl: string): Promise<Page | undefined>;
  getByContentHash(hash: string): Promise<Page | undefined>;
  put(page: Page): Promise<void>;
}

export interface CapturedPage {
  url: string;
  canonicalHref?: string | null;
  title: string;
  byline?: string | null;
  text: string;
}

export type IngestResult =
  | { action: 'created'; page: Page; needsIndex: true }
  | { action: 'updated'; page: Page; needsIndex: true }
  | { action: 'revisit'; page: Page; needsIndex: false }
  | { action: 'rejected'; reason: 'empty' | 'too_short' };

export interface IngestOptions {
  now?: number;
  minWords?: number;
  /** Visit list is capped so a page opened daily for years stays small. */
  maxVisits?: number;
  newId?: () => string;
  /** Pages over this many characters are truncated (huge-page protection). */
  maxChars?: number;
}

export async function ingestPage(
  repo: PageRepo,
  input: CapturedPage,
  opts: IngestOptions = {},
): Promise<IngestResult> {
  const now = opts.now ?? Date.now();
  const maxChars = opts.maxChars ?? 400_000;
  const text = input.text.trim().slice(0, maxChars);
  if (!text) return { action: 'rejected', reason: 'empty' };
  const wordCount = countWords(text);
  if (wordCount < (opts.minWords ?? 1)) return { action: 'rejected', reason: 'too_short' };

  const canonicalUrl = normalizeUrl(input.url, input.canonicalHref);
  const hash = await contentHash(text);
  const maxVisits = opts.maxVisits ?? 500;
  const addVisit = (p: Page): Page => ({
    ...p,
    lastSeenAt: now,
    visitTimestamps: [...p.visitTimestamps, now].slice(-maxVisits),
  });

  const byUrl = await repo.getByCanonicalUrl(canonicalUrl);
  if (byUrl) {
    if (byUrl.contentHash === hash) {
      const page = addVisit(byUrl);
      await repo.put(page);
      return { action: 'revisit', page, needsIndex: false };
    }
    // Same URL, new content: replace text and re-index.
    const page: Page = {
      ...addVisit(byUrl),
      title: input.title || byUrl.title,
      byline: input.byline ?? byUrl.byline,
      text,
      wordCount,
      contentHash: hash,
      status: 'pending',
      error: undefined,
    };
    await repo.put(page);
    return { action: 'updated', page, needsIndex: true };
  }

  // Different URL, identical content (mirrors, AMP, print views): merge instead of duplicating.
  const byHash = await repo.getByContentHash(hash);
  if (byHash) {
    const page = addVisit(byHash);
    await repo.put(page);
    return { action: 'revisit', page, needsIndex: false };
  }

  const page: Page = {
    id: opts.newId ? opts.newId() : crypto.randomUUID(),
    url: input.url,
    canonicalUrl,
    title: input.title.trim() || canonicalUrl,
    domain: getDomain(canonicalUrl),
    byline: input.byline ?? undefined,
    firstSeenAt: now,
    lastSeenAt: now,
    visitTimestamps: [now],
    contentHash: hash,
    text,
    wordCount,
    status: 'pending',
  };
  await repo.put(page);
  return { action: 'created', page, needsIndex: true };
}

export class MemoryPageRepo implements PageRepo {
  readonly pages = new Map<string, Page>();
  async getByCanonicalUrl(url: string) {
    return [...this.pages.values()].find((p) => p.canonicalUrl === url);
  }
  async getByContentHash(hash: string) {
    return [...this.pages.values()].find((p) => p.contentHash === hash);
  }
  async put(page: Page) {
    this.pages.set(page.id, page);
  }
}
