import type { ToolSpec } from '../llm/provider';
import { queryTerms } from '../text';
import type { SearchFilters, SearchHit } from '../types';

/** Everything the agent can touch. The extension implements this; tests/evals mock it. */
export interface AgentEnv {
  search(query: string, filters: SearchFilters, limit: number): Promise<SearchHit[]>;
  getPage(
    pageId: string,
  ): Promise<
    { id: string; title: string; url: string; text: string; lastSeenAt: number } | undefined
  >;
  listTabs(): Promise<{ tabId: number; title: string; url: string }[]>;
  /** Must ask the user for permission; resolve null when denied or unreadable. */
  readTab(tabId: number): Promise<{ title: string; url: string; text: string } | null>;
  pagesInRange(
    from: number,
    to: number,
  ): Promise<{ id: string; title: string; domain: string; url: string; lastSeenAt: number }[]>;
}

/** Assigns stable [n] numbers to pages so the model can cite them across tool calls. */
export class CitationRegistry {
  private items: { n: number; pageId: string; url: string; title: string }[] = [];
  register(p: { pageId: string; url: string; title: string }): number {
    const found = this.items.find((i) => i.pageId === p.pageId);
    if (found) return found.n;
    const n = this.items.length + 1;
    this.items.push({ n, ...p });
    return n;
  }
  all() {
    return [...this.items];
  }
  byN(n: number) {
    return this.items.find((i) => i.n === n);
  }
}

export interface AgentTool {
  spec: ToolSpec;
  /** Returns the text shown to the model. Throwing is allowed; the loop reports it as a tool error. */
  run(args: Record<string, unknown>): Promise<{ output: string; summary: string }>;
}

const REASON = {
  type: 'string',
  description: 'One short sentence: why you are calling this tool.',
};

export function parseDateArg(v: unknown, endOfDay = false): number | undefined {
  if (typeof v !== 'string' || !v.trim()) return undefined;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(v.trim());
  const t = Date.parse(dateOnly ? `${v.trim()}T00:00:00Z` : v);
  if (Number.isNaN(t)) throw new Error(`Invalid date "${v}". Use YYYY-MM-DD.`);
  return dateOnly && endOfDay ? t + 86_400_000 - 1 : t;
}

function str(args: Record<string, unknown>, key: string, required = false): string | undefined {
  const v = args[key];
  if (typeof v === 'string' && v.trim()) return v.trim();
  if (required) throw new Error(`Missing required argument "${key}".`);
  return undefined;
}

const day = (t: number) => new Date(t).toISOString().slice(0, 10);

export const READ_PAGE_MAX_CHARS = 6_000;

export function computeReadingStats(pages: { title: string; domain: string }[]): {
  total: number;
  topDomains: { domain: string; count: number }[];
  topTerms: { term: string; count: number }[];
} {
  const domains = new Map<string, number>();
  const terms = new Map<string, number>();
  for (const p of pages) {
    domains.set(p.domain, (domains.get(p.domain) ?? 0) + 1);
    for (const t of new Set(queryTerms(p.title))) {
      if (t.length < 3) continue;
      terms.set(t, (terms.get(t) ?? 0) + 1);
    }
  }
  const top = <K extends string>(m: Map<string, number>, key: K, n: number) =>
    [...m.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, n)
      .map(([k, count]) => ({ [key]: k, count }) as { [P in K]: string } & { count: number });
  return {
    total: pages.length,
    topDomains: top(domains, 'domain', 10),
    topTerms: top(terms, 'term', 10).filter((t) => t.count > 1 || pages.length < 6),
  };
}

