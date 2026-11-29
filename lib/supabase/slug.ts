/**
 * Deterministic URL-safe slug generation and validation helpers for organizations and workspaces.
 */

export const SLUG_REGEX = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

export function slugifyName(input: string): string {
  const normalized = input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 54);

  return normalized;
}

export function isValidSlug(slug: string): boolean {
  return SLUG_REGEX.test(slug);
}

/**
 * Sanitizes a post-authentication redirect path to guarantee internal-only navigation
 * and prevent open-redirect vulnerabilities.
 */
export function sanitizeInternalRedirect(nextPath: string | null | undefined, fallback = '/command-center'): string {
  if (!nextPath || typeof nextPath !== 'string') {
    return fallback;
  }
  const trimmed = nextPath.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return fallback;
  }
  try {
    const parsed = new URL(trimmed, 'http://slate.local');
    if (parsed.origin !== 'http://slate.local') {
      return fallback;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}
