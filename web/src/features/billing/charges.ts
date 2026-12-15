import { db } from '@/db';
import { localWriteMany, type WriteItem } from '@/db/write';
import {
  newId,
  type AllocationRow,
  type ChargeRow,
  type EncounterRow,
  type InvoiceRow,
  type PatientRow,
  type PaymentRow,
  type PrescriptionRow,
} from '@/db/types';
import { useSession } from '@/features/auth/session';
import { hasAnyRole } from '@/features/auth/roles';
import { nextNumber } from '@/features/patients/number';
import { resolveTariff, type ResolvedTariff } from './tariffs';

/** Maps a tariff category onto the database's allowed invoice_type values. */
export function invoiceTypeForCategory(category: string): string {
  switch (category) {
    case 'consultation':
      return 'consultation';
    case 'lab':
      return 'lab';
    case 'drug':
      return 'drug';
    case 'ward':
      return 'ward';
    case 'procedure':
      return 'procedure';
    default:
      return 'mixed';
  }
}

function chargeTypeForCategory(category: string): string {
  switch (category) {
    case 'consultation':
    case 'registration':
    case 'lab':
    case 'drug':
    case 'ward':
    case 'procedure':
      return category;
    default:
      return 'other';
  }
}

export async function buildTariffInvoiceRows(input: {
  patient: PatientRow;
  tariff: ResolvedTariff;
  quantity?: number;
  householdId?: string | null;
  encounterId?: string | null;
  description?: string;
  referenceId?: string | null;
  referenceType?: string | null;
  invoiceType?: string;
}): Promise<{ invoice: InvoiceRow; charge: ChargeRow }> {
  const userID = useSession.getState().user?.userId;
  if (!userID) throw new Error('Cannot raise a bill without a signed-in user.');

  const now = new Date().toISOString();
  const quantity = input.quantity ?? 1;
  const unitPrice = input.tariff.priceMinor;
  const amount = Math.round(unitPrice * quantity);
  const invoiceId = newId();
  const chargeId = newId();

  const invoice: InvoiceRow = {
    id: invoiceId,
    invoiceNumber: await nextNumber('INV'),
    patientId: input.patient.id,
    householdId: input.householdId ?? input.patient.householdId ?? null,
    encounterId: input.encounterId ?? null,
    invoiceType: input.invoiceType ?? invoiceTypeForCategory(input.tariff.category),
    status: 'unpaid',
    totalMinor: amount,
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
    patientId: input.patient.id,
    householdId: invoice.householdId,
    chargeType: chargeTypeForCategory(input.tariff.category),
    tariffId: input.tariff.tariffId,
    description: input.description?.trim() || input.tariff.name,
    referenceId: input.referenceId ?? null,
    referenceType: input.referenceType ?? null,
    quantity,
    unitPriceMinor: unitPrice,
    amountMinor: amount,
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

  return { invoice, charge };
}

/** Builds the registration bill for a newly registered patient. */
export async function buildRegistrationInvoiceRows(
  patient: PatientRow,
): Promise<{ invoice: InvoiceRow; charge: ChargeRow } | null> {
  const tariff = await resolveTariff('REG');
  if (!tariff || tariff.priceMinor <= 0) return null;
  return buildTariffInvoiceRows({
    patient,
    tariff,
    householdId: patient.householdId,
    invoiceType: 'mixed',
    description: tariff.name,
  });
}

/**
 * Raises the consultation fee once per encounter when the doctor starts the
 * consultation. Idempotent: resuming/re-opening the visit does not double-charge.
 */
export async function createConsultationCharge(
  encounter: EncounterRow,
): Promise<InvoiceRow | null> {
  const existing = await db.charges
    .filter(
      (charge) =>
        charge.referenceType === 'encounter' &&
        charge.referenceId === encounter.id &&
        charge.chargeType === 'consultation' &&
        charge.status === 'active',
    )
    .first();
  if (existing) return null;

  const patient = await db.patients.get(encounter.patientId);
  if (!patient) return null;

  const tariffCode = encounter.encounterType === 'anc' ? 'CONSULT_ANC' : 'CONSULT';
  const tariff = await resolveTariff(tariffCode);
  if (!tariff || tariff.priceMinor <= 0) return null;

  const { invoice, charge } = await buildTariffInvoiceRows({
    patient,
    tariff,
    householdId: encounter.householdId ?? patient.householdId,
    encounterId: encounter.id,
    invoiceType: 'consultation',
    referenceId: encounter.id,
    referenceType: 'encounter',
    description: tariff.name,
  });
  await localWriteMany([
    { table: 'invoices', row: invoice },
    { table: 'charges', row: charge },
  ]);
  return invoice;
}

/** Cashier/front-desk ad-hoc charge from the tariff catalogue. */
export async function raiseTariffCharge(input: {
  patientId: string;
  tariffCode: string;
  quantity: number;
  billToHousehold: boolean;
  encounterId?: string | null;
}): Promise<InvoiceRow> {
  const userID = useSession.getState().user?.userId;
  if (!userID) throw new Error('Cannot raise a charge without a signed-in user.');
  const roles = useSession.getState().user?.roles ?? [];
  if (!hasAnyRole(roles, ['front_desk', 'nurse', 'doctor', 'cashier', 'admin'])) {
    throw new Error('Your role cannot raise a charge.');
  }
  if (!Number.isFinite(input.quantity) || input.quantity <= 0) {
    throw new Error('Quantity must be at least 1.');
  }

  const patient = await db.patients.get(input.patientId);
  if (!patient) throw new Error('That patient is not on this device.');
  if (input.billToHousehold && !patient.householdId) {
    throw new Error('This patient is not linked to a household.');
  }

  const tariff = await resolveTariff(input.tariffCode);
  if (!tariff) throw new Error('That tariff is not in the local price list.');

  const { invoice, charge } = await buildTariffInvoiceRows({
    patient,
    tariff,
    quantity: input.quantity,
    householdId: input.billToHousehold ? patient.householdId : null,
    encounterId: input.encounterId ?? null,
  });
  await localWriteMany([
    { table: 'invoices', row: invoice },
    { table: 'charges', row: charge },
  ]);
  return invoice;
}

/** Voids an unpaid invoice (and its active lines). Paid invoices need reversal first. */
export async function voidInvoice(invoiceId: string, reason: string): Promise<InvoiceRow> {
  const userID = useSession.getState().user?.userId;
  if (!userID) throw new Error('Cannot void an invoice without a signed-in user.');
  const roles = useSession.getState().user?.roles ?? [];
  if (!hasAnyRole(roles, ['cashier', 'admin'])) {
    throw new Error('Only a cashier or administrator can void an invoice.');
  }
  if (!reason.trim()) throw new Error('A void reason is required.');

  const invoice = await db.invoices.get(invoiceId);
  if (!invoice) throw new Error('That invoice is not on this device.');
  if (invoice.status === 'void') throw new Error('This invoice is already void.');

  const charges = await db.charges.where('invoiceId').equals(invoice.id).toArray();
  const active = charges.filter((charge) => charge.status === 'active');
  let paid = 0;
  for (const charge of active) {
    const allocations = await db.payment_allocations.where('chargeId').equals(charge.id).toArray();
    paid += allocations.reduce((sum, allocation) => sum + allocation.amountMinor, 0);
  }
  if (paid > 0) {
    throw new Error('Reverse the payments on this invoice before voiding it.');
  }

  const now = new Date().toISOString();
  const writes: WriteItem[] = [
    {
      table: 'invoices',
      row: { ...invoice, status: 'void', voidedAt: now, voidReason: reason.trim() } as InvoiceRow,
    },
    ...active.map((charge) => ({
      table: 'charges' as const,
      row: {
        ...charge,
        status: 'void' as const,
        voidedAt: now,
        voidReason: reason.trim(),
      } as ChargeRow,
    })),
  ];

  const prescriptions = await db.prescriptions.toArray();
  for (const rx of prescriptions) {
    if (rx.invoiceId === invoice.id && rx.status === 'pending_payment') {
      writes.push({
        table: 'prescriptions',
        row: { ...rx, status: 'cancelled' } as PrescriptionRow,
      });
    }
  }

  await localWriteMany(writes);
  return { ...invoice, status: 'void', voidedAt: now, voidReason: reason.trim() };
}

/**
 * Reverses a posted payment by appending a compensating negative payment and
 * negative allocations. Original rows are never edited or deleted.
 */
export async function reversePayment(paymentId: string, reason: string): Promise<PaymentRow> {
  const userID = useSession.getState().user?.userId;
  if (!userID) throw new Error('Cannot reverse a payment without a signed-in user.');
  const roles = useSession.getState().user?.roles ?? [];
  if (!hasAnyRole(roles, ['cashier', 'admin'])) {
    throw new Error('Only a cashier or administrator can reverse a payment.');
  }
  if (!reason.trim()) throw new Error('A reversal reason is required.');

  const original = await db.payments.get(paymentId);
  if (!original) throw new Error('That payment is not on this device.');
  if (original.reversalOfPaymentId) {
    throw new Error('A reversal payment cannot itself be reversed.');
  }
  if (original.amountMinor <= 0) throw new Error('This is not a posted payment.');

  const alreadyReversed = await db.payments
    .filter((payment) => payment.reversalOfPaymentId === original.id)
    .first();
  if (alreadyReversed) throw new Error('This payment has already been reversed.');

  const originalAllocations = await db.payment_allocations
    .where('paymentId')
    .equals(original.id)
    .toArray();

  const now = new Date().toISOString();
  const reversal: PaymentRow = {
    id: newId(),
    operationId: newId(),
    receiptNumber: await nextNumber('RCP'),
    payerPatientId: original.payerPatientId,
    householdId: original.householdId,
    amountMinor: -original.amountMinor,
    currencyCode: original.currencyCode,
    paymentMethod: original.paymentMethod,
    paymentReference: original.paymentReference,
    status: 'posted',
    paidAt: now,
    receivedBy: userID,
    reversalOfPaymentId: original.id,
    reversalReason: reason.trim(),
    notes: reason.trim(),
    revision: 1,
    serverRev: 0,
    syncState: 'pending',
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: userID,
    updatedBy: userID,
  };

  const writes: WriteItem[] = [{ table: 'payments', row: reversal }];
  for (const allocation of originalAllocations) {
    writes.push({
      table: 'payment_allocations',
      row: {
        id: newId(),
        paymentId: reversal.id,
        chargeId: allocation.chargeId,
        amountMinor: -allocation.amountMinor,
        allocatedAt: now,
        allocatedBy: userID,
        revision: 1,
        serverRev: 0,
        syncState: 'pending',
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
        createdBy: userID,
        updatedBy: userID,
      } as AllocationRow,
    });
  }

  await localWriteMany(writes);

  // Recompute the status of every affected invoice from its active charges.
  const invoiceIds = new Set<string>();
  for (const allocation of originalAllocations) {
    const charge = await db.charges.get(allocation.chargeId);
    if (charge) invoiceIds.add(charge.invoiceId);
  }
  const statusWrites: WriteItem[] = [];
  for (const invoiceId of invoiceIds) {
    const invoice = await db.invoices.get(invoiceId);
    if (!invoice || invoice.status === 'void') continue;
    const charges = await db.charges.where('invoiceId').equals(invoiceId).toArray();
    const active = charges.filter((charge) => charge.status === 'active');
    let paid = 0;
    for (const charge of active) {
      const allocations = await db.payment_allocations
        .where('chargeId')
        .equals(charge.id)
        .toArray();
      paid += allocations.reduce((sum, allocation) => sum + allocation.amountMinor, 0);
    }
    const total = active.reduce((sum, charge) => sum + charge.amountMinor, 0);
    const status: InvoiceRow['status'] =
      paid >= total && total > 0 ? 'paid' : paid > 0 ? 'partially_paid' : 'unpaid';
    if (status !== invoice.status) {
      statusWrites.push({
        table: 'invoices',
        row: { ...invoice, status } as InvoiceRow,
      });
    }
    if (status !== 'paid') {
      const prescriptions = await db.prescriptions.toArray();
      for (const rx of prescriptions) {
        if (rx.invoiceId === invoice.id && rx.status === 'paid') {
          statusWrites.push({
            table: 'prescriptions',
            row: { ...rx, status: 'pending_payment' } as PrescriptionRow,
          });
        }
      }
    }
  }
  if (statusWrites.length > 0) await localWriteMany(statusWrites);

  return reversal;
}