export function createTools(env: AgentEnv, registry: CitationRegistry): AgentTool[] {
  const searchHistory: AgentTool = {
    spec: {
      name: 'search_history',
      description:
        "Search the user's saved reading history (hybrid keyword + semantic). Returns ranked passages with citation numbers. Use specific queries; call again with different wording if results are poor.",
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'What to look for.' },
          dateFrom: {
            type: 'string',
            description: 'Optional YYYY-MM-DD lower bound on when the page was read.',
          },
          dateTo: { type: 'string', description: 'Optional YYYY-MM-DD upper bound.' },
          domain: {
            type: 'string',
            description:
              'Optional domain filter. Only use a domain you have SEEN in earlier tool results; never guess one.',
          },
          reason: REASON,
        },
        required: ['query'],
      },
    },
    async run(args) {
      const query = str(args, 'query', true)!;
      const filters: SearchFilters = {
        dateFrom: parseDateArg(args.dateFrom),
        dateTo: parseDateArg(args.dateTo, true),
        domain: str(args, 'domain'),
      };
      const hits = await env.search(query, filters, 5);
      if (!hits.length) return { output: 'No matching passages found.', summary: 'No results' };
      const out = hits.map((h) => {
        const n = registry.register({ pageId: h.pageId, url: h.url, title: h.title });
        return `[${n}] "${h.title}" — ${h.domain}, read ${day(h.lastSeenAt)} (pageId: ${h.pageId})\n${h.text.slice(0, 1100)}`;
      });
      const pages = new Set(hits.map((h) => h.pageId)).size;
      return {
        output: out.join('\n\n---\n\n'),
        summary: `${hits.length} passages from ${pages} pages`,
      };
    },
  };

  const readPage: AgentTool = {
    spec: {
      name: 'read_page',
      description:
        'Read the full text of one saved page (truncated). Use after search_history when a passage is not enough.',
      parameters: {
        type: 'object',
        properties: {
          pageId: {
            type: 'string',
            description: 'The pageId shown in a search_history or get_reading_stats result.',
          },
          reason: REASON,
        },
        required: ['pageId'],
      },
    },
    async run(args) {
      let id = str(args, 'pageId', true)!;
      // Models sometimes pass the citation number ("7" or "[7]") instead of the pageId; accept both.
      const asNumber = /^\[?(\d{1,3})\]?$/.exec(id.trim());
      if (asNumber) id = registry.byN(Number(asNumber[1]))?.pageId ?? id;
      const page = await env.getPage(id);
      if (!page) throw new Error(`No saved page with id "${id}".`);
      const n = registry.register({ pageId: page.id, url: page.url, title: page.title });
      const truncated = page.text.length > READ_PAGE_MAX_CHARS;
      const body = page.text.slice(0, READ_PAGE_MAX_CHARS) + (truncated ? '\n[…truncated]' : '');
      return {
        output: `[${n}] "${page.title}" (${page.url}, read ${day(page.lastSeenAt)})\n${body}`,
        summary: `Read "${page.title}"${truncated ? ' (truncated)' : ''}`,
      };
    },
  };

  const listOpenTabs: AgentTool = {
    spec: {
      name: 'list_open_tabs',
      description: "List titles and URLs of the user's currently open tabs (no page content).",
      parameters: { type: 'object', properties: { reason: REASON } },
    },
    async run() {
      const tabs = await env.listTabs();
      if (!tabs.length) return { output: 'No open tabs.', summary: 'No tabs' };
      return {
        output: tabs.map((t) => `tabId ${t.tabId}: "${t.title}" — ${t.url}`).join('\n'),
        summary: `${tabs.length} tabs`,
      };
    },
  };

  const readOpenTab: AgentTool = {
    spec: {
      name: 'read_open_tab',
      description:
        'Extract and read the content of an open tab. Asks the user for permission first; may be denied.',
      parameters: {
        type: 'object',
        properties: {
          tabId: { type: 'number', description: 'tabId from list_open_tabs.' },
          reason: REASON,
        },
        required: ['tabId'],
      },
    },
    async run(args) {
      const tabId = Number(args.tabId);
      if (!Number.isInteger(tabId)) throw new Error('tabId must be an integer.');
      const tab = await env.readTab(tabId);
      if (!tab)
        return {
          output: 'The user denied access to this tab or it could not be read.',
          summary: 'Denied / unreadable',
        };
      // Open tabs are not in the saved history, so they get a synthetic id and can be cited by URL.
      const n = registry.register({ pageId: `tab:${tabId}`, url: tab.url, title: tab.title });
      return {
        output: `[${n}] "${tab.title}" (open tab, ${tab.url})\n${tab.text.slice(0, READ_PAGE_MAX_CHARS)}`,
        summary: `Read open tab "${tab.title}"`,
      };
    },
  };

  const readingStats: AgentTool = {
    spec: {
      name: 'get_reading_stats',
      description:
        'Lists the user\'s saved pages between two dates (most recent first) with titles and domains, plus counts by domain. Use it for digests AND to find a page the user just saved or visited ("the page I saved today", a site they name): look at the titles/domains, then read_page the right one.',
      parameters: {
        type: 'object',
        properties: {
          dateFrom: { type: 'string', description: 'YYYY-MM-DD' },
          dateTo: { type: 'string', description: 'YYYY-MM-DD' },
          reason: REASON,
        },
        required: ['dateFrom', 'dateTo'],
      },
    },
    async run(args) {
      const from = parseDateArg(args.dateFrom)!;
      const to = parseDateArg(args.dateTo, true)!;
      if (from === undefined || to === undefined)
        throw new Error('dateFrom and dateTo are required.');
      const pages = await env.pagesInRange(from, to);
      const s = computeReadingStats(pages);
      const recentFirst = [...pages].sort((a, b) => b.lastSeenAt - a.lastSeenAt);
      const titles = recentFirst.slice(0, 40).map((p) => {
        const n = registry.register({ pageId: p.id, url: p.url, title: p.title });
        return `[${n}] "${p.title}" — ${p.domain} (pageId: ${p.id})`;
      });
      const output =
        `Pages read: ${s.total}\n` +
        `Top domains: ${s.topDomains.map((d) => `${d.domain} (${d.count})`).join(', ') || 'none'}\n` +
        `Frequent title terms: ${s.topTerms.map((t) => `${t.term} (${t.count})`).join(', ') || 'none'}\n` +
        `Pages:\n${titles.join('\n')}`;
      return { output, summary: `${s.total} pages in range` };
    },
  };

  return [searchHistory, readPage, listOpenTabs, readOpenTab, readingStats];
}
