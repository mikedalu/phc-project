import { useEffect, useRef, useState } from 'react';
import { createRoute, Link, useNavigate } from '@tanstack/react-router';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowLeft } from 'lucide-react';
import { Route as rootRoute } from '@/routes/__root';
import { db } from '@/db';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { localWrite } from '@/db/write';
import { startVisit } from '@/features/queue/write';
import { useSession } from '@/features/auth/session';
import { hasAnyRole } from '@/features/auth/roles';
import {
  DEFAULT_VISIT_START,
  ENCOUNTER_TYPE_LABELS,
  VisitStartFields,
  type VisitStartValues,
} from '@/components/VisitStartFields';
import { toast } from 'sonner';
import { useLiveQuery as useVitalsQuery } from 'dexie-react-hooks';
import { humanError } from '@/lib/errors';
import QRCode from 'qrcode';
import {
  ensureReferralToken,
  referralDisplayStatus,
  revokeReferralLocal,
} from '@/features/referrals/write';
import { referralShareIsLocal, referralShareUrl } from '@/features/referrals/url';
import { referralQrOptions } from '@/features/referrals/qr';
import type { PatientRow, ReferralRow } from '@/db/types';
import { formatMoney } from '@/features/billing/write';

/**
 * Patient profile.
 *
 * Local-first like the list: the record is on the device, so the screen renders
 * with no network. The longitudinal history below is assembled from the local
 * replica: visits and diagnoses, vitals, labs, medications, admissions,
 * referrals and invoices.
 */
export const Route = createRoute({
  getParentRoute: () => rootRoute,
  path: '/patients/$id',
  component: PatientProfilePage,
});

