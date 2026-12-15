import { uuidv7 } from 'uuidv7';

/** A row generated on another device, arriving via sync. */
export interface BaseRow {
  id: string;
  /** Client-side edit counter. Advisory — the server's serverRev is authority. */
  revision: number;
  /** Server-assigned, monotonic per row. Assigned by the API, never by us. */
  serverRev: number;
  /** 'pending' until pushed and acknowledged; 'conflict' if the server refused. */
  syncState: 'pending' | 'synced' | 'conflict';
  /** Soft delete ONLY. A row is never hard-deleted, so the tombstone replicates. */
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /**
   * Who created / last updated the row. Part of the nine sync columns, and set
   * by `localWrite` from the session — a screen must never pass these itself.
   * The server overrides `updated_by` with the authenticated user if they drift.
   */
  createdBy: string;
  updatedBy: string;
}

/** Domain-specific columns are added per table; see the interfaces below. */

export interface PatientRow extends BaseRow {
  patientNumber: string;
  householdId: string | null;
  firstName: string;
  middleName: string | null;
  surname: string;
  dateOfBirth: string | null;
  ageYears: number | null;
  ageMonths: number | null;
  ageRecordedAt: string | null;
  gender: 'male' | 'female' | 'other' | 'unknown';
  maritalStatus: string | null;
  phone: string | null;
  altPhone: string | null;
  tribe: string | null;
  occupation: string | null;
  address: string | null;
  addressLandmark: string | null;
  bloodGroup: string | null;
  genotype: string | null;
  allergies: string | null;
  chronicConditions: string | null;
  isDeceased: boolean;
  registrationDate: string;
  isActive: boolean;
}

export interface HouseholdRow extends BaseRow {
  familyNumber: string;
  familyName: string;
  headPatientId: string | null;
  phone: string | null;
  address: string | null;
  notes: string | null;
  isActive: boolean;
}

export type WorkflowStage =
  | 'registered'
  | 'vitals_done'
  | 'awaiting_doctor'
  | 'in_consultation'
  | 'awaiting_lab'
  | 'lab_done'
  | 'awaiting_lab_payment'
  | 'awaiting_pharmacy'
  | 'awaiting_drug_payment'
  | 'pharmacy_done'
  | 'admitted'
  | 'closed';

export interface EncounterRow extends BaseRow {
  visitNumber: string;
  patientId: string;
  householdId: string | null;
  encounterType: 'opd' | 'anc' | 'immunisation' | 'emergency' | 'follow_up' | 'inpatient';
  workflowStage: WorkflowStage;
  status: 'active' | 'closed' | 'cancelled';
  priority: 0 | 1 | 2;
  chiefComplaint: string | null;
  queuedAt: string;
  startedAt: string | null;
  closedAt: string | null;
  attendingDoctorId: string | null;
  attendingNurseId: string | null;
  notes: string | null;
}

/**
 * A clinical opinion. APPEND-ONLY: a changed mind is a new row, never an edit —
 * what the doctor thought first is part of the record.
 */
export interface DiagnosisRow extends BaseRow {
  patientId: string;
  encounterId: string;
  diagnosisType: 'primary' | 'secondary' | 'differential' | 'provisional' | 'final';
  icd10Code: string | null;
  description: string;
  clinicalNotes: string | null;
  diagnosedAt: string;
  diagnosedBy: string;
}

/**
 * A test request. LWW, because STATUS advances — ordered → collected →
 * resulted is an edit to the row, not a new fact.
 */
export interface LabOrderRow extends BaseRow {
  patientId: string;
  encounterId: string;
  orderNumber: string;
  testCode: string;
  testName: string;
  specimenType: string | null;
  clinicalIndication: string | null;
  priority: 'routine' | 'urgent' | 'stat';
  status: 'ordered' | 'collected' | 'resulted' | 'cancelled';
  orderedAt: string;
  orderedBy: string;
  collectedAt: string | null;
  collectedBy: string | null;
  completedAt: string | null;
  invoiceId: string | null;
  chargeId: string | null;
}

/**
 * A measured parameter. APPEND-ONLY: a corrected value is a NEW result, because
 * the original measurement is what the doctor acted on.
 */
export interface LabResultRow extends BaseRow {
  labOrderId: string;
  patientId: string;
  parameterName: string;
  valueText: string | null;
  valueNumeric: number | null;
  unit: string | null;
  referenceRange: string | null;
  abnormalFlag: 'normal' | 'low' | 'high' | 'critical_low' | 'critical_high' | null;
  resultAt: string;
  resultBy: string;
  remarks: string | null;
}

