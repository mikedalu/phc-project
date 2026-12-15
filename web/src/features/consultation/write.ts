import { db } from '@/db';
import { localWrite, localWriteMany, type WriteItem } from '@/db/write';
import {
  newId,
  type ChargeRow,
  type DiagnosisRow,
  type InvoiceRow,
  type LabOrderRow,
  type PrescriptionItemRow,
  type PrescriptionRow,
} from '@/db/types';
import { useSession } from '@/features/auth/session';
import { hasAnyRole } from '@/features/auth/roles';
import { nextNumber } from '@/features/patients/number';
import { resolveLabTariff, resolveTariff } from '@/features/billing/tariffs';
import { advanceOnEvent } from '@/features/queue/write';

/**
 * The doctor's writes, all local-first.
 *
 * A consultation is where the record is created that everything downstream
 * bills against, so it must work with the network down — the same rule as the
 * rest of the clinical record.
 */

async function requireActiveEncounter(encounterId: string) {
  const roles = useSession.getState().user?.roles ?? [];
  if (!hasAnyRole(roles, ['doctor', 'admin'])) {
    throw new Error('Only a doctor or administrator can write in a consultation.');
  }
  const encounter = await db.encounters.get(encounterId);
  if (!encounter) throw new Error('That visit is not on this device.');
  if (encounter.status !== 'active' || encounter.workflowStage === 'closed') {
    throw new Error('This visit is closed. Start a new visit to add clinical records.');
  }
  return encounter;
}

export async function addDiagnosis(input: {
  patientId: string;
  encounterId: string;
  diagnosisType: DiagnosisRow['diagnosisType'];
  icd10Code: string | null;
  description: string;
  clinicalNotes: string | null;
}): Promise<DiagnosisRow> {
  const userID = useSession.getState().user?.userId;
  if (!userID) throw new Error('Cannot record a diagnosis without a signed-in user.');
  if (!input.description.trim()) throw new Error('A diagnosis needs a description.');
  await requireActiveEncounter(input.encounterId);

  const now = new Date().toISOString();

  return localWrite<DiagnosisRow>('diagnoses', {
    id: newId(),
    patientId: input.patientId,
    encounterId: input.encounterId,
    diagnosisType: input.diagnosisType,
    icd10Code: input.icd10Code?.trim() || null,
    description: input.description.trim(),
    clinicalNotes: input.clinicalNotes?.trim() || null,
    diagnosedAt: now,
    diagnosedBy: userID,
    revision: 1,
    serverRev: 0,
    syncState: 'pending',
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: userID,
    updatedBy: userID,
  });
}