function PatientProfilePage() {
  const { id } = Route.useParams();
  const navigate = useNavigate();
  const roles = useSession((s) => s.user?.roles ?? []);
  const canStartVisit = hasAnyRole(roles, ['front_desk', 'nurse', 'doctor', 'admin']);
  const canOpenQueue = hasAnyRole(roles, ['front_desk', 'nurse', 'doctor', 'admin']);
  const canOpenConsultation = hasAnyRole(roles, ['doctor', 'nurse', 'admin']);
  const [starting, setStarting] = useState(false);
  const [visitStart, setVisitStart] = useState<VisitStartValues>(DEFAULT_VISIT_START);

  const onStartVisit = async () => {
    if (!patient) return;
    setStarting(true);
    try {
      await startVisit({
        patientId: patient.id,
        householdId: patient.householdId,
        encounterType: visitStart.encounterType,
        priority: visitStart.priority,
        chiefComplaint: visitStart.chiefComplaint.trim() || null,
      });
      await navigate({ to: '/queue' });
    } catch (error) {
      toast.error(humanError(error, 'Could not start the visit.'));
      setStarting(false);
    }
  };

  const patient = useLiveQuery(() => db.patients.get(id), [id]);
  const activeEncounter = useLiveQuery(
    async () =>
      (await db.encounters
        .where('patientId')
        .equals(id)
        .filter((encounter) => encounter.status === 'active')
        .first()) ?? null,
    [id],
    null,
  );
  const household = useLiveQuery(
    () => (patient?.householdId ? db.households.get(patient.householdId) : undefined),
    [patient?.householdId],
  );
  const households = useLiveQuery(
    () => db.households.orderBy('familyName').toArray(),
    [],
    [],
  );
  const canManageHousehold = hasAnyRole(roles, ['front_desk', 'admin']);

  const changeHousehold = async (nextHouseholdId: string) => {
    if (!patient) return;
    try {
      await localWrite<PatientRow>('patients', {
        ...patient,
        householdId: nextHouseholdId || null,
      });
      toast.success(
        nextHouseholdId
          ? 'Patient linked to household.'
          : 'Patient removed from the household.',
      );
    } catch (error) {
      toast.error(humanError(error, 'Could not update the household.'));
    }
  };

  if (patient === undefined) {
    return <p className="text-sm text-text-muted">Loading…</p>;
  }
  if (patient === null) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-text">No patient with that id on this device.</p>
        <Link to="/patients" className="text-sm text-primary hover:underline">
          Back to patients
        </Link>
      </div>
    );
  }

  const rows: Array<[string, string]> = [
    ['Patient number', patient.patientNumber],
    ['Sex', patient.gender],
    ['Date of birth', patient.dateOfBirth ?? '—'],
    ['Age', `${patient.ageYears ?? '—'} years / ${patient.ageMonths ?? '—'} months`],
    ['Phone', patient.phone ?? '—'],
    ['Alt. phone', patient.altPhone ?? '—'],
    ['Address', patient.address ?? '—'],
    ['Landmark', patient.addressLandmark ?? '—'],
    ['Tribe', patient.tribe ?? '—'],
    ['Occupation', patient.occupation ?? '—'],
    ['Marital status', patient.maritalStatus ?? '—'],
    ['Blood group', patient.bloodGroup ?? '—'],
    ['Genotype', patient.genotype ?? '—'],
    ['Allergies', patient.allergies ?? '—'],
    ['Registered', patient.registrationDate],
  ];

  return (
    <div className="space-y-6">
      <Link
        to="/patients"
        className="inline-flex items-center gap-1.5 text-sm text-text-muted hover:text-text"
      >
        <ArrowLeft aria-hidden="true" className="size-3.5" />
        Patients
      </Link>

      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-text">
            {patient.firstName} {patient.surname}
          </h1>
          <p className="mt-1 font-mono text-sm text-text-muted">{patient.patientNumber}</p>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={
              patient.syncState === 'synced'
                ? 'rounded-xs bg-success-soft px-2 py-0.5 text-xs font-medium text-success-fg'
                : 'rounded-xs bg-primary-soft px-2 py-0.5 text-xs font-medium text-primary-fg'
            }
          >
            {patient.syncState === 'synced' ? 'Synced to server' : 'Saved on this device'}
          </span>
        </div>
      </header>

      <section className="overflow-hidden rounded-lg border border-border/80 bg-surface shadow-card">
        <dl className="divide-y divide-border">
          {rows.map(([label, value]) => (
            <div
              key={label}
              className="grid grid-cols-1 gap-1 px-4 py-2.5 sm:grid-cols-[11rem_1fr] sm:gap-4"
            >
              <dt className="text-sm text-text-muted">{label}</dt>
              <dd className="text-sm text-text">{value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="rounded-lg border border-border/80 bg-surface shadow-card p-4">
        <h2 className="text-sm font-medium text-text">Household</h2>
        {household ? (
          <p className="mt-1 text-sm text-text-subtle">
            <Link
              to="/households/$id"
              params={{ id: household.id }}
              className="font-medium text-primary hover:underline"
            >
              {household.familyName} family
            </Link>{' '}
            · <span className="font-mono text-xs">{household.familyNumber}</span>
            {household.headPatientId === patient.id ? ' · Head of household' : ''}
          </p>
        ) : (
          <p className="mt-1 text-sm text-text-muted">
            Not linked to a household.{' '}
            {canManageHousehold
              ? 'Choose a household below to link this patient.'
              : 'A front-desk user can link this patient to a family.'}
          </p>
        )}

        {canManageHousehold ? (
          <FormField label="Assign to household" className="mt-3 max-w-md">
            {(field) => (
              <select
                id={field.id}
                value={patient.householdId ?? ''}
                onChange={(event) => void changeHousehold(event.target.value)}
                className="h-9 w-full rounded-md border border-border-strong bg-surface shadow-xs px-3 text-md text-text"
              >
                <option value="">Not in a household (independent patient)</option>
                {households.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.familyName} · {option.familyNumber}
                  </option>
                ))}
              </select>
            )}
          </FormField>
        ) : null}
      </section>

      {activeEncounter ? (
        <section className="rounded-md border border-spring-200 bg-spring-50/40 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-spring-800">
                Active visit
              </p>
              <p className="mt-1 font-mono text-sm text-text">{activeEncounter.visitNumber}</p>
              <p className="mt-1 text-sm text-text-subtle">
                {ENCOUNTER_TYPE_LABELS[activeEncounter.encounterType]} ·{' '}
                {activeEncounter.workflowStage.replaceAll('_', ' ')}
                {activeEncounter.priority === 2
                  ? ' · Emergency'
                  : activeEncounter.priority === 1
                    ? ' · Urgent'
                    : ''}
              </p>
              {activeEncounter.chiefComplaint ? (
                <p className="mt-1 text-sm text-text">
                  Chief complaint: {activeEncounter.chiefComplaint}
                </p>
              ) : null}
            </div>
            <div className="flex flex-wrap gap-2">
              {canOpenQueue ? (
                <Button onClick={() => void navigate({ to: '/queue' })}>Open queue</Button>
              ) : null}
              {canOpenConsultation && activeEncounter.workflowStage === 'in_consultation' ? (
                <Button
                  variant="secondary"
                  onClick={() =>
                    void navigate({
                      to: '/consultations/$encounterId',
                      params: { encounterId: activeEncounter.id },
                    })
                  }
                >
                  Resume consultation
                </Button>
              ) : null}
            </div>
          </div>
        </section>
      ) : canStartVisit ? (
        <section className="rounded-lg border border-border/80 bg-surface shadow-card p-4">
          <h2 className="text-sm font-medium text-text">Start a visit</h2>
          <p className="mt-1 text-sm text-text-muted">
            Add this patient to the triage queue with an encounter type, priority and chief
            complaint.
          </p>
          <div className="mt-3">
            <VisitStartFields value={visitStart} onChange={setVisitStart} disabled={starting} />
          </div>
          <div className="mt-3">
            <Button onClick={() => void onStartVisit()} disabled={starting}>
              Start visit
            </Button>
          </div>
        </section>
      ) : null}

      <VisitHistory patientId={patient.id} />
      <VitalsTrend patientId={patient.id} />
      <LabHistory patientId={patient.id} />
      <MedicationHistory patientId={patient.id} />
      <BillingHistory patientId={patient.id} />
      <AdmissionHistory patientId={patient.id} />
      <ReferralHistory patientId={patient.id} />
    </div>
  );
}

