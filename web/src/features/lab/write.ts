import { db } from '@/db';
import { localWrite } from '@/db/write';
import { newId, type LabOrderRow, type LabResultRow } from '@/db/types';
import { useSession } from '@/features/auth/session';
import { hasAnyRole } from '@/features/auth/roles';
import { advanceOnEvent } from '@/features/queue/write';

/**
 * The lab bench, client side.
 *
 * A result is a FACT, so it is inserted and never updated: a corrected value is
 * a new row. The order row itself IS updated (status advances), which is why
 * lab_orders is LWW and lab_results is append-only.
 */

/**
 * An order can only be worked while its visit is open.
 *
 * The worklist used to show every historic `ordered` row, including orders from
 * visits closed weeks ago, at the TOP (primary-key order is creation order), so
 * a fresh order sat at the bottom and a result could be entered against an old
 * visit for a different patient. The doctor then saw nothing on the current visit.
 */
async function requireOpenVisit(order: LabOrderRow): Promise<void> {
  const encounter = await db.encounters.get(order.encounterId);
  if (!encounter) throw new Error('The visit for this order is not on this device.');
  if (encounter.status !== 'active' || encounter.workflowStage === 'closed') {
    throw new Error('This visit is closed. A new visit is needed to process this test.');
  }
}

/** Marks a specimen as taken and moves the order to `collected`. */
export async function collectOrder(orderId: string): Promise<void> {
  const userID = useSession.getState().user?.userId;
  if (!userID) throw new Error('Cannot collect a specimen without a signed-in user.');
  const roles = useSession.getState().user?.roles ?? [];
  if (!hasAnyRole(roles, ['lab_scientist', 'nurse', 'admin'])) {
    throw new Error('Your role cannot collect a specimen.');
  }

  const order = await db.lab_orders.get(orderId);
  if (!order) throw new Error('That order is not on this device.');
  await requireOpenVisit(order);

  // The same guard the server applies: a result against a specimen nobody took
  // is a data-entry fiction, so the door closes here too.
  if (order.status !== 'ordered') {
    throw new Error(`This order is already ${order.status}.`);
  }

  const now = new Date().toISOString();

  await localWrite<LabOrderRow>('lab_orders', {
    ...order,
    status: 'collected',
    collectedAt: now,
    collectedBy: userID,
  });
}

export async function recordResult(input: {
  orderId: string;
  parameterName: string;
  valueText: string | null;
  valueNumeric: number | null;
  unit: string | null;
  referenceRange: string | null;
  abnormalFlag: LabResultRow['abnormalFlag'];
}): Promise<LabResultRow> {
  const userID = useSession.getState().user?.userId;
  if (!userID) throw new Error('Cannot record a result without a signed-in user.');
  const roles = useSession.getState().user?.roles ?? [];
  if (!hasAnyRole(roles, ['lab_scientist', 'admin'])) {
    throw new Error('Only laboratory staff can record results.');
  }
  if (!input.parameterName.trim()) throw new Error('A result needs a parameter name.');
  if (input.valueText === null && input.valueNumeric === null) {
    throw new Error('A result needs a value — text or a number.');
  }

  const order = await db.lab_orders.get(input.orderId);
  if (!order) throw new Error('That order is not on this device.');
  await requireOpenVisit(order);
  if (order.status !== 'collected' && order.status !== 'resulted') {
    throw new Error(`Results need a collected specimen; this order is ${order.status}.`);
  }

  const now = new Date().toISOString();

  const row = await localWrite<LabResultRow>('lab_results', {
    id: newId(),
    labOrderId: order.id,
    patientId: order.patientId,
    parameterName: input.parameterName.trim(),
    valueText: input.valueText,
    valueNumeric: input.valueNumeric,
    unit: input.unit,
    referenceRange: input.referenceRange,
    abnormalFlag: input.abnormalFlag,
    resultAt: now,
    resultBy: userID,
    remarks: null,
    revision: 1,
    serverRev: 0,
    syncState: 'pending',
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: userID,
    updatedBy: userID,
  });

  return row;
}

/**
 * Marks a collected order as resulted after all its parameters are entered.
 *
 * Closing on the FIRST parameter made a full blood count impossible to finish:
 * the card vanished into Reported before haemoglobin, WBC and platelets could
 * be added. Completion is now an explicit lab action.
 */
export async function completeOrder(orderId: string): Promise<void> {
  const userID = useSession.getState().user?.userId;
  if (!userID) throw new Error('Cannot complete a result without a signed-in user.');
  const roles = useSession.getState().user?.roles ?? [];
  if (!hasAnyRole(roles, ['lab_scientist', 'admin'])) {
    throw new Error('Only laboratory staff can complete results.');
  }

  const order = await db.lab_orders.get(orderId);
  if (!order) throw new Error('That order is not on this device.');
  await requireOpenVisit(order);
  if (order.status === 'resulted') return;
  if (order.status !== 'collected') {
    throw new Error(`Only a collected specimen can be completed; this order is ${order.status}.`);
  }

  const results = await db.lab_results.where('labOrderId').equals(order.id).count();
  if (results === 0) {
    throw new Error('Enter at least one result value before completing the test.');
  }

  await localWrite<LabOrderRow>('lab_orders', {
    ...order,
    status: 'resulted',
    completedAt: new Date().toISOString(),
  });
  await advanceOnEvent(order.encounterId, 'lab_resulted');
}

/** Cancels an order before a result has been completed. */
export async function cancelOrder(orderId: string): Promise<void> {
  const userID = useSession.getState().user?.userId;
  if (!userID) throw new Error('Cannot cancel an order without a signed-in user.');
  const roles = useSession.getState().user?.roles ?? [];
  if (!hasAnyRole(roles, ['lab_scientist', 'doctor', 'admin'])) {
    throw new Error('Your role cannot cancel a lab order.');
  }

  const order = await db.lab_orders.get(orderId);
  if (!order) throw new Error('That order is not on this device.');
  if (order.status === 'resulted' || order.status === 'cancelled') {
    throw new Error(`This order is already ${order.status}.`);
  }

  await localWrite<LabOrderRow>('lab_orders', {
    ...order,
    status: 'cancelled',
    completedAt: new Date().toISOString(),
  });
}
