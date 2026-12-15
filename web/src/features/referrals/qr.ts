import QRCode from 'qrcode';

/**
 * Renders a QR canvas at an integer number of pixels per module.
 *
 * ── WHY THIS MATTERS ──────────────────────────────────────────────────
 *
 * A referral token is ~450 characters, so the code is roughly 85×85 modules.
 * Asking the library for a fixed 160–320px width divides the modules into
 * fractional pixels (2.3px, 3.3px…), so the browser antialiases module edges
 * into grey. On a phone camera — especially scanning a screen — that blur is
 * the difference between the code opening immediately and the scanner reading
 * it as text or failing outright. Snapping the canvas to whole modules keeps
 * every edge crisp.
 */
export const REFERRAL_QR_ERROR_CORRECTION = 'M' as const;

const QR_COLORS = { dark: '#000000', light: '#ffffff' };

export function referralQrWidth(text: string, targetWidth = 320): number {
  const { modules } = QRCode.create(text, {
    errorCorrectionLevel: REFERRAL_QR_ERROR_CORRECTION,
  });
  const style = Math.max(2, Math.ceil(targetWidth / modules.size));
  return modules.size * style;
}

export function referralQrOptions(text: string, targetWidth = 320) {
  return {
    width: referralQrWidth(text, targetWidth),
    margin: 4,
    errorCorrectionLevel: REFERRAL_QR_ERROR_CORRECTION,
    color: QR_COLORS,
  } as const;
}