/**
 * The vitals trend.
 *
 * A single reading is a number; five readings are a chart, and the chart is what
 * a doctor actually reads. Rows are newest first, and every row is a separate
 * observation — vitals are append-only, so nothing here was ever overwritten.
 */
function VitalsTrend({ patientId }: { patientId: string }) {
  const readings = useVitalsQuery(
    () => db.vitals.where('patientId').equals(patientId).toArray(),
    [patientId],
    [],
  );

  const sorted = [...readings]
    .sort((a, b) => b.recordedAt.localeCompare(a.recordedAt))
    .slice(0, 10);

  return (
    <section className="rounded-lg border border-border/80 bg-surface shadow-card">
      <div className="flex items-center justify-between border-b border-border bg-surface-sunken px-4 py-2">
        <h2 className="text-sm font-medium text-text">Vitals</h2>
        <span className="text-xs text-text-muted">
          {readings.length} reading{readings.length === 1 ? '' : 's'}
        </span>
      </div>

      {sorted.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-text-muted">
          No readings yet. Record them from the queue.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <caption className="sr-only">Recent vitals for this patient</caption>
            <thead>
              <tr className="border-b border-border text-xs uppercase tracking-wide text-text-muted">
                <th scope="col" className="px-3 py-2">
                  When
                </th>
                <th scope="col" className="px-3 py-2">
                  BP
                </th>
                <th scope="col" className="px-3 py-2">
                  Temp
                </th>
                <th scope="col" className="px-3 py-2">
                  Pulse
                </th>
                <th scope="col" className="px-3 py-2">
                  Resp
                </th>
                <th scope="col" className="px-3 py-2">
                  SpO₂
                </th>
                <th scope="col" className="px-3 py-2">
                  Weight
                </th>
                <th scope="col" className="px-3 py-2">
                  BMI
                </th>
                <th scope="col" className="px-3 py-2">
                  State
                </th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((v) => (
                <tr key={v.id} className="border-b border-border last:border-b-0">
                  <td className="px-3 py-2 text-xs text-text-muted">
                    {new Date(v.recordedAt).toLocaleString()}
                  </td>
                  <td className="px-3 py-2 tnum">
                    {v.bpSystolic ?? '—'}/{v.bpDiastolic ?? '—'}
                  </td>
                  <td className="px-3 py-2 tnum">{v.temperatureC ?? '—'}</td>
                  <td className="px-3 py-2 tnum">{v.pulseRate ?? '—'}</td>
                  <td className="px-3 py-2 tnum">{v.respiratoryRate ?? '—'}</td>
                  <td className="px-3 py-2 tnum">{v.spo2 ?? '—'}</td>
                  <td className="px-3 py-2 tnum">{v.weightKg ?? '—'}</td>
                  <td className="px-3 py-2 tnum">{v.bmi ?? '—'}</td>
                  <td className="px-3 py-2">
                    <span
                      className={
                        v.syncState === 'synced'
                          ? 'rounded-xs bg-success-soft px-1.5 py-0.5 text-xs text-success-fg'
                          : 'rounded-xs bg-primary-soft px-1.5 py-0.5 text-xs text-primary-fg'
                      }
                    >
                      {v.syncState}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** Recent lab orders and their recorded parameters for this patient. */
function LabHistory({ patientId }: { patientId: string }) {
  const orders = useVitalsQuery(
    () => db.lab_orders.where('patientId').equals(patientId).toArray(),
    [patientId],
    [],
  );
  const results = useVitalsQuery(
    () => db.lab_results.where('patientId').equals(patientId).toArray(),
    [patientId],
    [],
  );

  const sorted = [...orders].sort((a, b) => b.orderedAt.localeCompare(a.orderedAt)).slice(0, 10);

  return (
    <section className="rounded-lg border border-border/80 bg-surface shadow-card">
      <div className="flex items-center justify-between border-b border-border bg-surface-sunken px-4 py-2">
        <h2 className="text-sm font-medium text-text">Laboratory</h2>
        <span className="text-xs text-text-muted">
          {orders.length} order{orders.length === 1 ? '' : 's'}
        </span>
      </div>

      {sorted.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-text-muted">No lab orders yet.</p>
      ) : (
        <ul className="divide-y divide-border">
          {sorted.map((order) => {
            const orderResults = results.filter((result) => result.labOrderId === order.id);
            return (
              <li key={order.id} className="px-4 py-2.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <p className="text-sm text-text">{order.testName}</p>
                    <p className="font-mono text-xs text-text-muted">
                      {order.orderNumber} · {new Date(order.orderedAt).toLocaleDateString()}
                    </p>
                  </div>
                  <span className="rounded-xs bg-surface-sunken px-1.5 py-0.5 text-xs text-text-muted">
                    {order.status}
                  </span>
                </div>
                {orderResults.length > 0 ? (
                  <ul className="mt-1 space-y-0.5">
                    {orderResults.map((result) => (
                      <li key={result.id} className="text-xs text-text-subtle">
                        {result.parameterName}: {result.valueText ?? result.valueNumeric ?? '—'}
                        {result.unit ? ` ${result.unit}` : ''}
                        {result.referenceRange ? ` (ref ${result.referenceRange})` : ''}
                        {result.abnormalFlag
                          ? ` · ${result.abnormalFlag.replaceAll('_', ' ')}`
                          : ''}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Prescription and pharmacy history for this patient. */
function MedicationHistory({ patientId }: { patientId: string }) {
  const prescriptions = useVitalsQuery(
    () => db.prescriptions.where('patientId').equals(patientId).toArray(),
    [patientId],
    [],
  );
  const items = useVitalsQuery(() => db.prescription_items.toArray(), [], []);
  const dispenseItems = useVitalsQuery(() => db.dispense_items.toArray(), [], []);
  const dispenses = useVitalsQuery(
    () => db.dispenses.where('patientId').equals(patientId).toArray(),
    [patientId],
    [],
  );

  const sorted = [...prescriptions]
    .sort((a, b) => b.prescribedAt.localeCompare(a.prescribedAt))
    .slice(0, 10);

  return (
    <section className="rounded-lg border border-border/80 bg-surface shadow-card">
      <div className="flex items-center justify-between border-b border-border bg-surface-sunken px-4 py-2">
        <h2 className="text-sm font-medium text-text">Medications</h2>
        <span className="text-xs text-text-muted">
          {prescriptions.length} prescription{prescriptions.length === 1 ? '' : 's'}
        </span>
      </div>

      {sorted.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-text-muted">No prescriptions yet.</p>
      ) : (
        <ul className="divide-y divide-border">
          {sorted.map((rx) => {
            const rxItems = items.filter((item) => item.prescriptionId === rx.id);
            const rxDispenses = dispenses.filter((dispense) => dispense.prescriptionId === rx.id);
            const latestDispense = rxDispenses.reduce<(typeof rxDispenses)[number] | undefined>(
              (latest, item) => (!latest || item.dispensedAt > latest.dispensedAt ? item : latest),
              undefined,
            );
            return (
              <li key={rx.id} className="px-4 py-2.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <p className="font-mono text-xs text-text-muted">
                      {rx.prescriptionNumber} · {rx.prescriptionType} ·{' '}
                      {new Date(rx.prescribedAt).toLocaleDateString()}
                    </p>
                  </div>
                  <span className="rounded-xs bg-surface-sunken px-1.5 py-0.5 text-xs text-text-muted">
                    {rx.status.replaceAll('_', ' ')}
                  </span>
                </div>
                <ul className="mt-1 space-y-0.5">
                  {rxItems.map((item) => {
                    const handed = dispenseItems
                      .filter((row) => row.prescriptionItemId === item.id)
                      .reduce((sum, row) => sum + row.quantity, 0);
                    return (
                      <li key={item.id} className="text-xs text-text-subtle">
                        {item.drugName} · {item.dose} · {item.frequency} ·{' '}
                        {handed > 0
                          ? `${handed} of ${item.quantityPrescribed} dispensed`
                          : `${item.quantityPrescribed} prescribed`}
                      </li>
                    );
                  })}
                </ul>
                {latestDispense ? (
                  <p className="mt-1 text-xs text-text-muted">
                    Last dispensed {new Date(latestDispense.dispensedAt).toLocaleString()}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Admissions, ward stays and discharge summaries for this patient. */
function AdmissionHistory({ patientId }: { patientId: string }) {
  const admissions = useVitalsQuery(
    async () =>
      (await db.admissions.where('patientId').equals(patientId).toArray()).sort((a, b) =>
        b.admittedAt.localeCompare(a.admittedAt),
      ),
    [patientId],
    [],
  );
  const wardCharges = useVitalsQuery(() => db.ward_charges.toArray(), [], []);
  const vitals = useVitalsQuery(
    () => db.vitals.where('patientId').equals(patientId).toArray(),
    [patientId],
    [],
  );

  return (
    <section className="rounded-lg border border-border/80 bg-surface shadow-card">
      <div className="flex items-center justify-between border-b border-border bg-surface-sunken px-4 py-2">
        <h2 className="text-sm font-medium text-text">Admissions</h2>
        <span className="text-xs text-text-muted">
          {admissions.length} admission{admissions.length === 1 ? '' : 's'}
        </span>
      </div>
      {admissions.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-text-muted">Never admitted.</p>
      ) : (
        <ul className="divide-y divide-border">
          {admissions.slice(0, 8).map((admission) => {
            const nights = wardCharges.filter((charge) => charge.admissionId === admission.id);
            const observationCount = vitals.filter((v) => v.admissionId === admission.id).length;
            return (
              <li key={admission.id} className="space-y-1 px-4 py-2.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-sm text-text">
                    {admission.ward}
                    {admission.bedNumber ? ` · bed ${admission.bedNumber}` : ''}
                  </p>
                  <span className="rounded-xs bg-surface-sunken px-1.5 py-0.5 text-xs text-text-muted">
                    {admission.status}
                  </span>
                </div>
                <p className="text-xs text-text-muted">
                  Admitted {new Date(admission.admittedAt).toLocaleString()}
                  {admission.dischargedAt
                    ? ` · discharged ${new Date(admission.dischargedAt).toLocaleString()}`
                    : ''}
                  {' · '}
                  {nights.length} night{nights.length === 1 ? '' : 's'} billed
                  {observationCount > 0
                    ? ` · ${observationCount} ward observation${observationCount === 1 ? '' : 's'}`
                    : ''}
                </p>
                {admission.finalDiagnosis ? (
                  <p className="text-xs text-text-subtle">
                    Final diagnosis: {admission.finalDiagnosis}
                  </p>
                ) : null}
                {admission.dischargeSummary ? (
                  <p className="text-xs text-text-subtle">
                    Discharge summary: {admission.dischargeSummary}
                  </p>
                ) : null}
                {admission.dischargePrescription ? (
                  <p className="text-xs text-text-subtle">
                    Discharge prescription: {admission.dischargePrescription}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Referrals issued for this patient, with QR reprint and revocation. */
function ReferralHistory({ patientId }: { patientId: string }) {
  const roles = useSession((s) => s.user?.roles ?? []);
  const canManage = hasAnyRole(roles, ['doctor', 'nurse', 'admin']);
  const referrals = useVitalsQuery(
    async () =>
      (await db.referrals.where('patientId').equals(patientId).toArray()).sort((a, b) =>
        b.issuedAt.localeCompare(a.issuedAt),
      ),
    [patientId],
    [],
  );
  const [tokenFor, setTokenFor] = useState<{ referralId: string; token: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [revokeId, setRevokeId] = useState<string | null>(null);
  const [revokeReason, setRevokeReason] = useState('');

  const showQr = async (referral: ReferralRow) => {
    setBusyId(referral.id);
    try {
      const token = await ensureReferralToken(referral.id);
      setTokenFor({ referralId: referral.id, token });
    } catch (error) {
      toast.error(humanError(error, 'Could not generate the referral QR code.'));
    } finally {
      setBusyId(null);
    }
  };

  const printQr = async (referral: ReferralRow, token: string) => {
    const url = referralShareUrl(token);
    const dataUrl = await QRCode.toDataURL(url, referralQrOptions(url, 360));
    const popup = window.open('', '_blank', 'width=480,height=680');
    if (!popup) return;
    const escape = (value: string) =>
      value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    popup.document
      .write(`<!doctype html><html><head><title>${escape(referral.referralNumber)}</title>
      <style>body{font-family:system-ui,sans-serif;padding:20px;color:#111827;font-size:13px}
      h1{font-size:17px;margin:0 0 4px}.muted{color:#6b7280}img{display:block;margin:12px auto;max-width:100%;height:auto}
      .row{display:flex;justify-content:space-between;gap:12px;margin:4px 0}
      .url{word-break:break-all;font-family:monospace;font-size:11px}</style></head><body>
      <h1>${escape(referral.fromFacility)}</h1><div class="muted">Referral note</div>
      <img src="${dataUrl}" alt="Referral QR code" />
      <div class="row"><span>Referral</span><span>${escape(referral.referralNumber)}</span></div>
      <div class="row"><span>Patient</span><span>${escape(referral.patientName)}</span></div>
      <div class="row"><span>Refer to</span><span>${escape(referral.toFacility)}</span></div>
      <div class="row"><span>Reason</span><span>${escape(referral.reason)}</span></div>
      <div class="row"><span>Urgency</span><span>${escape(referral.urgency)}</span></div>
      <p class="url">${escape(url)}</p>
      <script>window.addEventListener('load',()=>{window.focus();window.print();});</script>
      </body></html>`);
    popup.document.close();
  };

  const revoke = async (referralId: string) => {
    setBusyId(referralId);
    try {
      await revokeReferralLocal(referralId, revokeReason);
      toast.success('Referral revoked.');
      setRevokeId(null);
      setRevokeReason('');
      if (tokenFor?.referralId === referralId) setTokenFor(null);
    } catch (error) {
      toast.error(humanError(error, 'Could not revoke the referral.'));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="rounded-lg border border-border/80 bg-surface shadow-card">
      <div className="flex items-center justify-between border-b border-border bg-surface-sunken px-4 py-2">
        <h2 className="text-sm font-medium text-text">Referrals</h2>
        <span className="text-xs text-text-muted">
          {referrals.length} referral{referrals.length === 1 ? '' : 's'}
        </span>
      </div>
      {referrals.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-text-muted">No referrals issued.</p>
      ) : (
        <ul className="divide-y divide-border">
          {referrals.map((referral) => {
            const displayStatus = referralDisplayStatus(referral);
            const selected = tokenFor?.referralId === referral.id ? tokenFor : null;
            return (
              <li key={referral.id} className="space-y-2 px-4 py-2.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <p className="text-sm text-text">
                      {referral.toFacility || '—'}{' '}
                      <span className="text-xs text-text-muted">· {referral.urgency}</span>
                    </p>
                    <p className="font-mono text-xs text-text-muted">
                      {referral.referralNumber} · issued{' '}
                      {new Date(referral.issuedAt).toLocaleString()}
                    </p>
                  </div>
                  <span
                    className={
                      displayStatus === 'revoked' || displayStatus === 'expired'
                        ? 'rounded-xs bg-danger-soft px-1.5 py-0.5 text-xs text-danger-fg'
                        : displayStatus === 'viewed'
                          ? 'rounded-xs bg-success-soft px-1.5 py-0.5 text-xs text-success-fg'
                          : 'rounded-xs bg-surface-sunken px-1.5 py-0.5 text-xs text-text-muted'
                    }
                  >
                    {displayStatus}
                  </span>
                </div>
                <p className="text-xs text-text-subtle">Reason: {referral.reason}</p>
                {referral.diagnosisSummary ? (
                  <p className="text-xs text-text-subtle">Diagnosis: {referral.diagnosisSummary}</p>
                ) : null}
                {referral.treatmentGiven ? (
                  <p className="text-xs text-text-subtle">Treatment: {referral.treatmentGiven}</p>
                ) : null}
                {displayStatus === 'revoked' ? (
                  <p className="text-xs text-danger-fg">
                    Revoked{' '}
                    {referral.revokedAt ? new Date(referral.revokedAt).toLocaleString() : ''}
                    {referral.revokeReason ? ` — ${referral.revokeReason}` : ''}
                  </p>
                ) : null}

                {selected ? (
                  <div className="flex flex-col items-start gap-2 rounded-sm bg-surface-sunken p-3 sm:flex-row">
                    <ReferralQrCanvas token={selected.token} />
                    <div className="min-w-0 space-y-1 text-xs">
                      <p className="break-all font-mono text-text-muted">
                        {referralShareUrl(selected.token)}
                      </p>
                      {referralShareIsLocal() ? (
                        <p className="rounded-sm bg-warning-soft px-2 py-1 text-warning-fg">
                          This link points to localhost, so a phone camera cannot open it. Set
                          VITE_PUBLIC_APP_URL to a reachable address.
                        </p>
                      ) : null}
                      {canManage && displayStatus !== 'revoked' ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => void printQr(referral, selected.token)}
                        >
                          Print QR
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                {canManage ? (
                  <div className="flex flex-wrap items-center gap-2">
                    {displayStatus !== 'revoked' && displayStatus !== 'expired' ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => void showQr(referral)}
                        disabled={busyId === referral.id}
                      >
                        {selected ? 'Reprint QR' : 'Show QR'}
                      </Button>
                    ) : null}
                    {displayStatus !== 'revoked' ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setRevokeId(revokeId === referral.id ? null : referral.id)}
                      >
                        Revoke
                      </Button>
                    ) : null}
                    {revokeId === referral.id ? (
                      <div className="flex flex-wrap items-end gap-2">
                        <label className="flex flex-col gap-1">
                          <span className="text-xs text-text-muted">Revocation reason</span>
                          <input
                            value={revokeReason}
                            onChange={(event) => setRevokeReason(event.target.value)}
                            className="h-8 w-48 rounded-md border border-border-strong bg-surface shadow-xs px-2 text-sm text-text"
                            placeholder="Why is this referral cancelled?"
                          />
                        </label>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={busyId === referral.id || !revokeReason.trim()}
                          onClick={() => void revoke(referral.id)}
                        >
                          Confirm revoke
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setRevokeId(null)}>
                          Keep
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function ReferralQrCanvas({ token }: { token: string }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    if (!canvasRef.current) return;
    void QRCode.toCanvas(
      canvasRef.current,
      referralShareUrl(token),
      referralQrOptions(referralShareUrl(token), 320),
    );
  }, [token]);
  return (
    <canvas
      ref={canvasRef}
      className="h-auto max-w-full rounded-sm bg-white p-1"
      aria-label="Referral QR code"
    />
  );
}

/** Visit history with the diagnoses recorded in each visit. */
function VisitHistory({ patientId }: { patientId: string }) {
  const encounters = useVitalsQuery(
    async () =>
      (await db.encounters.where('patientId').equals(patientId).toArray()).sort((a, b) =>
        b.queuedAt.localeCompare(a.queuedAt),
      ),
    [patientId],
    [],
  );
  const diagnoses = useVitalsQuery(
    () => db.diagnoses.where('patientId').equals(patientId).toArray(),
    [patientId],
    [],
  );

  return (
    <section className="rounded-lg border border-border/80 bg-surface shadow-card">
      <div className="flex items-center justify-between border-b border-border bg-surface-sunken px-4 py-2">
        <h2 className="text-sm font-medium text-text">Visits &amp; diagnoses</h2>
        <span className="text-xs text-text-muted">
          {encounters.length} visit{encounters.length === 1 ? '' : 's'}
        </span>
      </div>
      {encounters.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-text-muted">No visits yet.</p>
      ) : (
        <ul className="divide-y divide-border">
          {encounters.slice(0, 10).map((encounter) => {
            const visitDiagnoses = diagnoses.filter((d) => d.encounterId === encounter.id);
            return (
              <li key={encounter.id} className="space-y-1 px-4 py-2.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <p className="text-sm text-text">
                      {ENCOUNTER_TYPE_LABELS[encounter.encounterType]} ·{' '}
                      <span className="font-mono text-xs text-text-muted">
                        {encounter.visitNumber}
                      </span>
                    </p>
                    <p className="text-xs text-text-muted">
                      {new Date(encounter.queuedAt).toLocaleString()} ·{' '}
                      {encounter.workflowStage.replaceAll('_', ' ')} · {encounter.status}
                      {encounter.priority === 2
                        ? ' · Emergency'
                        : encounter.priority === 1
                          ? ' · Urgent'
                          : ''}
                    </p>
                    {encounter.chiefComplaint ? (
                      <p className="text-xs text-text-subtle">
                        Chief complaint: {encounter.chiefComplaint}
                      </p>
                    ) : null}
                  </div>
                  <Link
                    to="/consultations/$encounterId"
                    params={{ encounterId: encounter.id }}
                    className="text-xs text-primary hover:underline"
                  >
                    Open chart
                  </Link>
                </div>
                {visitDiagnoses.length > 0 ? (
                  <ul className="space-y-0.5 rounded-sm bg-surface-sunken px-2 py-1.5">
                    {visitDiagnoses.map((diagnosis) => (
                      <li key={diagnosis.id} className="text-xs text-text-subtle">
                        <span className="text-text">{diagnosis.diagnosisType}</span>
                        {diagnosis.icd10Code ? ` · ${diagnosis.icd10Code}` : ''} ·{' '}
                        {diagnosis.description}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Billing history with balances derived from active charges and allocations. */
function BillingHistory({ patientId }: { patientId: string }) {
  const invoices = useVitalsQuery(
    async () =>
      (await db.invoices.where('patientId').equals(patientId).toArray()).sort((a, b) =>
        b.issuedAt.localeCompare(a.issuedAt),
      ),
    [patientId],
    [],
  );
  const charges = useVitalsQuery(
    () => db.charges.where('patientId').equals(patientId).toArray(),
    [patientId],
    [],
  );
  const allocations = useVitalsQuery(() => db.payment_allocations.toArray(), [], []);

  return (
    <section className="rounded-lg border border-border/80 bg-surface shadow-card">
      <div className="flex items-center justify-between border-b border-border bg-surface-sunken px-4 py-2">
        <h2 className="text-sm font-medium text-text">Billing history</h2>
        <div className="flex items-center gap-3">
          <span className="text-xs text-text-muted">
            {invoices.length} invoice{invoices.length === 1 ? '' : 's'}
          </span>
          <Link to="/billing" className="text-xs text-primary hover:underline">
            Open billing
          </Link>
        </div>
      </div>
      {invoices.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-text-muted">No invoices yet.</p>
      ) : (
        <ul className="divide-y divide-border">
          {invoices.slice(0, 12).map((invoice) => {
            const active = charges.filter(
              (charge) => charge.invoiceId === invoice.id && charge.status === 'active',
            );
            const total = active.reduce((sum, charge) => sum + charge.amountMinor, 0);
            const chargeIds = new Set(active.map((charge) => charge.id));
            const paid = allocations
              .filter((allocation) => chargeIds.has(allocation.chargeId))
              .reduce((sum, allocation) => sum + allocation.amountMinor, 0);
            const balance = invoice.status === 'void' ? 0 : Math.max(0, total - paid);
            return (
              <li
                key={invoice.id}
                className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-2"
              >
                <div>
                  <p className="font-mono text-xs text-text-muted">{invoice.invoiceNumber}</p>
                  <p className="text-xs text-text-subtle">
                    {invoice.invoiceType} · {new Date(invoice.issuedAt).toLocaleString()}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-sm tnum text-text">{formatMoney(total)}</p>
                  <p className="text-xs text-text-muted">
                    <span
                      className={
                        invoice.status === 'void'
                          ? 'text-danger-fg'
                          : invoice.status === 'paid'
                            ? 'text-success-fg'
                            : 'text-warning-fg'
                      }
                    >
                      {invoice.status.replaceAll('_', ' ')}
                    </span>
                    {invoice.status !== 'void' ? ` · balance ${formatMoney(balance)}` : ''}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
