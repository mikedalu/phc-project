import { useEffect, useRef, useState } from 'react';
import { createRoute, Link, useNavigate } from '@tanstack/react-router';
import QRCode from 'qrcode';
import { ArrowLeft, Loader2, Printer } from 'lucide-react';
import { toast } from 'sonner';
import { Route as rootRoute } from '@/routes/__root';
import { requireAnyRole } from '@/features/auth/require-role';
import { db } from '@/db';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/ui/form-field';
import { ensureReferralToken, issueReferralLocal } from '@/features/referrals/write';
import { referralShareIsLocal, referralShareUrl } from '@/features/referrals/url';
import { referralQrOptions } from '@/features/referrals/qr';
import { useOnline } from '@/sync/status';
import { useSession } from '@/features/auth/session';
import { humanError } from '@/lib/errors';

/**
 * Issue a referral.
 *
 * The QR is drawn ON THIS DEVICE from the token, never from an image the server
 * produced: the token is the credential, and the code that carries it must
 * exist before the printer does.
 */
export const Route = createRoute({
  getParentRoute: () => rootRoute,
  path: '/referrals/new',
  beforeLoad: () => requireAnyRole(['doctor', 'nurse', 'admin']),
  validateSearch: (search: Record<string, unknown>) => ({
    encounterId: String(search.encounterId ?? ''),
  }),
  component: NewReferralPage,
});

