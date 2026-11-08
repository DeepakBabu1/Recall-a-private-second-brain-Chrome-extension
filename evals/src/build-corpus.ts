/**
 * Downloads the fixed eval corpus from Wikipedia's public API and writes evals/corpus/corpus.json.
 * The output is committed, so evals do not depend on the network or on pages changing.
 * Re-run only to deliberately refresh the corpus (this changes eval numbers).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CORPUS_TITLES } from './corpus-titles';

const here = dirname(fileURLToPath(import.meta.url));
const MAX_CHARS = 30_000;
const CUT_SECTIONS =
  /^==\s*(References|External links|See also|Further reading|Notes|Bibliography|Sources|Citations|Footnotes)\s*==\s*$/m;

export interface CorpusPage {
  id: string;
  theme: string;
  url: string;
  title: string;
  text: string;
  source: 'Wikipedia';
  license: 'CC BY-SA 4.0';
  fetchedAt: string;
}

function clean(raw: string): string {
  let t = raw.replace(/\r/g, '');
  const cut = CUT_SECTIONS.exec(t);
  if (cut) t = t.slice(0, cut.index);
  // "== Heading ==" -> "Heading"; paragraphs are single-newline separated in the API output.
  t = t.replace(/^=+\s*(.*?)\s*=+\s*$/gm, '$1');
  t = t
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n\n');
  if (t.length > MAX_CHARS) {
    const cutAt = t.lastIndexOf('\n\n', MAX_CHARS);
    t = t.slice(0, cutAt > 0 ? cutAt : MAX_CHARS);
  }
  return t;
}

async function fetchPage(
  title: string,
): Promise<{ title: string; url: string; text: string } | null> {
  const u = new URL('https://en.wikipedia.org/w/api.php');
  u.search = new URLSearchParams({
    action: 'query',
    format: 'json',
    prop: 'extracts|info',
    explaintext: '1',
    exsectionformat: 'wiki',
    redirects: '1',
    inprop: 'url',
    titles: title,
    formatversion: '2',
  }).toString();
  let res: Response | undefined;
  for (let attempt = 0; attempt < 6; attempt++) {
    res = await fetch(u, {
      headers: { 'User-Agent': 'recall-eval-corpus/0.1 (portfolio project; contact via GitHub)' },
    });
    if (res.status !== 429 && res.status < 500) break;
    const wait = Number(res.headers.get('retry-after')) || 2 ** attempt * 2;
    await new Promise((r) => setTimeout(r, wait * 1000));
  }
  if (!res || !res.ok) throw new Error(`HTTP ${res?.status} for ${title}`);
  const j = (await res.json()) as {
    query?: { pages?: { title: string; fullurl: string; extract?: string; missing?: boolean }[] };
  };
  const p = j.query?.pages?.[0];
  if (!p || p.missing || !p.extract) return null;
  return { title: p.title, url: p.fullurl, text: clean(p.extract) };
}

async function main() {
  const pages: CorpusPage[] = [];
  const missing: string[] = [];
  for (const [theme, titles] of Object.entries(CORPUS_TITLES)) {
    for (const title of titles) {
      try {
        const p = await fetchPage(title);
        if (!p || p.text.length < 2000) {
          missing.push(title);
          continue;
        }
        pages.push({
          id: p.title
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, ''),
          theme,
          url: p.url,
          title: p.title,
          text: p.text,
          source: 'Wikipedia',
          license: 'CC BY-SA 4.0',
          fetchedAt: new Date().toISOString().slice(0, 10),
        });
        process.stdout.write(`ok  ${p.title} (${p.text.length} chars)\n`);
      } catch (e) {
        missing.push(title);
        console.error(`ERR ${title}: ${(e as Error).message}`);
      }
      await new Promise((r) => setTimeout(r, 1200));
    }
  }
  const outDir = join(here, '..', 'corpus');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'corpus.json'), JSON.stringify(pages, null, 1));
  console.log(
    `\n${pages.length} pages written. Missing/too short: ${missing.join('; ') || 'none'}`,
  );
}

void main();