/** A priced item. Snapshot into the charge it creates; never read back live. */
export interface TariffRow extends BaseRow {
  code: string;
  name: string;
  category: string;
  unitPriceMinor: number;
  unit: string | null;
  isActive: boolean;
  effectiveFrom: string;
  effectiveTo: string | null;
}

/** The bill. `totalMinor` is a sum of charges, NOT a balance. */
export interface InvoiceRow extends BaseRow {
  invoiceNumber: string;
  patientId: string;
  householdId: string | null;
  encounterId: string | null;
  invoiceType: string;
  status: 'unpaid' | 'partially_paid' | 'paid' | 'void';
  totalMinor: number;
  issuedAt: string;
  issuedBy: string;
  voidedAt: string | null;
  voidReason: string | null;
  notes: string | null;
}

/** One line of a bill. `unitPriceMinor` is snapshotted at creation. */
export interface ChargeRow extends BaseRow {
  invoiceId: string;
  patientId: string;
  householdId: string | null;
  chargeType: string;
  tariffId: string | null;
  description: string;
  referenceId: string | null;
  referenceType: string | null;
  quantity: number;
  unitPriceMinor: number;
  amountMinor: number;
  status: 'active' | 'void';
  postedAt: string;
  voidedAt: string | null;
  voidReason: string | null;
}

/**
 * Money received. APPEND-ONLY, and `operationId` is the idempotency key: the
 * same value must never post twice, on any device.
 */
export interface PaymentRow extends BaseRow {
  operationId: string;
  receiptNumber: string;
  payerPatientId: string | null;
  householdId: string | null;
  amountMinor: number;
  currencyCode: string;
  paymentMethod: 'cash' | 'transfer' | 'pos_card' | 'waiver';
  paymentReference: string | null;
  status: 'posted' | 'reversed';
  paidAt: string;
  receivedBy: string;
  reversalOfPaymentId: string | null;
  reversedByPaymentId?: string | null;
  reversalReason?: string | null;
  notes: string | null;
}

/** Which charge a payment settled. Append-only. */
export interface AllocationRow extends BaseRow {
  paymentId: string;
  chargeId: string;
  amountMinor: number;
  allocatedAt: string;
  allocatedBy: string;
}

/** A drug request. Its status tracks payment as well as dispensing. */
export interface PrescriptionRow extends BaseRow {
  prescriptionNumber: string;
  patientId: string;
  encounterId: string;
  prescriptionType: 'opd' | 'inpatient' | 'discharge' | 'refill';
  status: 'pending_payment' | 'paid' | 'partially_dispensed' | 'dispensed' | 'cancelled';
  prescribedAt: string;
  prescribedBy: string;
  invoiceId: string | null;
  notes: string | null;
}

export interface PrescriptionItemRow extends BaseRow {
  prescriptionId: string;
  drugName: string;
  dose: string;
  frequency: string;
  durationDays: number | null;
  quantityPrescribed: number;
  route: string | null;
  instructions: string | null;
  chargeId: string | null;
  unitPriceMinor: number;
  amountMinor: number;
}

/** Stock left the shelf. Append-only. */
export interface DispenseRow extends BaseRow {
  prescriptionId: string;
  patientId: string;
  dispensedAt: string;
  dispensedBy: string;
  notes: string | null;
}

/** How much of one drug line left the shelf in a dispense. Append-only. */
export interface DispenseItemRow extends BaseRow {
  dispenseId: string;
  prescriptionItemId: string;
  quantity: number;
}

/** A referral note issued by this facility. Synced; the QR token is not stored on server. */
export interface ReferralRow extends BaseRow {
  referralNumber: string;
  patientId: string;
  encounterId: string;
  patientName: string;
  patientAgeYears: number | null;
  patientSex: string | null;
  fromFacility: string;
  toFacility: string;
  reason: string;
  diagnosisSummary: string | null;
  treatmentGiven: string | null;
  urgency: 'routine' | 'urgent' | 'emergency';
  status: 'issued' | 'viewed' | 'revoked' | 'expired';
  issuedAt: string;
  expiresAt: string;
  issuedBy: string;
  revokedAt: string | null;
  revokedBy: string | null;
  revokeReason: string | null;
}

/** Local-only cache of generated QR tokens; never synced. */
export interface ReferralTokenRow {
  id: string;
  token: string;
  fetchedAt: string;
}

/** One stay in the ward. */
export interface AdmissionRow extends BaseRow {
  patientId: string;
  encounterId: string;
  ward: string;
  bedNumber: string | null;
  status: 'admitted' | 'discharged' | 'transferred';
  admittedAt: string;
  admittedBy: string;
  dischargedAt: string | null;
  dischargedBy: string | null;
  dischargeNotes: string | null;
  finalDiagnosis?: string | null;
  dischargeSummary?: string | null;
  dischargePrescription?: string | null;
  invoiceId: string | null;
}

