/**
 * Canonical URL encoded in a referral QR code.
 *
 * It intentionally points at the site root with a query parameter rather than
 * `/r/<token>`. A static host can serve `/` without any rewrite/fallback
 * configuration, so a scanned code opens the app shell reliably even on a fresh
 * browser with no service worker. The root route then sends the browser to the
 * public referral view client-side.
 */
export function referralShareUrl(token: string, origin = window.location.origin): string {
  return `${origin}/?referral=${encodeURIComponent(token)}`;
}
