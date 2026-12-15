const TRACKING_EXACT = new Set([
  'fbclid',
  'gclid',
  'dclid',
  'msclkid',
  'yclid',
  'igshid',
  'mc_cid',
  'mc_eid',
  'ref',
  'ref_src',
  'ref_url',
  '_hsenc',
  '_hsmi',
  'spm',
  'cmpid',
  'campaign_id',
  'trk',
  'trkcampaign',
  'sr_share',
  'oly_enc_id',
  'oly_anon_id',
  'vero_id',
  'wickedid',
  's_cid',
]);

function isTrackingParam(name: string): boolean {
  const n = name.toLowerCase();
  return n.startsWith('utm_') || TRACKING_EXACT.has(n);
}

function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [
    i,
    ...new Array<number>(b.length).fill(0),
  ]);
  for (let j = 1; j <= b.length; j++) dp[0]![j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i]![j] = Math.min(
        dp[i - 1]![j]! + 1,
        dp[i]![j - 1]! + 1,
        dp[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
  return dp[a.length]![b.length]!;
}

/**
 * Does a page's domain satisfy a user/model-supplied domain filter? Exact and subdomain matches
 * always count. Otherwise the site names are compared leniently, because people (and models) spell
 * them differently from the real host ("take you forward" vs takeuforward.org).
 */
export function siteFilterMatches(pageDomain: string, filter: string): boolean {
  const f = filter
    .toLowerCase()
    .trim()
    .replace(/^www\./, '');
  const d = pageDomain.toLowerCase();
  if (!f) return true;
  if (d === f || d.endsWith('.' + f)) return true;
  const label = (host: string) => {
    const parts = host.split('.');
    return (parts.length > 1 ? parts[parts.length - 2]! : parts[0]!).replace(/[^a-z0-9]/g, '');
  };
  const a = label(f),
    b = label(d);
  if (a.length < 4 || b.length < 4) return false;
  return editDistance(a, b) <= Math.max(1, Math.floor(Math.min(a.length, b.length) * 0.2));
}

export function isHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function getDomain(raw: string): string {
  try {
    return new URL(raw).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function stripWww(h: string): string {
  return h.toLowerCase().replace(/^www\./, '');
}

function sameSite(a: string, b: string): boolean {
  const x = stripWww(a);
  const y = stripWww(b);
  return x === y || x.endsWith('.' + y) || y.endsWith('.' + x);
}

/**
 * Canonical form used as the page identity key.
 *  - prefers <link rel=canonical> when it is http(s) and on the same site
 *    (a cross-site canonical is ignored: it is page-controlled input)
 *  - lowercases host, drops "www.", default ports, fragments, tracking params
 *  - sorts remaining query params, trims trailing slash (except root)
 */
export function normalizeUrl(raw: string, canonicalHref?: string | null): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return raw.trim();
  }
  if (canonicalHref) {
    try {
      const c = new URL(canonicalHref, u);
      if ((c.protocol === 'http:' || c.protocol === 'https:') && sameSite(c.hostname, u.hostname)) {
        u = c;
      }
    } catch {
      /* ignore malformed canonical */
    }
  }
  u.hash = '';
  u.hostname = stripWww(u.hostname);
  if (
    (u.protocol === 'https:' && u.port === '443') ||
    (u.protocol === 'http:' && u.port === '80')
  ) {
    u.port = '';
  }
  const kept: [string, string][] = [];
  u.searchParams.forEach((v, k) => {
    if (!isTrackingParam(k)) kept.push([k, v]);
  });
  kept.sort(([a], [b]) => a.localeCompare(b));
  u.search = '';
  for (const [k, v] of kept) u.searchParams.append(k, v);
  if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, '') || '/';
  return u.toString();
}
