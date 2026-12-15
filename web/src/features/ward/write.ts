import { db } from '@/db';
import { localWrite, localWriteMany, type WriteItem } from '@/db/write';
import {
  newId,
  type AdmissionRow,
  type ChargeRow,
  type EncounterRow,
  type InvoiceRow,
  type WardChargeRow,
} from '@/db/types';
import { useSession } from '@/features/auth/session';
import { hasAnyRole } from '@/features/auth/roles';
import { nextStages } from '@/features/queue/write';
import { formatMoney, invoiceBalance } from '@/features/billing/write';
import { nextNumber } from '@/features/patients/number';
import { resolveTariff } from '@/features/billing/tariffs';

/**
 * The ward, client side.
 *
 * The bed-day guard is applied HERE as well as in the database: a night is
 * identified by its DATE, so the second device to charge 2026-10-15 for the same
 * admission is told the night is already billed instead of billing it again.
 * Doing it locally means a ward running offline cannot double-charge either.
 */

/** UTC midnight for a date, so two timezones agree on which night this is. */
export function nightOf(date: Date): string {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
    .toISOString()
    .slice(0, 10);
}

export async function admitPatient(input: {
  patientId: string;
  encounterId: string;
  ward: string;
  bedNumber: string | null;
}): Promise<AdmissionRow> {
  const userID = useSession.getState().user?.userId;
  if (!userID) throw new Error('Cannot admit without a signed-in user.');
  const roles = useSession.getState().user?.roles ?? [];
  if (!hasAnyRole(roles, ['doctor', 'nurse', 'admin'])) {
    throw new Error('Your role cannot admit a patient.');
  }
  if (!input.ward.trim()) throw new Error('A ward is required.');

  const wardName = input.ward.trim();
  const bedName = input.bedNumber?.trim() || null;
  if (bedName) {
    const occupied = await db.admissions
      .filter(
        (a) =>
          a.status === 'admitted' &&
          a.ward.trim().toLowerCase() === wardName.toLowerCase() &&
          (a.bedNumber ?? '').trim().toLowerCase() === bedName.toLowerCase(),
      )
      .first();
    if (occupied) {
      throw new Error(`Bed ${bedName} in ${wardName} is already occupied.`);
    }
  }

  const open = await db.admissions
    .where('patientId')
    .equals(input.patientId)
    .filter((a) => a.status === 'admitted')
    .first();

  if (open) throw new Error('This patient is already admitted.');

  const encounter = await db.encounters.get(input.encounterId);
  if (!encounter) throw new Error('That visit is not on this device.');
  if (encounter.patientId !== input.patientId) {
    throw new Error('That visit belongs to a different patient.');
  }
  if (encounter.status !== 'active' || encounter.workflowStage === 'closed') {
    throw new Error('This visit is closed. Start a new visit to admit the patient.');
  }

  const now = new Date().toISOString();

  const admission: AdmissionRow = {
    id: newId(),
    patientId: input.patientId,
    encounterId: input.encounterId,
    ward: wardName,
    bedNumber: bedName,
    status: 'admitted',
    admittedAt: now,
    admittedBy: userID,
    dischargedAt: null,
    dischargedBy: null,
    dischargeNotes: null,
    finalDiagnosis: null,
    dischargeSummary: null,
    dischargePrescription: null,
    invoiceId: null,
    revision: 1,
    serverRev: 0,
    syncState: 'pending',
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: userID,
    updatedBy: userID,
  };

  const writes: WriteItem[] = [{ table: 'admissions', row: admission }];

  // The server moves the encounter to `admitted` in the same transaction. Do
  // the same locally, otherwise an offline admission leaves the queue showing a
  // patient in consultation while they are lying in a bed.
  if (
    encounter.workflowStage !== 'admitted' &&
    nextStages(encounter.workflowStage).includes('admitted')
  ) {
    writes.push({
      table: 'encounters',
      row: { ...encounter, workflowStage: 'admitted' } as EncounterRow,
    });
  }

  await localWriteMany(writes);
  return admission;
}

/**
 * Bills one night. Returns false when the night was already billed — a no-op,
 * not an error, exactly as the server reports it.
 */