function NewReferralPage() {
  const { encounterId } = Route.useSearch();
  const navigate = useNavigate();
  const user = useSession((s) => s.user);

  const [encounter, setEncounter] = useState<{
    patientId: string;
    visitNumber: string;
  } | null>(null);
  const [toFacility, setToFacility] = useState('');
  const [reason, setReason] = useState('');
  const [diagnosis, setDiagnosis] = useState('');
  const [treatment, setTreatment] = useState('');
  const [urgency, setUrgency] = useState<'routine' | 'urgent' | 'emergency'>('routine');

  const online = useOnline();
  const [token, setToken] = useState<string | null>(null);
  const [issuedNumber, setIssuedNumber] = useState<string | null>(null);
  const [referralId, setReferralId] = useState<string | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [tokenBusy, setTokenBusy] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!encounterId) return;
    void db.encounters.get(encounterId).then((e) => {
      if (e) setEncounter({ patientId: e.patientId, visitNumber: e.visitNumber });
    });
  }, [encounterId]);

  // Once the local referral reaches the server, seal its QR token. This runs
  // automatically when the connection comes back, so an offline referral
  // resolves without the doctor retyping anything.
  useEffect(() => {
    if (!referralId || token || !online) return;
    let cancelled = false;
    setTokenBusy(true);
    void ensureReferralToken(referralId)
      .then((result) => {
        if (cancelled) return;
        setToken(result);
        setTokenError(null);
      })
      .catch((error) => {
        if (!cancelled) {
          setTokenError(
            error instanceof Error ? error.message : 'Could not generate the QR code yet.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) setTokenBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [referralId, token, online]);

  useEffect(() => {
    if (!token || !canvasRef.current) return;
    // Encode the FULL URL, not the bare token.
    //
    // The QR is scanned by a phone camera, which treats its contents as either a
    // link to open or plain text to search for. A raw base64 token is the second
    // — scanning it shows a string and opens nothing, so the receiving facility
    // never reaches the referral note. The root + query URL is served by any
    // static host without a rewrite; the app forwards it to the public view.
    const url = referralShareUrl(token);
    // Wide margin and high error correction: this gets printed on a cheap
    // printer and read through a phone camera in poor light.
    void QRCode.toCanvas(canvasRef.current, url, referralQrOptions(url, 380));
  }, [token]);

  const requestTokenNow = async () => {
    if (!referralId) return;
    setTokenBusy(true);
    setTokenError(null);
    try {
      const result = await ensureReferralToken(referralId);
      setToken(result);
    } catch (error) {
      setTokenError(error instanceof Error ? error.message : 'Could not generate the QR code yet.');
    } finally {
      setTokenBusy(false);
    }
  };

  const submit = async () => {
    if (!encounter) return;
    setBusy(true);
    try {
      const referral = await issueReferralLocal({
        patientId: encounter.patientId,
        encounterId,
        toFacility,
        reason,
        diagnosisSummary: diagnosis || undefined,
        treatmentGiven: treatment || undefined,
        urgency,
      });
      setReferralId(referral.id);
      setIssuedNumber(referral.referralNumber);
      setToken(null);
      setTokenError(null);
      toast.success(`Referral ${referral.referralNumber} issued.`);
    } catch (error) {
      toast.error(humanError(error, 'Could not issue the referral.'));
    } finally {
      setBusy(false);
    }
  };

  if (!user) return <p className="text-sm text-text">Sign in to issue a referral.</p>;

  if (issuedNumber) {
    const url = token ? referralShareUrl(token) : null;
    return (
      <div className="space-y-6">
        <Link
          to="/queue"
          className="inline-flex items-center gap-1.5 text-sm text-text-muted hover:text-text"
        >
          <ArrowLeft aria-hidden="true" className="size-3.5" />
          Queue
        </Link>

        <header>
          <h1 className="text-2xl font-semibold tracking-tight text-text">Referral issued</h1>
          <p className="mt-1 font-mono text-sm text-text-muted">{issuedNumber}</p>
          <p className="mt-1 text-sm text-text-muted">
            {token
              ? 'Valid for 48 hours. The receiving facility scans this code — no account needed.'
              : 'Saved on this device. The QR code is generated as soon as this referral syncs.'}
          </p>
        </header>

        <div className="flex flex-col items-center gap-4 rounded-lg border border-border/80 bg-surface shadow-card p-4 sm:flex-row sm:items-start sm:p-6">
          {token ? (
            <canvas
              ref={canvasRef}
              className="rounded-sm bg-white p-2"
              aria-label="Referral QR code"
            />
          ) : (
            <div className="flex size-48 shrink-0 items-center justify-center rounded-sm border border-dashed border-border-strong bg-surface-sunken p-4 text-center text-xs text-text-muted">
              {online ? 'Preparing QR code…' : 'Offline — QR pending'}
            </div>
          )}

          <div className="space-y-2 text-sm">
            <p className="font-medium text-text">{toFacility}</p>
            <p className="text-text-subtle">Reason: {reason}</p>
            <p className="text-text-subtle">
              Urgency: <span className="font-medium text-text">{urgency}</span>
            </p>
            {url ? <p className="break-all font-mono text-xs text-text-muted">{url}</p> : null}
            {url && referralShareIsLocal() ? (
              <p className="rounded-sm bg-warning-soft px-2 py-1 text-xs text-warning-fg">
                This link points to localhost, so a phone camera cannot open it. Set
                VITE_PUBLIC_APP_URL to a reachable address so scanned codes open directly.
              </p>
            ) : null}
            {tokenError && !token ? (
              <p className="rounded-sm bg-warning-soft px-2 py-1 text-xs text-warning-fg">
                {tokenError}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2 pt-2">
              {token ? (
                <Button size="sm" onClick={() => window.print()}>
                  <Printer aria-hidden="true" className="size-3.5" />
                  Print
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void requestTokenNow()}
                  disabled={tokenBusy || !online}
                >
                  {tokenBusy ? (
                    <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
                  ) : null}
                  {online ? 'Retry QR' : 'Waiting for connection'}
                </Button>
              )}
              <Button size="sm" variant="secondary" onClick={() => void navigate({ to: '/queue' })}>
                Done
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <Link
        to="/queue"
        className="inline-flex items-center gap-1.5 text-sm text-text-muted hover:text-text"
      >
        <ArrowLeft aria-hidden="true" className="size-3.5" />
        Queue
      </Link>

      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-text">Refer a patient</h1>
        <p className="mt-1 text-sm text-text-muted">
          {encounter ? `Visit ${encounter.visitNumber}` : 'Loading visit…'}
        </p>
      </header>

      <section className="max-w-2xl space-y-3 rounded-lg border border-border/80 bg-surface shadow-card p-5">
        <FormField label="Refer to" required>
          {(field) => (
            <Input
              id={field.id}
              value={toFacility}
              onChange={(e) => setToFacility(e.target.value)}
              placeholder="General Hospital, Enugu"
            />
          )}
        </FormField>

        <FormField label="Reason" required>
          {(field) => (
            <Input
              id={field.id}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Needs surgical review"
            />
          )}
        </FormField>

        <div className="grid gap-3 sm:grid-cols-2">
          <FormField label="Diagnosis summary">
            {(field) => (
              <Input
                id={field.id}
                value={diagnosis}
                onChange={(e) => setDiagnosis(e.target.value)}
              />
            )}
          </FormField>
          <FormField label="Treatment given">
            {(field) => (
              <Input
                id={field.id}
                value={treatment}
                onChange={(e) => setTreatment(e.target.value)}
              />
            )}
          </FormField>
        </div>

        <FormField label="Urgency">
          {(field) => (
            <select
              id={field.id}
              value={urgency}
              onChange={(e) => setUrgency(e.target.value as typeof urgency)}
              className="h-9 w-full rounded-md border border-border-strong bg-surface shadow-xs px-3 text-md text-text"
            >
              <option value="routine">Routine</option>
              <option value="urgent">Urgent</option>
              <option value="emergency">Emergency</option>
            </select>
          )}
        </FormField>

        <Button
          onClick={() => void submit()}
          disabled={busy || !toFacility.trim() || !reason.trim()}
        >
          {busy ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : null}
          Issue referral
        </Button>
      </section>
    </div>
  );
}
