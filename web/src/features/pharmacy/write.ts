import { db } from '@/db';
import { localWriteMany, type WriteItem } from '@/db/write';
import {
  newId,
  type ChargeRow,
  type DispenseItemRow,
  type DispenseRow,
  type InvoiceRow,
  type PrescriptionRow,
} from '@/db/types';
import { useSession } from '@/features/auth/session';
import { hasAnyRole } from '@/features/auth/roles';
import { advanceOnEvent } from '@/features/queue/write';

/**
 * The pharmacy counter.
 *
 * Dispensing is a FACT that stock moved, so it appends a dispense header and a
 * per-item quantity row, then updates the prescription status. The paid-only
 * guard is the same one the server enforces, applied locally so a pharmacist
 * working offline cannot hand over drugs the patient has not paid for.
 */
export async function dispensePrescription(
  prescriptionId: string,
  quantities?: Record<string, number>,
): Promise<DispenseRow> {
  const userID = useSession.getState().user?.userId;
  if (!userID) throw new Error('Cannot dispense without a signed-in user.');
  const roles = useSession.getState().user?.roles ?? [];
  if (!hasAnyRole(roles, ['pharmacist', 'admin'])) {
    throw new Error('Only a pharmacist can dispense.');
  }

  const rx = await db.prescriptions.get(prescriptionId);
  if (!rx) throw new Error('That prescription is not on this device.');

  if (rx.status === 'dispensed') throw new Error('This prescription has already been dispensed.');
  if (rx.status === 'cancelled') throw new Error('This prescription has been cancelled.');
  if (rx.status === 'pending_payment') {
    throw new Error('This prescription has not been paid for. Take payment at the cashier first.');
  }
  if (rx.status !== 'paid' && rx.status !== 'partially_dispensed') {
    throw new Error(`This prescription is ${String(rx.status).replaceAll('_', ' ')}.`);
  }

  const items = await db.prescription_items.where('prescriptionId').equals(rx.id).toArray();
  const itemIds = items.map((item) => item.id);
  const existing =
    itemIds.length > 0
      ? await db.dispense_items.where('prescriptionItemId').anyOf(itemIds).toArray()
      : [];

  const dispensedByItem = new Map<string, number>();
  for (const row of existing) {
    dispensedByItem.set(
      row.prescriptionItemId,
      (dispensedByItem.get(row.prescriptionItemId) ?? 0) + row.quantity,
    );
  }

  const now = new Date().toISOString();
  const dispenseId = newId();
  const dispenseItems: DispenseItemRow[] = [];

  for (const item of items) {
    const prescribed = Number(item.quantityPrescribed);
    const already = dispensedByItem.get(item.id) ?? 0;
    const remaining = Math.max(0, prescribed - already);
    if (remaining <= 0) continue;

    const requested = quantities?.[item.id] ?? remaining;
    if (!Number.isFinite(requested) || requested < 0) {
      throw new Error(`Quantity for ${item.drugName} must be zero or more.`);
    }
    if (requested > remaining + 1e-9) {
      throw new Error(`${item.drugName}: only ${remaining} remaining to dispense.`);
    }
    if (requested <= 0) continue;

    dispenseItems.push({
      id: newId(),
      dispenseId,
      prescriptionItemId: item.id,
      quantity: requested,
      revision: 1,
      serverRev: 0,
      syncState: 'pending',
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
      createdBy: userID,
      updatedBy: userID,
    });

    dispensedByItem.set(item.id, already + requested);
  }

  if (items.length > 0 && dispenseItems.length === 0) {
    throw new Error('Enter at least one quantity to dispense.');
  }

  const allDispensed =
    items.length === 0 ||
    items.every(
      (item) => (dispensedByItem.get(item.id) ?? 0) + 1e-9 >= Number(item.quantityPrescribed),
    );
  const nextStatus: PrescriptionRow['status'] = allDispensed ? 'dispensed' : 'partially_dispensed';

  const dispense: DispenseRow = {
    id: dispenseId,
    prescriptionId: rx.id,
    patientId: rx.patientId,
    dispensedAt: now,
    dispensedBy: userID,
    notes: allDispensed ? null : 'Partial dispense',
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
    { table: 'dispenses', row: dispense },
    ...dispenseItems.map((row) => ({ table: 'dispense_items' as const, row })),
    { table: 'prescriptions', row: { ...rx, status: nextStatus } as PrescriptionRow },
  ];

  // Dependency order: dispense header -> item quantities -> prescription status.
  await localWriteMany(writes);

  if (allDispensed) {
    await advanceOnEvent(rx.encounterId, 'dispensed');
    const siblings = await db.prescriptions.where('encounterId').equals(rx.encounterId).toArray();
    const stillOpen = siblings.some(
      (other) =>
        other.id !== rx.id &&
        ['pending_payment', 'paid', 'partially_dispensed'].includes(other.status),
    );
    if (!stillOpen) {
      await advanceOnEvent(rx.encounterId, 'pharmacy_complete');
    }
  }

  return dispense;
}