export async function chargeNight(input: {
  admissionId: string;
  night: string;
  unitPriceMinor?: number;
}): Promise<boolean> {
  const userID = useSession.getState().user?.userId;
  if (!userID) throw new Error('Cannot bill a bed-day without a signed-in user.');
  const roles = useSession.getState().user?.roles ?? [];
  if (!hasAnyRole(roles, ['doctor', 'nurse', 'cashier', 'admin'])) {
    throw new Error('Your role cannot bill a bed-day.');
  }

  let unitPriceMinor = input.unitPriceMinor ?? 0;
  if (unitPriceMinor <= 0) {
    const tariff = await resolveTariff('WARD_DAY');
    unitPriceMinor = tariff?.priceMinor ?? 300000;
  }
  if (unitPriceMinor <= 0) throw new Error('A bed-day needs a price.');

  const admission = await db.admissions.get(input.admissionId);
  if (!admission) throw new Error('That admission is not on this device.');
  if (admission.status !== 'admitted') {
    throw new Error(`This admission is ${admission.status}; no further bed-days can be charged.`);
  }

  const existing = await db.ward_charges
    .where('admissionId')
    .equals(admission.id)
    .filter((c) => c.chargeDate === input.night)
    .first();

  if (existing) return false;

  const now = new Date().toISOString();
  const patient = await db.patients.get(admission.patientId);
  const patientHouseholdID = patient?.householdId ?? null;

  // Every bed-day must land on a bill. The cashier needs to see the balance on
  // this device even when the clinic is offline, so create the invoice and line
  // locally and let the server's ward-charge applier confirm them on sync. A
  // client-created invoice number is safe: numbers include the device prefix,
  // and the server's unique constraint handles any collision like any other.
  let invoice = admission.invoiceId ? await db.invoices.get(admission.invoiceId) : undefined;
  let invoiceWrites: WriteItem[] = [];

  if (!invoice) {
    const invoiceID = newId();
    const fresh: InvoiceRow = {
      id: invoiceID,
      invoiceNumber: await nextNumber('INV'),
      patientId: admission.patientId,
      householdId: patientHouseholdID,
      encounterId: admission.encounterId,
      invoiceType: 'ward',
      status: 'unpaid',
      totalMinor: unitPriceMinor,
      issuedAt: now,
      issuedBy: userID,
      voidedAt: null,
      voidReason: null,
      notes: null,
      revision: 1,
      serverRev: 0,
      syncState: 'pending',
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
      createdBy: userID,
      updatedBy: userID,
    };
    invoice = fresh;
    invoiceWrites = [{ table: 'invoices', row: fresh }];
  } else {
    invoiceWrites = [
      {
        table: 'invoices',
        row: {
          ...invoice,
          totalMinor: invoice.totalMinor + unitPriceMinor,
          // A new night on a previously settled invoice reopens the bill; the
          // cashier must take the balance before the patient can be discharged.
          status: invoice.status === 'paid' ? 'unpaid' : invoice.status,
        } as InvoiceRow,
      },
    ];
  }

  const chargeID = newId();
  const line: ChargeRow = {
    id: chargeID,
    invoiceId: invoice.id,
    patientId: admission.patientId,
    householdId: patientHouseholdID,
    chargeType: 'ward',
    tariffId: null,
    description: `Ward bed · ${admission.ward} · ${input.night}`,
    referenceId: null,
    referenceType: null,
    quantity: 1,
    unitPriceMinor: unitPriceMinor,
    amountMinor: unitPriceMinor,
    status: 'active',
    postedAt: now,
    voidedAt: null,
    voidReason: null,
    revision: 1,
    serverRev: 0,
    syncState: 'pending',
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: userID,
    updatedBy: userID,
  };

  const row: WardChargeRow = {
    id: newId(),
    admissionId: admission.id,
    patientId: admission.patientId,
    chargeDate: input.night,
    ward: admission.ward,
    unitPriceMinor: unitPriceMinor,
    amountMinor: unitPriceMinor,
    invoiceId: invoice.id,
    chargeId: chargeID,
    revision: 1,
    serverRev: 0,
    syncState: 'pending',
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: userID,
    updatedBy: userID,
  };

  const writes: WriteItem[] = [
    ...invoiceWrites,
    { table: 'charges', row: line },
    { table: 'ward_charges', row: row },
  ];

  if (admission.invoiceId !== invoice.id) {
    writes.push({
      table: 'admissions',
      row: { ...admission, invoiceId: invoice.id } as AdmissionRow,
    });
  }

  // Dependency order matters: invoice -> charge -> ward charge -> admission.
  await localWriteMany(writes);
  return true;
}

