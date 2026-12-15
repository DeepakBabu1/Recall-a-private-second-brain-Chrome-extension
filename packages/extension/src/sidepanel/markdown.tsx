import type { ReactNode } from 'react';
import type { Citation } from '@recall/core';

/**
 * A tiny, safe markdown renderer for model answers: **bold**, *italic*, `code`, bullet/numbered
 * lists, simple tables and clickable [n] citations. It builds React elements (never raw HTML), so
 * untrusted model output cannot inject markup.
 */

const INLINE = /(\*\*[^*\n]+\*\*|\*[^*\s][^*\n]*\*|`[^`\n]+`|\[\d{1,3}\])/g;

function inline(text: string, byN: Map<number, Citation>, key: string): ReactNode[] {
  return text.split(INLINE).map((tok, i) => {
    const k = `${key}-${i}`;
    if (!tok) return null;
    if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4)
      return <strong key={k}>{inline(tok.slice(2, -2), byN, k)}</strong>;
    if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2)
      return <code key={k}>{tok.slice(1, -1)}</code>;
    if (tok.startsWith('*') && tok.endsWith('*') && tok.length > 2)
      return <em key={k}>{inline(tok.slice(1, -1), byN, k)}</em>;
    const m = /^\[(\d{1,3})\]$/.exec(tok);
    const c = m ? byN.get(Number(m[1])) : undefined;
    if (c)
      return (
        <a key={k} className="cite" href={c.url} target="_blank" rel="noreferrer" title={c.title}>
          [{c.n}]
        </a>
      );
    return <span key={k}>{tok}</span>;
  });
}

const isBullet = (l: string) => /^\s*[-*•]\s+/.test(l);
const isNumbered = (l: string) => /^\s*\d{1,2}[.)]\s+/.test(l);
const isTableRow = (l: string) => /^\s*\|.*\|\s*$/.test(l);
const isTableRule = (l: string) => /^\s*\|[\s:|-]+\|\s*$/.test(l);

export function Rich({ text, citations }: { text: string; citations?: Citation[] }) {
  const byN = new Map((citations ?? []).map((c) => [c.n, c]));
  const lines = text.replace(/\r/g, '').split('\n');
  const out: ReactNode[] = [];
  let i = 0;
  let b = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    if (isTableRow(line)) {
      const rows: string[][] = [];
      while (i < lines.length && isTableRow(lines[i]!)) {
        if (!isTableRule(lines[i]!))
          rows.push(
            lines[i]!.trim()
              .replace(/^\||\|$/g, '')
              .split('|')
              .map((c) => c.trim()),
          );
        i++;
      }
      const [head, ...body] = rows;
      out.push(
        <table key={`b${b++}`} className="md-table">
          {head && (
            <thead>
              <tr>
                {head.map((c, ci) => (
                  <th key={ci}>{inline(c, byN, `h${b}-${ci}`)}</th>
                ))}
              </tr>
            </thead>
          )}
          <tbody>
            {body.map((r, ri) => (
              <tr key={ri}>
                {r.map((c, ci) => (
                  <td key={ci}>{inline(c, byN, `c${b}-${ri}-${ci}`)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>,
      );
      continue;
    }
    if (isBullet(line) || isNumbered(line)) {
      const ordered = isNumbered(line);
      const items: string[] = [];
      while (i < lines.length && (ordered ? isNumbered(lines[i]!) : isBullet(lines[i]!))) {
        items.push(lines[i]!.replace(/^\s*(?:[-*•]|\d{1,2}[.)])\s+/, ''));
        i++;
      }
      const Tag = ordered ? 'ol' : 'ul';
      out.push(
        <Tag key={`b${b++}`}>
          {items.map((it, ii) => (
            <li key={ii}>{inline(it, byN, `l${b}-${ii}`)}</li>
          ))}
        </Tag>,
      );
      continue;
    }
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() &&
      !isBullet(lines[i]!) &&
      !isNumbered(lines[i]!) &&
      !isTableRow(lines[i]!)
    ) {
      para.push(lines[i]!);
      i++;
    }
    out.push(<p key={`b${b++}`}>{inline(para.join(' '), byN, `p${b}`)}</p>);
  }
  return <div className="answer">{out}</div>;
}
