import { db } from '@/db';
import { localWrite } from '@/db/write';
import { newId, type ReferralRow } from '@/db/types';
import { useSession } from '@/features/auth/session';
import { hasAnyRole } from '@/features/auth/roles';
import { nextNumber } from '@/features/patients/number';
import { advanceOnEvent } from '@/features/queue/write';
import { apiGet, ApiError } from '@/lib/api';
import { HOSPITAL } from '@/lib/branding';

const REFERRAL_ROLES = ['doctor', 'nurse', 'admin'] as const;

export interface IssueReferralLocalInput {
  patientId: string;
  encounterId: string;
  toFacility: string;
  reason: string;
  diagnosisSummary?: string;
  treatmentGiven?: string;
  urgency: 'routine' | 'urgent' | 'emergency';
}

/**
 * Issues a referral on this device first, so a doctor can refer a patient with
 * the network down. The row enters the sync outbox; the QR token is sealed by
 * the server once the row arrives and can then be generated/reprinted here.
 */
export async function issueReferralLocal(input: IssueReferralLocalInput): Promise<ReferralRow> {
  const userID = useSession.getState().user?.userId;
  if (!userID) throw new Error('Sign in to issue a referral.');
  const roles = useSession.getState().user?.roles ?? [];
  if (!hasAnyRole(roles, REFERRAL_ROLES)) {
    throw new Error('Your role cannot issue a referral.');
  }

  const encounter = await db.encounters.get(input.encounterId);
  if (!encounter) throw new Error('That visit is not on this device.');
  if (encounter.patientId !== input.patientId) {
    throw new Error('That visit belongs to a different patient.');
  }
  if (encounter.status !== 'active' || encounter.workflowStage === 'closed') {
    throw new Error('This visit is closed. Start a new visit to refer the patient.');
  }

  const patient = await db.patients.get(input.patientId);
  if (!patient) throw new Error('That patient is not on this device.');

  const toFacility = input.toFacility.trim();
  const reason = input.reason.trim();
  if (!toFacility) throw new Error('A receiving facility is required.');
  if (!reason) throw new Error('A referral reason is required.');

  const [facilityNameEntry, ttlEntry] = await Promise.all([
    db.syncMeta.get('facilityName'),
    db.syncMeta.get('referralTtlHours'),
  ]);
  const fromFacility =
    typeof facilityNameEntry?.value === 'string' && facilityNameEntry.value
      ? facilityNameEntry.value
      : HOSPITAL.name;
  const ttlHours = typeof ttlEntry?.value === 'number' && ttlEntry.value > 0 ? ttlEntry.value : 48;

  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + ttlHours * 60 * 60 * 1000).toISOString();

  const row: ReferralRow = {
    id: newId(),
    referralNumber: await nextNumber('REF'),
    patientId: patient.id,
    encounterId: encounter.id,
    patientName: `${patient.firstName} ${patient.surname}`,
    patientAgeYears: patient.ageYears,
    patientSex: patient.gender,
    fromFacility,
    toFacility,
    reason,
    diagnosisSummary: input.diagnosisSummary?.trim() || null,
    treatmentGiven: input.treatmentGiven?.trim() || null,
    urgency: input.urgency,
    status: 'issued',
    issuedAt: nowIso,
    expiresAt,
    issuedBy: userID,
    revokedAt: null,
    revokedBy: null,
    revokeReason: null,
    revision: 1,
    serverRev: 0,
    syncState: 'pending',
    deletedAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
    createdBy: userID,
    updatedBy: userID,
  };

  await localWrite<ReferralRow>('referrals', row);
  await advanceOnEvent(encounter.id, 'referred');
  return row;
}

/**
 * Returns a QR token for a stored referral. If the referral was issued offline
 * and has not reached the server yet, pushes sync and retries briefly.
 */
export async function ensureReferralToken(referralId: string): Promise<string> {
  const referral = await db.referrals.get(referralId);
  if (!referral) throw new Error('That referral is not on this device.');
  if (referral.status === 'revoked') {
    throw new Error('This referral has been revoked.');
  }
  if (new Date(referral.expiresAt).getTime() < Date.now()) {
    throw new Error('This referral has expired.');
  }

  const cached = await db.referral_tokens.get(referralId);
  if (cached?.token) return cached.token;

  if (!navigator.onLine) {
    throw new Error('Connect to the internet once to generate the QR code for this referral.');
  }

  // A session started from the device's offline verifier has no server refresh
  // token. That is by design, but it means the server will reject every
  // protected call until the user signs in online again. Fail with an
  // instruction instead of a terse 401 and a burst of retries.
  const session = useSession.getState();
  if (!session.accessToken && !session.refreshToken) {
    throw new Error(
      'This device is signed in offline. Sign out and sign in again while connected to generate the QR code.',
    );
  }

  let lastError: unknown;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    if (attempt === 0 || attempt % 3 === 0) {
      try {
        const engine = await import('@/sync/engine');
        await engine.runSync();
      } catch {
        // A pull error must not stop the token attempt; the retry loop decides.
      }
    }
    try {
      const { data } = await apiGet<{ token: string }>(
        `/referral-qr/${encodeURIComponent(referralId)}`,
      );
      if (data?.token) {
        await db.referral_tokens.put({
          id: referralId,
          token: data.token,
          fetchedAt: new Date().toISOString(),
        });
        return data.token;
      }
    } catch (error) {
      lastError = error;
      // Auth/permission/validation failures will not fix themselves by waiting.
      // Only a missing row (still syncing) or a transient network error deserves
      // another attempt.
      if (
        error instanceof ApiError &&
        (error.status === 401 ||
          error.status === 403 ||
          error.code === 'VALIDATION_FAILED' ||
          error.code === 'FORBIDDEN')
      ) {
        break;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 600));
  }

  throw lastError instanceof Error
    ? lastError
    : new Error('This referral has not reached the server yet. Try again once sync finishes.');
}

export async function revokeReferralLocal(referralId: string, reason: string): Promise<void> {
  const userID = useSession.getState().user?.userId;
  if (!userID) throw new Error('Sign in to revoke a referral.');
  const roles = useSession.getState().user?.roles ?? [];
  if (!hasAnyRole(roles, REFERRAL_ROLES)) {
    throw new Error('Your role cannot revoke a referral.');
  }
  if (!reason.trim()) throw new Error('A revocation reason is required.');

  const referral = await db.referrals.get(referralId);
  if (!referral) throw new Error('That referral is not on this device.');
  if (referral.status === 'revoked') throw new Error('This referral is already revoked.');

  await localWrite<ReferralRow>('referrals', {
    ...referral,
    status: 'revoked',
    revokedAt: new Date().toISOString(),
    revokedBy: userID,
    revokeReason: reason.trim(),
  });
  await db.referral_tokens.delete(referralId);
}

/** Status a person should see: expired is derived from the deadline. */
export function referralDisplayStatus(referral: ReferralRow): string {
  if (referral.status === 'revoked') return 'revoked';
  if (new Date(referral.expiresAt).getTime() < Date.now()) return 'expired';
  return referral.status;
}