export async function transferPatient(
  admissionId: string,
  ward: string,
  bedNumber: string | null,
): Promise<AdmissionRow> {
  const userID = useSession.getState().user?.userId;
  if (!userID) throw new Error('Cannot transfer a patient without a signed-in user.');
  const roles = useSession.getState().user?.roles ?? [];
  if (!hasAnyRole(roles, ['doctor', 'nurse', 'admin'])) {
    throw new Error('Your role cannot transfer a patient.');
  }
  const admission = await db.admissions.get(admissionId);
  if (!admission) throw new Error('That admission is not on this device.');
  if (admission.status !== 'admitted') {
    throw new Error(`This admission is ${admission.status}; it cannot be transferred.`);
  }
  const wardName = ward.trim();
  const bedName = bedNumber?.trim() || null;
  if (!wardName) throw new Error('A destination ward is required.');

  if (bedName) {
    const occupied = await db.admissions
      .filter(
        (other) =>
          other.id !== admission.id &&
          other.status === 'admitted' &&
          other.ward.trim().toLowerCase() === wardName.toLowerCase() &&
          (other.bedNumber ?? '').trim().toLowerCase() === bedName.toLowerCase(),
      )
      .first();
    if (occupied) {
      throw new Error(`Bed ${bedName} in ${wardName} is already occupied.`);
    }
  }

  const updated: AdmissionRow = {
    ...admission,
    ward: wardName,
    bedNumber: bedName,
  };
  await localWrite<AdmissionRow>('admissions', updated);
  return updated;
}

/**
 * Charges every unbilled night from the admission date up to and including
 * `throughNight` (default: tonight). Returns how many new nights were added.
 * Used at discharge so a patient cannot leave with forgotten nights unbilled.
 */
export async function accrueUnbilledNights(
  admissionId: string,
  throughNight = nightOf(new Date()),
): Promise<number> {
  const admission = await db.admissions.get(admissionId);
  if (!admission) throw new Error('That admission is not on this device.');
  if (admission.status !== 'admitted') return 0;

  const tariff = await resolveTariff('WARD_DAY');
  const price = tariff?.priceMinor ?? 300000;
  if (price <= 0) return 0;

  const start = nightOf(new Date(admission.admittedAt));
  let cursor = start;
  let billed = 0;

  while (cursor <= throughNight) {
    const added = await chargeNight({ admissionId, night: cursor, unitPriceMinor: price });
    if (added) billed += 1;
    if (cursor === throughNight) break;
    const next = new Date(`${cursor}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    cursor = next.toISOString().slice(0, 10);
  }

  return billed;
}

export interface DischargeDetails {
  dischargeSummary?: string;
  finalDiagnosis?: string;
  dischargePrescription?: string;
  notes?: string;
}

/**
 * Discharges a patient: auto-accrues any unbilled bed-nights, enforces the
 * balance when a ward invoice exists, records the discharge document and
 * closes the encounter in one local transaction.
 */
export async function dischargePatient(
  admissionId: string,
  details: string | DischargeDetails,
): Promise<{ nightsBilled: number }> {
  const userID = useSession.getState().user?.userId;
  if (!userID) throw new Error('Cannot discharge without a signed-in user.');
  const roles = useSession.getState().user?.roles ?? [];
  if (!hasAnyRole(roles, ['doctor', 'nurse', 'admin'])) {
    throw new Error('Your role cannot discharge a patient.');
  }

  const admission = await db.admissions.get(admissionId);
  if (!admission) throw new Error('That admission is not on this device.');
  if (admission.status !== 'admitted') throw new Error(`Already ${admission.status}.`);

  const parsed: DischargeDetails =
    typeof details === 'string' ? { dischargeSummary: details, notes: details } : details;
  const dischargeSummary = parsed.dischargeSummary?.trim() || parsed.notes?.trim() || '';
  const finalDiagnosis = parsed.finalDiagnosis?.trim() || '';
  const dischargePrescription = parsed.dischargePrescription?.trim() || '';

  if (!finalDiagnosis) throw new Error('A final diagnosis is required before discharge.');
  if (!dischargeSummary) throw new Error('A discharge summary is required before discharge.');

  const nightsBilled = await accrueUnbilledNights(admissionId, nightOf(new Date()));
  const refreshed = (await db.admissions.get(admissionId)) ?? admission;

  // The server is the authority, but an offline workstation must apply the same
  // rule. If the ward invoice exists and has a balance, say so before writing
  // anything; the server repeats the check on sync.
  if (refreshed.invoiceId) {
    const due = await invoiceBalance(refreshed.invoiceId);
    if (due > 0) {
      throw new Error(`Settle the outstanding balance of ${formatMoney(due)} before discharge.`);
    }
  }

  const now = new Date().toISOString();
  const writes: WriteItem[] = [
    {
      table: 'admissions',
      row: {
        ...refreshed,
        status: 'discharged',
        dischargedAt: now,
        dischargedBy: userID,
        dischargeNotes: dischargeSummary,
        dischargeSummary,
        finalDiagnosis,
        dischargePrescription: dischargePrescription || null,
      } as AdmissionRow,
    },
  ];

  const encounter = await db.encounters.get(refreshed.encounterId);
  if (encounter && encounter.status === 'active') {
    writes.push({
      table: 'encounters',
      row: {
        ...encounter,
        workflowStage: 'closed',
        status: 'closed',
        closedAt: now,
      } as EncounterRow,
    });
  }

  await localWriteMany(writes);
  return { nightsBilled };
}
