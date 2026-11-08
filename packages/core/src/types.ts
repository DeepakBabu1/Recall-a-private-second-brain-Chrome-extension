export type PageStatus = 'pending' | 'indexed' | 'failed';

export interface Page {
  id: string;
  url: string;
  canonicalUrl: string;
  title: string;
  domain: string;
  byline?: string;
  firstSeenAt: number;
  lastSeenAt: number;
  visitTimestamps: number[];
  contentHash: string;
  text: string;
  wordCount: number;
  status: PageStatus;
  /** Set when status === 'failed'. Never contains page content. */
  error?: string;
}

export interface Chunk {
  id: string;
  pageId: string;
  chunkIndex: number;
  text: string;
  tokenCount: number;
  embedding?: Float32Array;
  createdAt: number;
}

export type JobType = 'embed_page' | 'reindex' | 'delete_page';
export type JobStatus = 'queued' | 'running' | 'done' | 'failed';

export interface Job {
  id: string;
  type: JobType;
  pageId: string;
  status: JobStatus;
  attempts: number;
  error?: string;
  createdAt: number;
}

export interface SearchFilters {
  /** Epoch ms, inclusive. A page matches if ANY of its visits falls in [dateFrom, dateTo]. */
  dateFrom?: number;
  dateTo?: number;
  /** Matches the domain or any subdomain of it. */
  domain?: string;
}

export type SearchMode = 'bm25' | 'vector' | 'hybrid';

export interface SearchHit {
  chunkId: string;
  pageId: string;
  chunkIndex: number;
  text: string;
  title: string;
  url: string;
  domain: string;
  lastSeenAt: number;
  score: number;
  /** 1-based rank in each retriever, if the chunk appeared there. */
  bm25Rank?: number;
  vectorRank?: number;
}

export interface Citation {
  n: number;
  pageId: string;
  url: string;
  title: string;
}

export interface AgentStep {
  kind: 'tool_call' | 'tool_result' | 'final' | 'error';
  tool?: string;
  args?: Record<string, unknown>;
  reason?: string;
  /** Short human-readable summary; never the full tool output. */
  summary?: string;
  at: number;
}

export interface ConversationTurn {
  role: 'user' | 'assistant';
  content: string;
  citations?: Citation[];
  trace?: AgentStep[];
  at: number;
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  turns: ConversationTurn[];
}
