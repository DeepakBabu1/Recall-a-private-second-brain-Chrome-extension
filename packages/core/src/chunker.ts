import { estimateTokens } from './text';

export interface ChunkOptions {
  /** Chunks close once adding the next paragraph would exceed this. */
  targetTokens?: number;
  /** Hard ceiling for one unit; larger paragraphs are split by sentence, then by word. */
  maxTokens?: number;
  overlapTokens?: number;
}

export interface TextChunk {
  chunkIndex: number;
  text: string;
  tokenCount: number;
}

const DEFAULTS = { targetTokens: 450, maxTokens: 500, overlapTokens: 50 };

/**
 * Paragraph-aware chunker with token overlap.
 * Paragraphs are only split when they exceed `maxTokens`.
 */
export function chunkText(input: string, opts: ChunkOptions = {}): TextChunk[] {
  const { targetTokens, maxTokens, overlapTokens } = { ...DEFAULTS, ...opts };
  const paragraphs = input
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const units: string[] = [];
  for (const p of paragraphs) units.push(...splitOversized(p, maxTokens));

  const chunks: TextChunk[] = [];
  // `fresh` counts units added since the last emit; overlap-only buffers must not be emitted alone.
  let current: string[] = [];
  let currentTokens = 0;
  let fresh = 0;

  const emit = () => {
    const text = current.join('\n\n');
    chunks.push({ chunkIndex: chunks.length, text, tokenCount: estimateTokens(text) });
  };

  for (const unit of units) {
    const t = estimateTokens(unit);
    if (fresh > 0 && currentTokens + t > targetTokens) {
      const tail = overlapTail(current.join('\n\n'), overlapTokens);
      emit();
      current = tail ? [tail] : [];
      currentTokens = tail ? estimateTokens(tail) : 0;
      fresh = 0;
    }
    current.push(unit);
    currentTokens += t;
    fresh++;
  }
  if (fresh > 0) emit();
  return chunks;
}

function splitOversized(p: string, maxTokens: number): string[] {
  if (estimateTokens(p) <= maxTokens) return [p];
  const sentences = p.match(/[^.!?]+(?:[.!?]+["')\]]*|$)\s*/g) ?? [p];
  const out: string[] = [];
  let buf = '';
  for (const s of sentences) {
    const piece = s.trim();
    if (!piece) continue;
    if (estimateTokens(piece) > maxTokens) {
      if (buf) {
        out.push(buf);
        buf = '';
      }
      out.push(...hardSplit(piece, maxTokens));
      continue;
    }
    if (buf && estimateTokens(buf + ' ' + piece) > maxTokens) {
      out.push(buf);
      buf = piece;
    } else buf = buf ? buf + ' ' + piece : piece;
  }
  if (buf) out.push(buf);
  return out;
}

function hardSplit(s: string, maxTokens: number): string[] {
  const out: string[] = [];
  let buf = '';
  for (const w of s.split(' ')) {
    if (buf && estimateTokens(buf + ' ' + w) > maxTokens) {
      out.push(buf);
      buf = w;
    } else buf = buf ? buf + ' ' + w : w;
  }
  if (buf) out.push(buf);
  return out;
}

/** Last ~overlapTokens of text, snapped forward to a word boundary. */
function overlapTail(text: string, overlapTokens: number): string {
  if (overlapTokens <= 0) return '';
  const chars = overlapTokens * 4;
  if (text.length <= chars) return text;
  let start = text.length - chars;
  const sp = text.indexOf(' ', start);
  if (sp >= 0) start = sp + 1;
  return text.slice(start).trim();
}
