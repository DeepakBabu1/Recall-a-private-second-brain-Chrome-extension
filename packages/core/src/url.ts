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
