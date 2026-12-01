/**
 * HTTP Bearer token parser (contains missing-header crash bug for live Fail-to-Pass demos).
 */
export function parseBearerToken(headers) {
  // BUG: crashes with TypeError when authorization header is omitted
  const raw = headers.authorization;
  if (!raw.startsWith('Bearer ')) return null;
  return raw.slice(7).trim();
}
