import { db } from '@/db';
import { localWrite } from '@/db/write';
import { newId, type EncounterRow, type VitalsRow } from '@/db/types';
import { useSession } from '@/features/auth/session';
import { nextVisitNumber } from '@/features/patients/number';
import { hasAnyRole } from '@/features/auth/roles';
import { createConsultationCharge } from '@/features/billing/charges';

/**
 * The workflow, client side.
 *
 * ═══ THE TRANSITION TABLE IS DUPLICATED HERE ON PURPOSE ═══
 *
 * The server is the authority and will refuse an illegal move. But the queue
 * board has to render *something* while offline, and "no buttons at all" is
 * worse than a copy of the rules. The copy is kept honest by the server's
 * refusal: if it drifts, the user sees an error rather than a silent corruption.
 *
 * Every write goes through `localWrite`, so a visit started with the network
 * down still reaches the server later — and the queue is on every device.
 */

const TRANSITIONS: Record<string, string[]> = {
  registered: ['vitals_done'],
  vitals_done: ['awaiting_doctor'],
  awaiting_doctor: ['in_consultation'],
  in_consultation: [
    'awaiting_lab',
    'awaiting_drug_payment',
    'awaiting_pharmacy',
    'admitted',
    'closed',
  ],
  awaiting_lab: ['awaiting_lab_payment', 'lab_done'],
  awaiting_lab_payment: ['awaiting_lab'],
  lab_done: ['awaiting_doctor'],
  awaiting_drug_payment: ['awaiting_pharmacy'],
  awaiting_pharmacy: ['pharmacy_done'],
  pharmacy_done: ['closed'],
  admitted: ['closed'],
};

const STAGE_ROLES: Record<string, string[]> = {
  vitals_done: ['nurse', 'doctor', 'admin'],
  awaiting_doctor: ['nurse', 'doctor', 'front_desk', 'admin'],
  in_consultation: ['doctor', 'admin'],
  awaiting_lab: ['doctor', 'admin'],
  awaiting_lab_payment: ['nurse', 'doctor', 'cashier', 'admin'],
  lab_done: ['lab_scientist', 'admin'],
  awaiting_drug_payment: ['doctor', 'admin'],
  awaiting_pharmacy: ['cashier', 'admin'],
  pharmacy_done: ['pharmacist', 'admin'],
  admitted: ['doctor', 'nurse', 'admin'],
  closed: ['doctor', 'nurse', 'admin'],
};

export function nextStages(stage: string): string[] {
  return TRANSITIONS[stage] ?? [];
}

/** Mirrors the server's stageRoles map so the UI cannot offer a forbidden move. */
export function canMoveStage(to: string, roles: readonly string[]): boolean {
  const allowed = STAGE_ROLES[to];
  return Boolean(allowed?.some((role) => roles.includes(role)));
}

export type WorkflowEvent =
  | 'lab_ordered'
  | 'prescription_created'
  | 'lab_paid'
  | 'drug_paid'
  | 'lab_resulted'
  | 'dispensed'
  | 'pharmacy_complete'
  | 'referred';

const EVENT_STAGES: Record<WorkflowEvent, string[]> = {
  lab_ordered: ['awaiting_lab'],
  prescription_created: ['awaiting_drug_payment'],
  lab_paid: ['awaiting_lab_payment', 'awaiting_lab'],
  drug_paid: ['awaiting_drug_payment', 'awaiting_pharmacy'],
  lab_resulted: ['lab_done', 'awaiting_doctor'],
  dispensed: ['awaiting_pharmacy', 'pharmacy_done'],
  pharmacy_complete: ['pharmacy_done', 'closed'],
  referred: ['closed'],
};

/**
 * Advances an active visit after a clinical or billing event.
 *
 * These moves are consequences of an already-authorised action (ordering a
 * test, taking payment, dispensing), so they use the transition graph directly
 * rather than the role gate: the lab scientist entering a result is allowed to
 * cause the visit to return to the doctor even though they may not manually
 * move a queue card to `awaiting_doctor`.
 */
export async function advanceOnEvent(encounterId: string, event: WorkflowEvent): Promise<void> {
  if (!encounterId) return;
  const encounter = await db.encounters.get(encounterId);
  if (!encounter || encounter.status !== 'active') return;

  let stage = encounter.workflowStage;
  for (const candidate of EVENT_STAGES[event] ?? []) {
    if (stage === candidate) continue;
    if (nextStages(stage).includes(candidate)) {
      stage = candidate as EncounterRow['workflowStage'];
    }
  }
  if (stage === encounter.workflowStage) return;

  const now = new Date().toISOString();
  await localWrite<EncounterRow>('encounters', {
    ...encounter,
    workflowStage: stage,
    status: stage === 'closed' ? 'closed' : encounter.status,
    closedAt: stage === 'closed' ? now : encounter.closedAt,
  });
}

