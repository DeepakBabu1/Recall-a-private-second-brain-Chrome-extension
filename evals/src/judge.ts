/**
 * LLM-as-judge for citation support. The prompt lives here (and is reproduced in evals/README.md)
 * so reviewers can audit exactly what the judge was asked.
 */
export const JUDGE_PROMPT = `You are a strict fact-checking judge.

You are given an ANSWER written by an assistant, and the numbered SOURCES it was allowed to cite.
Split the answer into atomic factual claims. For each claim, list the source numbers it cites and decide
whether the cited sources, taken together, actually SUPPORT the claim.

Rules:
- "supported" is true only if the cited source text states or directly entails the claim.
- A claim with no citation is unsupported.
- Do not use outside knowledge. Do not give credit for claims that are merely true in the real world.
- Ignore hedges and connective phrases; judge factual content only.

Reply with ONLY JSON, no prose:
{"claims":[{"text":"...","cited":[1],"supported":true}]}`;

export interface JudgedClaim {
  text: string;
  cited: number[];
  supported: boolean;
}

export function buildJudgeInput(
  answer: string,
  sources: { n: number; title: string; text: string }[],
): string {
  const src = sources.map((s) => `[${s.n}] ${s.title}\n${s.text}`).join('\n\n');
  return `SOURCES:\n${src}\n\nANSWER:\n${answer}`;
}

/** Tolerant parser: accepts fenced JSON or JSON embedded in prose. Returns null when unusable. */
export function parseJudge(raw: string): JudgedClaim[] | null {
  const m = /\{[\s\S]*\}/.exec(raw);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]) as {
      claims?: { text?: unknown; cited?: unknown; supported?: unknown }[];
    };
    if (!Array.isArray(j.claims)) return null;
    return j.claims.map((c) => ({
      text: String(c.text ?? ''),
      cited: Array.isArray(c.cited)
        ? c.cited.filter((x): x is number => typeof x === 'number')
        : [],
      supported: c.supported === true,
    }));
  } catch {
    return null;
  }
}
