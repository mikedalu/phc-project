import { db } from '@/db';
import { localWriteMany, type WriteItem } from '@/db/write';
import {
  newId,
  type AllocationRow,
  type InvoiceRow,
  type PaymentRow,
  type PrescriptionRow,
} from '@/db/types';
import { useSession } from '@/features/auth/session';
import { hasAnyRole } from '@/features/auth/roles';
import { nextNumber } from '@/features/patients/number';
import { advanceOnEvent } from '@/features/queue/write';

/**
 * The cashier's writes.
 *
 * ═══ THE IDEMPOTENCY KEY IS GENERATED HERE ═══
 *
 * `operationId` is created ONCE, when the cashier presses Pay, and is stored on
 * the payment row. Every retry of that outbox entry carries the same value, so
 * the server's unique constraint turns a replayed batch into a duplicate instead
 * of a second charge. Generating it at push time would defeat the whole point.
 */

/** What is still owed on one invoice, derived from charges minus allocations. */
export async function invoiceBalance(invoiceId: string): Promise<number> {
  const charges = await db.charges.where('invoiceId').equals(invoiceId).toArray();
  const active = charges.filter((c) => c.status === 'active');

  let paid = 0;
  for (const charge of active) {
    const allocations = await db.payment_allocations.where('chargeId').equals(charge.id).toArray();
    paid += allocations.reduce((sum, a) => sum + a.amountMinor, 0);
  }

  const total = active.reduce((sum, c) => sum + c.amountMinor, 0);
  return total - paid;
}

export interface TakePaymentInput {
  invoiceId: string;
  amountMinor: number;
  method: PaymentRow['paymentMethod'];
  reference?: string | null;
}

/**
 * Records a payment and allocates it across the invoice's outstanding charges.
 *
 * The allocation loop mirrors the server's: oldest-first, never more than a
 * charge is still owed. Doing it locally means the balance is right OFFLINE,
 * which is the state the cashier is actually in half the time.
 */
export async function takePayment(input: TakePaymentInput): Promise<PaymentRow> {
  const userID = useSession.getState().user?.userId;
  if (!userID) throw new Error('Cannot take a payment without a signed-in user.');
  const roles = useSession.getState().user?.roles ?? [];
  if (!hasAnyRole(roles, ['cashier', 'admin'])) {
    throw new Error('Only a cashier or administrator can take a payment.');
  }
  if (input.amountMinor <= 0) throw new Error('A payment must be more than zero.');

  const invoice = await db.invoices.get(input.invoiceId);
  if (!invoice) throw new Error('That invoice is not on this device.');
  if (invoice.status === 'void') throw new Error('This invoice has been voided.');

  const outstanding = await invoiceBalance(invoice.id);
  if (input.amountMinor > outstanding) {
    throw new Error(`That is more than the outstanding balance of ${formatMoney(outstanding)}.`);
  }

  const now = new Date().toISOString();
  const operationId = newId();

  const payment: PaymentRow = {
    id: newId(),
    operationId,
    receiptNumber: await nextNumber('RCP'),
    payerPatientId: invoice.patientId,
    householdId: invoice.householdId,
    amountMinor: input.amountMinor,
    currencyCode: 'NGN',
    paymentMethod: input.method,
    paymentReference: input.reference ?? null,
    status: 'posted',
    paidAt: now,
    receivedBy: userID,
    reversalOfPaymentId: null,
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

  const charges = (await db.charges.where('invoiceId').equals(invoice.id).toArray())
    .filter((c) => c.status === 'active')
    .sort((a, b) => a.postedAt.localeCompare(b.postedAt));

  const allocations: AllocationRow[] = [];
  let remaining = input.amountMinor;

  for (const charge of charges) {
    if (remaining <= 0) break;

    const already = await db.payment_allocations.where('chargeId').equals(charge.id).toArray();
    const settled = already.reduce((sum, a) => sum + a.amountMinor, 0);
    const due = charge.amountMinor - settled;
    if (due <= 0) continue;

    const amount = Math.min(due, remaining);
    allocations.push({
      id: newId(),
      paymentId: payment.id,
      chargeId: charge.id,
      amountMinor: amount,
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
    });
    remaining -= amount;
  }

  // One transaction: money and what it settled must never be separated.
  await localWriteMany([
    { table: 'payments', row: payment },
    ...allocations.map((a) => ({
      table: 'payment_allocations' as const,
      row: a,
    })),
  ]);

  // The status label is derived, but storing it keeps list rendering cheap and
  // matches the server's own denormalisation of the label (not the balance).
  //
  // A settled invoice RELEASES the prescriptions billed on it. This is the local
  // twin of the server's `MarkPrescriptionsPaidForInvoice`: without it a
  // prescription created on this device stays `pending_payment` for ever, so the
  // pharmacy queue never offers it for dispensing — the payment has synced, but
  // the work it was supposed to unblock silently has not changed. Written in the
  // same `localWriteMany` as the invoice label so the bill and what it releases
  // can never disagree.
  const after = outstanding - input.amountMinor;
  const status: InvoiceRow['status'] = after <= 0 ? 'paid' : 'partially_paid';

  const followUps: WriteItem[] = [];

  if (status === 'paid') {
    // Scanned in memory: `prescriptions` has no invoiceId index. The pharmacy
    // screen already loads the whole (small) prescription table the same way.
    //
    // Enqueued BEFORE the invoice on purpose. The server also releases the
    // invoice's prescriptions when it applies the 'paid' invoice, but by then
    // these rows are already paid here, so that release is a clean no-op rather
    // than a second write that races our own outbox entry.
    const prescriptions = await db.prescriptions.toArray();
    for (const rx of prescriptions) {
      if (rx.invoiceId === invoice.id && rx.status === 'pending_payment') {
        const released: PrescriptionRow = { ...rx, status: 'paid' };
        followUps.push({ table: 'prescriptions', row: released });
      }
    }
  }

  if (status !== invoice.status) {
    const settled: InvoiceRow = { ...invoice, status };
    followUps.push({ table: 'invoices', row: settled });
  }

  if (followUps.length > 0) {
    await localWriteMany(followUps);
  }

  if (status === 'paid' && invoice.encounterId) {
    const releasedPrescription = followUps.some((item) => item.table === 'prescriptions');
    if (releasedPrescription) {
      await advanceOnEvent(invoice.encounterId, 'drug_paid');
    } else {
      const labOrders = await db.lab_orders.toArray();
      if (labOrders.some((order) => order.invoiceId === invoice.id)) {
        await advanceOnEvent(invoice.encounterId, 'lab_paid');
      }
    }
  }

  return payment;
}

export function formatMoney(minor: number): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  return `${sign}₦${Math.floor(abs / 100).toLocaleString()}.${String(abs % 100).padStart(2, '0')}`;
}