/**
 * One billable NIGHT. `chargeDate` plus the admission identifies it — the same
 * night must never be billed twice, on any device.
 */
export interface WardChargeRow extends BaseRow {
  admissionId: string;
  patientId: string;
  chargeDate: string;
  ward: string;
  unitPriceMinor: number;
  amountMinor: number;
  invoiceId: string | null;
  chargeId: string | null;
}

export interface VitalsRow extends BaseRow {
  patientId: string;
  encounterId: string | null;
  admissionId: string | null;
  recordedAt: string;
  bpSystolic: number | null;
  bpDiastolic: number | null;
  temperatureC: number | null;
  pulseRate: number | null;
  respiratoryRate: number | null;
  heightCm: number | null;
  weightKg: number | null;
  spo2: number | null;
  bmi: number | null;
  painScore: number | null;
  notes: string | null;
  recordedBy: string;
}

/** ────────────────────────────────────────────────────────────────────────
 *  Local-only infrastructure tables. These never sync.
 *  See docs/02-SYNC-PROTOCOL.md §3.1.
 *  ──────────────────────────────────────────────────────────────────────── */

/**
 * One queued local mutation awaiting push.
 *
 * This is the table that makes offline writes work. A row lands here in the
 * SAME Dexie transaction as the domain row — see `localWrite` in ./write.ts.
 * If the two writes are ever separated, a record can exist locally and never
 * reach the server, which looks perfectly fine on that one machine forever.
 */
export interface OutboxEntry {
  /** This is the operation_id sent to the server for idempotency. */
  id: string;
  entityTable: string;
  rowId: string;
  operation: 'insert' | 'update' | 'delete';
  /** The FULL row, not a diff. The server applies it wholesale for LWW tables. */
  payload: unknown;
  /** The serverRev this edit was based on; null for an insert. */
  baseServerRev: number | null;
  status: 'pending' | 'inflight' | 'failed' | 'done';
  attempts: number;
  lastError: string | null;
  /** Epoch ms. Backoff gate, indexed so the drain query stays cheap. */
  nextAttemptAt: number;
  createdAt: number;
  /** The client's claimed updatedAt, kept for clock-skew detection. */
  deviceRecordedAt: string;
}

/**
 * Keys in the `syncMeta` k/v store.
 *
 * Note what is deliberately NOT here: `deviceId`. The device id lives in the
 * `deviceKeys` row and nowhere else. Two sources of truth for an identity value
 * is how one half of the app ends up signing as a device the server has never
 * seen.
 */
export type SyncMetaKey =
  | 'pullCursor'
  | 'lastPushAt'
  | 'lastPullAt'
  | 'lastError'
  | 'bootstrapped'
  | 'offlineSince'
  /** Cached copy of the server's OFFLINE_POLICY, so the rule works offline. */
  | 'offlinePolicy'
  /** Set when the server says our cursor is older than its retention window. */
  | 'fullResyncRequired'
  /** Facility code from /meta, cached so offline numbering works. */
  | 'facilityCode'
  | 'facilityName'
  | 'facilityAddress'
  | 'facilityPhone'
  | 'facilityLga'
  | 'facilityState'
  | 'referralTtlHours';

export interface SyncMeta {
  key: SyncMetaKey;
  value: unknown;
}

/** A conflict the server reported, parked for a human to look at. */
export interface LocalConflict {
  id: string;
  entityTable: string;
  rowId: string;
  conflictType: 'lww_lost' | 'lww_won' | 'unique_violation' | 'rejected';
  serverRow: unknown | null;
  localRow: unknown | null;
  reason: string;
  detectedAt: number;
  /** 0/1 rather than boolean so Dexie can index and filter it. */
  acknowledged: 0 | 1;
}

/** Per-device document-number counter, so numbers are unique while offline. */
export interface NumberCounter {
  key: string;
  lastValue: number;
}

/**
 * The development probe row. Mirrors the server's `sync_probe` table.
 *
 * Not clinical. It exists so the sync engine can be driven end to end from two
 * browsers before any clinical table exists — see docs/02-SYNC-PROTOCOL.md and
 * the `/dev/sync` screen.
 */
export interface SyncProbeRow extends BaseRow {
  title: string;
  body: string | null;
}

