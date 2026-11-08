import { getDomain, isHttpUrl } from './url';

export interface CaptureSettings {
  autoCapture: boolean;
  paused: boolean;
  /** Seconds a tab must stay active before auto-capture. */
  minDwellSeconds: number;
  blockedDomains: string[];
  /** When non-empty AND allowlistMode is true, ONLY these domains are captured. */
  allowedDomains: string[];
  allowlistMode: boolean;
  minWordCount: number;
}

/** Editable starting point. Users can remove entries; see docs/PRIVACY.md. */
export const DEFAULT_BLOCKED_DOMAINS: string[] = [
  // email
  'mail.google.com',
  'outlook.live.com',
  'outlook.office.com',
  'outlook.office365.com',
  'mail.yahoo.com',
  'proton.me',
  'protonmail.com',
  'mail.proton.me',
  'fastmail.com',
  'icloud.com',
  // password managers
  '1password.com',
  'lastpass.com',
  'bitwarden.com',
  'dashlane.com',
  'keepersecurity.com',
  'nordpass.com',
  // banking / payments
  'paypal.com',
  'chase.com',
  'bankofamerica.com',
  'wellsfargo.com',
  'citi.com',
  'capitalone.com',
  'americanexpress.com',
  'hsbc.com',
  'barclays.co.uk',
  'sbi.co.in',
  'hdfcbank.com',
  'icicibank.com',
  'axisbank.com',
  'stripe.com',
  'wise.com',
  'venmo.com',
  'coinbase.com',
  'robinhood.com',
  // health portals
  'mychart.com',
  'epic.com',
  'patient.info',
  'zocdoc.com',
  'teladoc.com',
  'myuhc.com',
  // government / identity
  'irs.gov',
  'ssa.gov',
  'login.gov',
  'id.me',
  'usps.com',
  'uidai.gov.in',
  'incometax.gov.in',
  // identity / auth providers
  'accounts.google.com',
  'login.microsoftonline.com',
  'appleid.apple.com',
];

/** Hostname patterns that are blocked regardless of the list (conservative on purpose). */
const SENSITIVE_HOST_PATTERNS: RegExp[] = [
  /(^|[.-])(bank|banking|netbanking|ebanking)([.-]|$)/,
  /mychart|patientportal|myhealth|healthportal/,
  /(^|\.)(login|signin|auth|sso|accounts?)\./,
];

export const DEFAULT_CAPTURE_SETTINGS: CaptureSettings = {
  autoCapture: false,
  paused: false,
  minDwellSeconds: 20,
  blockedDomains: DEFAULT_BLOCKED_DOMAINS,
  allowedDomains: [],
  allowlistMode: false,
  minWordCount: 150,
};

export function domainMatches(host: string, domain: string): boolean {
  const h = host.toLowerCase().replace(/^www\./, '');
  const d = domain
    .toLowerCase()
    .replace(/^www\./, '')
    .trim();
  return !!d && (h === d || h.endsWith('.' + d));
}

export type CaptureDecision =
  | { ok: true }
  | {
      ok: false;
      reason:
        'not_http' | 'incognito' | 'paused' | 'blocked' | 'not_allowlisted' | 'sensitive_host';
    };

export interface CaptureContext {
  url: string;
  incognito: boolean;
  /** true for explicit "Save this page" clicks; auto-capture respects `paused`, manual does not. */
  manual: boolean;
}

/**
 * The single gate every capture passes through. Order matters: hard rules first,
 * then user rules. Manual saves still respect the blocklist (the user can unblock the domain).
 */
export function decideCapture(ctx: CaptureContext, s: CaptureSettings): CaptureDecision {
  if (!isHttpUrl(ctx.url)) return { ok: false, reason: 'not_http' };
  if (ctx.incognito) return { ok: false, reason: 'incognito' };
  if (!ctx.manual && s.paused) return { ok: false, reason: 'paused' };
  const host = getDomain(ctx.url);
  if (s.blockedDomains.some((d) => domainMatches(host, d))) return { ok: false, reason: 'blocked' };
  if (SENSITIVE_HOST_PATTERNS.some((re) => re.test(host)))
    return { ok: false, reason: 'sensitive_host' };
  if (s.allowlistMode && !s.allowedDomains.some((d) => domainMatches(host, d))) {
    return { ok: false, reason: 'not_allowlisted' };
  }
  return { ok: true };
}

/** Is there enough readable text to treat the page as an article? */
export function hasRealContent(wordCount: number, minWords: number): boolean {
  return wordCount >= minWords;
}
