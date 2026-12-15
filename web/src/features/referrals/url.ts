/**
 * Canonical URL encoded in a referral QR code.
 *
 * It intentionally points at the site root with a query parameter rather than
 * `/r/<token>`. A static host can serve `/` without any rewrite/fallback
 * configuration, so a scanned code opens the app shell reliably even on a fresh
 * browser with no service worker. The root route then sends the browser to the
 * public referral view client-side.
 *
 * ── WHY VITE_PUBLIC_APP_URL EXISTS ──────────────────────────────────────
 *
 * The QR code is scanned by a phone, not by the browser that printed it. Using
 * `window.location.origin` works on a public deployment, but encodes
 * `http://localhost:5173/...` (or `preview` on 4173) when the app is being
 * demoed locally — a URL that phone can never open. VITE_PUBLIC_APP_URL lets
 * the build name the publicly reachable app origin while keeping localhost as
 * the fallback for development without that setting.
 */
const configuredOrigin = ((import.meta.env.VITE_PUBLIC_APP_URL as string | undefined) ?? '')
  .trim()
  .replace(/\/+$/, '');

function defaultOrigin(): string {
  if (/^https?:\/\//i.test(configuredOrigin)) return configuredOrigin;
  return window.location.origin;
}

export function referralShareUrl(token: string, origin = defaultOrigin()): string {
  return `${origin}/?referral=${encodeURIComponent(token)}`;
}

/** True when the encoded link points at a host a phone cannot reach. */
export function referralShareIsLocal(): boolean {
  try {
    const hostname = new URL(defaultOrigin()).hostname;
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
  } catch {
    return false;
  }
}