/** Starts a visit, which puts the patient in the queue. */
export async function startVisit(input: {
  patientId: string;
  householdId: string | null;
  encounterType?: EncounterRow['encounterType'];
  priority?: 0 | 1 | 2;
  chiefComplaint?: string | null;
}): Promise<EncounterRow> {
  const userID = useSession.getState().user?.userId;
  if (!userID) throw new Error('Cannot start a visit without a signed-in user.');
  const roles = useSession.getState().user?.roles ?? [];
  if (!hasAnyRole(roles, ['front_desk', 'nurse', 'doctor', 'admin'])) {
    throw new Error('Your role cannot start a visit.');
  }

  // One open visit per patient. The server enforces this too; catching it here
  // means a double-click does not create a queue entry that the server then
  // rejects, leaving a phantom row on this device for ever.
  const existing = await db.encounters
    .where('patientId')
    .equals(input.patientId)
    .filter((e) => e.status === 'active')
    .first();

  if (existing) {
    throw new Error(`This patient already has an open visit (${existing.visitNumber}).`);
  }

  const now = new Date().toISOString();

  return localWrite<EncounterRow>('encounters', {
    id: newId(),
    visitNumber: await nextVisitNumber(),
    patientId: input.patientId,
    householdId: input.householdId,
    encounterType: input.encounterType ?? 'opd',
    workflowStage: 'registered',
    status: 'active',
    priority: input.priority ?? 0,
    chiefComplaint: input.chiefComplaint ?? null,
    queuedAt: now,
    startedAt: null,
    closedAt: null,
    attendingDoctorId: null,
    attendingNurseId: null,
    notes: null,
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

/** Records an observation and moves a `registered` visit to `vitals_done`. */
export async function recordVitals(input: {
  patientId: string;
  encounterId: string | null;
  admissionId?: string | null;
  bpSystolic: number | null;
  bpDiastolic: number | null;
  temperatureC: number | null;
  pulseRate: number | null;
  respiratoryRate: number | null;
  heightCm: number | null;
  weightKg: number | null;
  spo2: number | null;
  painScore?: number | null;
  notes?: string | null;
}): Promise<VitalsRow> {
  const userID = useSession.getState().user?.userId;
  if (!userID) throw new Error('Cannot record vitals without a signed-in user.');
  const roles = useSession.getState().user?.roles ?? [];
  if (!hasAnyRole(roles, ['nurse', 'doctor', 'admin'])) {
    throw new Error('Your role cannot record vitals.');
  }

  const now = new Date().toISOString();

  const bmi =
    input.heightCm && input.weightKg && input.heightCm > 0
      ? input.weightKg / (input.heightCm / 100) ** 2
      : null;

  const row = await localWrite<VitalsRow>('vitals', {
    id: newId(),
    patientId: input.patientId,
    encounterId: input.encounterId,
    admissionId: input.admissionId ?? null,
    recordedAt: now,
    bpSystolic: input.bpSystolic,
    bpDiastolic: input.bpDiastolic,
    temperatureC: input.temperatureC,
    pulseRate: input.pulseRate,
    respiratoryRate: input.respiratoryRate,
    heightCm: input.heightCm,
    weightKg: input.weightKg,
    spo2: input.spo2,
    bmi: bmi === null ? null : Math.round(bmi * 10) / 10,
    painScore: input.painScore ?? null,
    notes: input.notes?.trim() || null,
    recordedBy: userID,
    revision: 1,
    serverRev: 0,
    syncState: 'pending',
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: userID,
    updatedBy: userID,
  });

  if (input.encounterId) {
    const encounter = await db.encounters.get(input.encounterId);
    if (encounter && encounter.workflowStage === 'registered') {
      await moveStage(input.encounterId, 'vitals_done');
    }
  }

  return row;
}

/** Moves a visit to a new stage. The server re-checks the move. */
export async function moveStage(encounterId: string, to: string): Promise<void> {
  const encounter = await db.encounters.get(encounterId);
  if (!encounter) throw new Error('That visit is not on this device.');

  if (!nextStages(encounter.workflowStage).includes(to)) {
    throw new Error(
      `A visit cannot move from ${encounter.workflowStage.replaceAll('_', ' ')} to ${to.replaceAll('_', ' ')}.`,
    );
  }

  const roles = useSession.getState().user?.roles ?? [];
  if (!canMoveStage(to, roles)) {
    throw new Error(`Your role cannot move a visit to ${to.replaceAll('_', ' ')}.`);
  }

  const now = new Date().toISOString();
  const updated: EncounterRow = {
    ...encounter,
    workflowStage: to as EncounterRow['workflowStage'],
    status: to === 'closed' ? 'closed' : encounter.status,
    startedAt: to === 'in_consultation' ? now : encounter.startedAt,
    closedAt: to === 'closed' ? now : encounter.closedAt,
  };
  await localWrite<EncounterRow>('encounters', updated);
  if (to === 'in_consultation') {
    await createConsultationCharge(updated);
  }
}
