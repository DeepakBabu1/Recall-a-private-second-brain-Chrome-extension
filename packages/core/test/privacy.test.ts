import { describe, expect, it } from 'vitest';
import { DEFAULT_CAPTURE_SETTINGS as D, decideCapture } from '../src';

const ok = (
  url: string,
  extra: Partial<typeof D> = {},
  ctx: { incognito?: boolean; manual?: boolean } = {},
) =>
  decideCapture(
    { url, incognito: ctx.incognito ?? false, manual: ctx.manual ?? false },
    { ...D, ...extra },
  );

describe('decideCapture', () => {
  it('allows ordinary article pages', () => {
    expect(ok('https://martinfowler.com/articles/x.html').ok).toBe(true);
  });
  it('never captures non-http(s) pages', () => {
    for (const u of [
      'chrome://settings',
      'chrome-extension://abc/x.html',
      'file:///c:/a.html',
      'about:blank',
      'view-source:https://a.com',
    ]) {
      expect(ok(u)).toEqual({ ok: false, reason: 'not_http' });
    }
  });
  it('never captures incognito, even manual', () => {
    expect(ok('https://a.com', {}, { incognito: true, manual: true })).toEqual({
      ok: false,
      reason: 'incognito',
    });
  });
  it('blocks default sensitive domains and their subdomains', () => {
    expect(ok('https://mail.google.com/mail/u/0').ok).toBe(false);
    expect(ok('https://my.1password.com/vaults').ok).toBe(false);
    expect(ok('https://secure.chase.com/x').ok).toBe(false);
  });
  it('blocks sensitive hostname patterns not in the list', () => {
    expect(ok('https://netbanking.somebank.example/').ok).toBe(false);
    expect(ok('https://mychart.hospital.org/').ok).toBe(false);
    expect(ok('https://login.randomsite.com/').ok).toBe(false);
  });
  it('does not block lookalike suffixes', () => {
    expect(ok('https://notchase.com/x').ok).toBe(true);
  });
  it('honours user blocklist edits', () => {
    expect(ok('https://news.example.com/a', { blockedDomains: ['example.com'] }).ok).toBe(false);
    expect(ok('https://mail.google.com/', { blockedDomains: [] }).ok).toBe(true);
  });
  it('pause stops auto-capture but not manual save', () => {
    expect(ok('https://a.com', { paused: true })).toEqual({ ok: false, reason: 'paused' });
    expect(ok('https://a.com', { paused: true }, { manual: true }).ok).toBe(true);
  });
  it('allowlist mode only permits listed domains', () => {
    const s = { allowlistMode: true, allowedDomains: ['good.com'] };
    expect(ok('https://blog.good.com/p', s).ok).toBe(true);
    expect(ok('https://other.com/p', s)).toEqual({ ok: false, reason: 'not_allowlisted' });
  });
});
