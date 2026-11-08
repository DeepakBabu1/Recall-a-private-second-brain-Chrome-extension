/** Collapse whitespace and case so trivial reflows don't change the hash. */
export function normalizeForHash(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** SHA-256 hex via WebCrypto (Node 18+, service workers, extension pages). */
export async function contentHash(text: string): Promise<string> {
  const data = new TextEncoder().encode(normalizeForHash(text));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
