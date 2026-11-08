import Dexie from 'dexie';
import type { Table } from 'dexie';
import type { Chunk, Conversation, Job, Page, PageRepo } from '@recall/core';

export class RecallDB extends Dexie {
  pages!: Table<Page, string>;
  chunks!: Table<Chunk, string>;
  jobs!: Table<Job, string>;
  conversations!: Table<Conversation, string>;

  constructor() {
    super('recall');
    this.version(1).stores({
      pages: 'id, canonicalUrl, contentHash, domain, lastSeenAt, status',
      chunks: 'id, pageId, [pageId+chunkIndex]',
      jobs: 'id, status, pageId, createdAt',
      conversations: 'id, updatedAt',
    });
  }
}

export const db = new RecallDB();

export const dexiePageRepo: PageRepo = {
  getByCanonicalUrl: (url) => db.pages.where('canonicalUrl').equals(url).first(),
  getByContentHash: (hash) => db.pages.where('contentHash').equals(hash).first(),
  put: async (page) => {
    await db.pages.put(page);
  },
};

/** Remove a page and everything derived from it. Chunks and page go in one transaction. */
export async function deletePageData(pageId: string): Promise<void> {
  await db.transaction('rw', db.pages, db.chunks, db.jobs, async () => {
    await db.chunks.where('pageId').equals(pageId).delete();
    await db.jobs.where('pageId').equals(pageId).delete();
    await db.pages.delete(pageId);
  });
}

export async function enqueueJob(type: Job['type'], pageId: string): Promise<void> {
  // Coalesce: one queued job of a type per page is enough.
  const existing = await db.jobs
    .where('pageId')
    .equals(pageId)
    .filter((j) => j.type === type && j.status === 'queued')
    .first();
  if (existing) return;
  await db.jobs.put({
    id: crypto.randomUUID(),
    type,
    pageId,
    status: 'queued',
    attempts: 0,
    createdAt: Date.now(),
  });
}