/**
 * Cancels a prescription (including any remaining quantity after a partial
 * dispense). When the linked bill is still unpaid and has no allocations, its
 * invoice and active lines are voided in the same local transaction.
 */
export async function cancelPrescription(prescriptionId: string, reason: string): Promise<void> {
  const userID = useSession.getState().user?.userId;
  if (!userID) throw new Error('Cannot cancel a prescription without a signed-in user.');
  const roles = useSession.getState().user?.roles ?? [];
  if (!hasAnyRole(roles, ['pharmacist', 'doctor', 'admin'])) {
    throw new Error('Your role cannot cancel a prescription.');
  }
  if (!reason.trim()) throw new Error('A cancellation reason is required.');

  const rx = await db.prescriptions.get(prescriptionId);
  if (!rx) throw new Error('That prescription is not on this device.');
  if (rx.status === 'cancelled') throw new Error('This prescription is already cancelled.');
  if (rx.status === 'dispensed') {
    throw new Error('This prescription has already been dispensed.');
  }

  const now = new Date().toISOString();
  const writes: WriteItem[] = [
    {
      table: 'prescriptions',
      row: { ...rx, status: 'cancelled' } as PrescriptionRow,
    },
  ];

  if (rx.invoiceId) {
    const invoice = await db.invoices.get(rx.invoiceId);
    if (invoice && invoice.status !== 'void') {
      const charges = await db.charges.where('invoiceId').equals(invoice.id).toArray();
      const active = charges.filter((charge) => charge.status === 'active');
      let paid = 0;
      for (const charge of active) {
        const allocations = await db.payment_allocations
          .where('chargeId')
          .equals(charge.id)
          .toArray();
        paid += allocations.reduce((sum, allocation) => sum + allocation.amountMinor, 0);
      }
      if (paid <= 0) {
        writes.push({
          table: 'invoices',
          row: {
            ...invoice,
            status: 'void',
            voidedAt: now,
            voidReason: reason.trim(),
          } as InvoiceRow,
        });
        for (const charge of active) {
          writes.push({
            table: 'charges',
            row: {
              ...charge,
              status: 'void',
              voidedAt: now,
              voidReason: reason.trim(),
            } as ChargeRow,
          });
        }
      }
    }
  }

  await localWriteMany(writes);

  const siblings = await db.prescriptions.where('encounterId').equals(rx.encounterId).toArray();
  const stillOpen = siblings.some(
    (other) =>
      other.id !== rx.id &&
      ['pending_payment', 'paid', 'partially_dispensed'].includes(other.status),
  );
  if (!stillOpen) {
    await advanceOnEvent(rx.encounterId, 'pharmacy_complete');
  }
}

/** True when the prescription's invoice has been settled locally. */
export async function isPaid(rx: PrescriptionRow): Promise<boolean> {
  if (!rx.invoiceId) return true; // nothing to pay
  const invoice = await db.invoices.get(rx.invoiceId);
  return invoice ? invoice.status === 'paid' : false;
}