/**
 * The device's ECDSA P-256 keypair. ONE row, `id = 'local'`.
 *
 * This is the most sensitive row in the local database: it signs every sync
 * push. It is stored as an exported JWK because a non-extractable `CryptoKey`
 * cannot be persisted — the bytes cannot be read out, so they cannot be written
 * down. docs/05-SECURITY.md §4.2 weighs the options; Option B is this one,
 * chosen because a PHC workstation reboots daily and re-registering a key on
 * every boot would make the device control unusable.
 *
 * The JWK is exported exactly ONCE, at creation. On every subsequent load it is
 * re-imported non-extractable, so for the whole session the key cannot be read
 * back out by JavaScript — including by this app.
 */
export interface DeviceKeyRow {
  /** Constant 'local'. There is exactly one identity per browser profile. */
  id: 'local';
  /** Sent to the server; also the JWT's `device_id` claim. */
  deviceId: string;
  algorithm: 'ES256';
  /** Private key as JWK. Never log this, never sync it, never put it in a URL. */
  privateKeyJwk: JsonWebKey;
  /** base64url SPKI DER — the exact string POST /api/v1/devices stores. */
  publicKeyB64: string;
  /** SHA-256 of the SPKI DER, lowercase hex. The admin-facing identity of this key. */
  fingerprint: string;
  /** False until the server has confirmed it stored this public key. */
  registered: boolean;
  createdAt: string;
}

/**
 * The signed-in session, as it survives a reload. ONE row, `key = 'current'`.
 *
 * ═══ WHAT IS DELIBERATELY ABSENT ═══
 * The ACCESS token. It lives in memory only, because it is worthless after
 * fifteen minutes and writing it down would put a bearer credential at rest for
 * no benefit. The REFRESH token is here because offline operation requires it:
 * the device must be able to trade it for an access token when the network comes
 * back, and that trade cannot happen if the token was lost on reload.
 *
 * ═══ THE OFFLINE DEADLINE IS SERVER-ISSUED ═══
 * `offlineGraceExpiresAt` comes from the API, never from this device's clock.
 * A device that rolls its clock back can only make the local check stricter,
 * never looser — which is the whole point (docs/05-SECURITY.md §3.5).
 */
export interface SessionRow {
  key: 'current';
  userId: string;
  staffNumber: string;
  displayName: string;
  roles: string[];
  refreshToken: string;
  /** The JWT's device_id claim; also the signing device. */
  deviceId: string;
  /** ISO-8601, from the server. */
  offlineGraceExpiresAt: string;
  /** ISO-8601. When this device last successfully authenticated online. */
  lastOnlineAuthAt: string;
  sessionId: string;
  /**
   * True when the account still holds an administrator-issued temporary
   * password. Persisted so a reload cannot bypass the forced change.
   */
  mustChangePassword: boolean;
}

/**
 * The offline sign-in credential. ONE row, `id = 'local'`.
 *
 * ═══ WHAT THIS IS, AND WHAT IT IS NOT ═══
 *
 * It is an Argon2id VERIFIER derived from the user's password plus a salt this
 * device generated and has never transmitted. It is NOT the password, and it is
 * NOT the server's password hash.
 *
 * Storing the server's hash would be a credential-equivalent leak: that hash is
 * exactly what the server compares against, so anyone reading the local replica
 * could present it at the login endpoint. Storing the plaintext is worse. A
 * verifier with a device-only salt matches neither, so stealing it does not let
 * an attacker replay it anywhere (docs/05-SECURITY.md §3).
 *
 * The honest residual risk: a device holding this can test password guesses
 * offline, at Argon2id cost, forever. That is why there is an attempt counter and
 * a lockout, and why the whole entry expires with the offline grace window.
 */
export interface OfflineCredentialRow {
  id: 'local';
  userId: string;
  staffNumber: string;
  displayName: string;
  roles: string[];
  /** base64url, 16 random bytes, generated HERE and never sent to the server. */
  saltB64: string;
  /** Argon2id output, lowercase hex. */
  verifierHex: string;
  /** Cost parameters as supplied by the server, so they can be raised centrally. */
  params: { memoryKiB: number; iterations: number; parallelism: number };
  /** Copied from the last ONLINE authentication; the offline window starts there. */
  offlineGraceExpiresAt: string;
  lastOnlineAuthAt: string;
  createdAt: string;
  /** Consecutive failed offline sign-ins, reset on success. */
  failedAttempts: number;
  /** ISO-8601. Set after too many failures; cleared when it passes. */
  lockedUntil: string | null;
}

/** Generates a time-ordered UUID. The ONLY way IDs are created in this app. */
export function newId(): string {
  return uuidv7();
}

/** Single source of "now". Never call new Date() inline — see CODING-STANDARDS. */
export function nowIso(): string {
  return new Date().toISOString();
}
