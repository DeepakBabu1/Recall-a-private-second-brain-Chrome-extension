import { LLMError } from './provider';
import type { ChatMessage, ChatOptions, ChatResponse, LLMProvider, ToolCall } from './provider';

export interface OpenAICompatibleConfig {
  name: string;
  baseUrl: string;
  model: string;
  /** Held in memory only; never logged or included in errors. */
  apiKey: string;
  fetchImpl?: typeof fetch;
  /** Retries on 429/5xx/network with exponential backoff (honours Retry-After). */
  maxRetries?: number;
  /** Test hook. */
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}

export const GROQ_BASE_URL = 'https://api.groq.com/openai/v1';
export const GROQ_DEFAULT_MODEL = 'openai/gpt-oss-120b';
export const OPENAI_BASE_URL = 'https://api.openai.com/v1';

export function createGroqProvider(
  apiKey: string,
  model = GROQ_DEFAULT_MODEL,
  extra: Partial<OpenAICompatibleConfig> = {},
): LLMProvider {
  return new OpenAICompatibleProvider({
    name: 'groq',
    baseUrl: GROQ_BASE_URL,
    model,
    apiKey,
    ...extra,
  });
}

export function createOpenAIProvider(
  apiKey: string,
  model = 'gpt-4o-mini',
  extra: Partial<OpenAICompatibleConfig> = {},
): LLMProvider {
  return new OpenAICompatibleProvider({
    name: 'openai',
    baseUrl: OPENAI_BASE_URL,
    model,
    apiKey,
    ...extra,
  });
}

interface WireMessage {
  role: string;
  content: string | null;
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
}

function toWire(m: ChatMessage): WireMessage {
  const w: WireMessage = { role: m.role, content: m.content };
  if (m.toolCalls?.length) {
    w.tool_calls = m.toolCalls.map((t) => ({
      id: t.id,
      type: 'function',
      function: { name: t.name, arguments: t.arguments },
    }));
  }
  if (m.toolCallId) w.tool_call_id = m.toolCallId;
  return w;
}

export class OpenAICompatibleProvider implements LLMProvider {
  readonly name: string;
  constructor(private cfg: OpenAICompatibleConfig) {
    this.name = cfg.name;
  }

  async chat(messages: ChatMessage[], opts: ChatOptions = {}): Promise<ChatResponse> {
    const fetchImpl = this.cfg.fetchImpl ?? globalThis.fetch.bind(globalThis);
    const sleep = this.cfg.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const maxRetries = this.cfg.maxRetries ?? 3;
    const body: Record<string, unknown> = {
      model: this.cfg.model,
      messages: messages.map(toWire),
      temperature: opts.temperature ?? 0.1,
    };
    if (opts.maxTokens) body.max_tokens = opts.maxTokens;
    if (opts.tools?.length) {
      body.tools = opts.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.parameters },
      }));
      body.tool_choice = 'auto';
    }

    let lastErr: LLMError | undefined;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (opts.signal?.aborted) throw new LLMError('aborted', 'Request aborted');
      let res: Response;
      try {
        const timeout = AbortSignal.timeout(this.cfg.timeoutMs ?? 60_000);
        const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
        res = await fetchImpl(`${this.cfg.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.cfg.apiKey}`,
          },
          body: JSON.stringify(body),
          signal,
        });
      } catch (e) {
        if (opts.signal?.aborted) throw new LLMError('aborted', 'Request aborted');
        lastErr = new LLMError('network', `Network error: ${(e as Error).name}`);
        if (attempt < maxRetries) {
          await sleep(backoff(attempt));
          continue;
        }
        throw lastErr;
      }

      if (res.ok) return parseResponse(await res.json());

      const detail = await safeErrorText(res);
      if (res.status === 401 || res.status === 403) {
        throw new LLMError('auth', 'The API key was rejected. Check it in Settings.', res.status);
      }
      if (res.status === 429 || res.status >= 500) {
        lastErr = new LLMError(
          res.status === 429 ? 'rate_limit' : 'server',
          res.status === 429 ? 'Rate limit reached.' : `Provider error (${res.status}).`,
          res.status,
        );
        if (attempt < maxRetries) {
          const ra = Number(res.headers.get('retry-after'));
          await sleep(
            Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 30_000) : backoff(attempt),
          );
          continue;
        }
        throw lastErr;
      }
      if (res.status === 413) {
        throw new LLMError(
          'bad_request',
          "The request was too large for this model's per-minute token limit. Ask a narrower question, wait a minute, or use a model or plan with a higher limit.",
          413,
        );
      }
      throw new LLMError('bad_request', `Request rejected (${res.status}): ${detail}`, res.status);
    }
    throw lastErr ?? new LLMError('network', 'Unknown error');
  }
}

function backoff(attempt: number): number {
  return Math.min(1000 * 2 ** attempt, 15_000) + Math.floor(Math.random() * 250);
}

async function safeErrorText(res: Response): Promise<string> {
  try {
    const j = (await res.json()) as { error?: { message?: string } };
    return (j.error?.message ?? '').slice(0, 300);
  } catch {
    return '';
  }
}

interface WireResponse {
  choices?: {
    message?: {
      content?: string | null;
      tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[];
    };
  }[];
}

function parseResponse(json: unknown): ChatResponse {
  const msg = (json as WireResponse).choices?.[0]?.message;
  if (!msg) throw new LLMError('server', 'Malformed response from provider');
  const toolCalls: ToolCall[] = (msg.tool_calls ?? []).map((t, i) => ({
    id: t.id ?? `call_${i}`,
    name: t.function?.name ?? '',
    arguments: t.function?.arguments ?? '{}',
  }));
  return { content: msg.content ?? null, toolCalls };
}