export async function addLabOrder(input: {
  patientId: string;
  encounterId: string;
  testCode: string;
  testName: string;
  specimenType: LabOrderRow['specimenType'];
  clinicalIndication: string | null;
  priority: LabOrderRow['priority'];
}): Promise<LabOrderRow> {
  const userID = useSession.getState().user?.userId;
  if (!userID) throw new Error('Cannot raise a lab order without a signed-in user.');
  const encounter = await requireActiveEncounter(input.encounterId);

  const now = new Date().toISOString();
  const orderId = newId();
  const tariff = await resolveLabTariff(input.testCode.trim());

  const order: LabOrderRow = {
    id: orderId,
    patientId: input.patientId,
    encounterId: input.encounterId,
    orderNumber: await nextNumber('LAB'),
    testCode: input.testCode.trim(),
    testName: input.testName.trim(),
    specimenType: input.specimenType,
    clinicalIndication: input.clinicalIndication?.trim() || null,
    priority: input.priority,
    status: 'ordered',
    orderedAt: now,
    orderedBy: userID,
    collectedAt: null,
    collectedBy: null,
    completedAt: null,
    invoiceId: null,
    chargeId: null,
    revision: 1,
    serverRev: 0,
    syncState: 'pending',
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: userID,
    updatedBy: userID,
  };

  if (tariff.priceMinor > 0) {
    const patient = await db.patients.get(input.patientId);
    if (!patient) throw new Error('That patient is not on this device.');

    const invoiceId = newId();
    const chargeId = newId();
    order.invoiceId = invoiceId;
    order.chargeId = chargeId;

    const invoice: InvoiceRow = {
      id: invoiceId,
      invoiceNumber: await nextNumber('INV'),
      patientId: patient.id,
      householdId: patient.householdId,
      encounterId: encounter.id,
      invoiceType: 'lab',
      status: 'unpaid',
      totalMinor: tariff.priceMinor,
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

    const charge: ChargeRow = {
      id: chargeId,
      invoiceId,
      patientId: patient.id,
      householdId: patient.householdId,
      chargeType: 'lab',
      tariffId: tariff.tariffId,
      description: input.testName.trim(),
      referenceId: orderId,
      referenceType: 'lab_order',
      quantity: 1,
      unitPriceMinor: tariff.priceMinor,
      amountMinor: tariff.priceMinor,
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

    await localWriteMany([
      { table: 'invoices', row: invoice },
      { table: 'charges', row: charge },
      { table: 'lab_orders', row: order },
    ]);
  } else {
    await localWrite<LabOrderRow>('lab_orders', order);
  }

  await advanceOnEvent(encounter.id, 'lab_ordered');
  return order;
}

/**
 * Writes a prescription with its bill, entirely on this device.
 *
 * ═══ WHY NOT THE REST ENDPOINT ═══
 *
 * `POST /consultations/:id/prescriptions` exists and does the same thing inside
 * one server transaction. But the doctor may be offline, and a prescribing form
 * that refuses without a connection is a form the ward will work around on paper.
 *
 * Everything is written in ONE local transaction and in DEPENDENCY ORDER —
 * invoice, charge, prescription, items — because the sync applier inserts them
 * in the order the outbox holds them, and a prescription that references an
 * invoice the server has not seen yet is a foreign-key violation.
 */
export interface PrescriptionLine {
  drugName: string;
  dose: string;
  frequency: string;
  durationDays: number | null;
  quantity: number;
  unitPriceMinor: number;
}

export async function addPrescription(input: {
  patientId: string;
  encounterId: string;
  lines: PrescriptionLine[];
  notes?: string | null;
  prescriptionType?: PrescriptionRow['prescriptionType'];
}): Promise<{ prescriptionId: string; totalMinor: number }> {
  const userID = useSession.getState().user?.userId;
  if (!userID) throw new Error('Cannot prescribe without a signed-in user.');
  await requireActiveEncounter(input.encounterId);
  if (input.lines.length === 0) throw new Error('A prescription needs at least one drug.');

  const lines = input.lines.filter((l) => l.drugName.trim() && l.quantity > 0);
  if (lines.length === 0) throw new Error('A prescription needs at least one drug.');

  // dose and frequency are NOT NULL columns on the server. Rejecting them here
  // rather than storing an empty string means the row can sync as a valid item
  // instead of being refused by the database on push.
  if (lines.some((line) => !line.dose.trim() || !line.frequency.trim())) {
    throw new Error('Each drug needs a dose and a frequency.');
  }

  const now = new Date().toISOString();
  const drugsTotal = lines.reduce((sum, l) => sum + Math.round(l.unitPriceMinor * l.quantity), 0);
  const dispensingTariff = await resolveTariff('DRUG_DISP');
  const dispensingFee = dispensingTariff?.priceMinor ?? 0;
  const total = drugsTotal + dispensingFee;

  const patient = await db.patients.get(input.patientId);
  if (!patient) throw new Error('That patient is not on this device.');

  const prescriptionId = newId();
  const invoiceId = newId();
  const chargeId = newId();
  const feeChargeId = newId();

  const invoice: InvoiceRow = {
    id: invoiceId,
    invoiceNumber: await nextNumber('INV'),
    patientId: patient.id,
    householdId: patient.householdId,
    encounterId: input.encounterId,
    invoiceType: 'drug',
    status: 'unpaid',
    totalMinor: total,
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

  const drugCharge: ChargeRow | null =
    drugsTotal > 0
      ? {
          id: chargeId,
          invoiceId,
          patientId: patient.id,
          householdId: patient.householdId,
          chargeType: 'drug',
          tariffId: null,
          description: `Prescription · ${lines.length} item${lines.length === 1 ? '' : 's'}`,
          referenceId: prescriptionId,
          referenceType: 'prescription',
          quantity: 1,
          unitPriceMinor: drugsTotal,
          amountMinor: drugsTotal,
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
        }
      : null;

  const feeCharge: ChargeRow | null =
    dispensingFee > 0
      ? {
          id: feeChargeId,
          invoiceId,
          patientId: patient.id,
          householdId: patient.householdId,
          chargeType: 'drug',
          tariffId: dispensingTariff?.tariffId ?? null,
          description: dispensingTariff?.name ?? 'Dispensing fee',
          referenceId: prescriptionId,
          referenceType: 'prescription_fee',
          quantity: 1,
          unitPriceMinor: dispensingFee,
          amountMinor: dispensingFee,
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
        }
      : null;

  const prescription: PrescriptionRow = {
    id: prescriptionId,
    prescriptionNumber: await nextNumber('RX'),
    patientId: patient.id,
    encounterId: input.encounterId,
    prescriptionType: input.prescriptionType ?? 'opd',
    status: 'pending_payment',
    prescribedAt: now,
    prescribedBy: userID,
    invoiceId,
    notes: input.notes?.trim() || null,
    revision: 1,
    serverRev: 0,
    syncState: 'pending',
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: userID,
    updatedBy: userID,
  };

  const items: PrescriptionItemRow[] = lines.map((line) => ({
    id: newId(),
    prescriptionId,
    drugName: line.drugName.trim(),
    dose: line.dose.trim(),
    frequency: line.frequency.trim(),
    durationDays: line.durationDays,
    quantityPrescribed: line.quantity,
    route: null,
    instructions: null,
    chargeId: drugCharge ? chargeId : null,
    unitPriceMinor: line.unitPriceMinor,
    amountMinor: Math.round(line.unitPriceMinor * line.quantity),
    revision: 1,
    serverRev: 0,
    syncState: 'pending',
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: userID,
    updatedBy: userID,
  }));

  // Dependency order: invoice -> charges -> prescription -> items.
  const writes: WriteItem[] = [{ table: 'invoices', row: invoice }];
  if (drugCharge) writes.push({ table: 'charges', row: drugCharge });
  if (feeCharge) writes.push({ table: 'charges', row: feeCharge });
  writes.push({ table: 'prescriptions', row: prescription });
  for (const item of items) writes.push({ table: 'prescription_items', row: item });
  await localWriteMany(writes);

  await advanceOnEvent(input.encounterId, 'prescription_created');
  return { prescriptionId, totalMinor: total };
}
