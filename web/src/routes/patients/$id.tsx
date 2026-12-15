import { useState } from 'react';
import { createRoute, Link, useNavigate } from '@tanstack/react-router';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowLeft } from 'lucide-react';
import { Route as rootRoute } from '@/routes/__root';
import { db } from '@/db';
import { Button } from '@/components/ui/button';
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

/**
 * Patient profile.
 *
 * Local-first like the list: the record is on the device, so the screen renders
 * with no network. The history timeline arrives in Sprint 4 with encounters.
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
    <div className="space-y-5">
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

      <section className="overflow-hidden rounded-md border border-border bg-surface">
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
              <Button onClick={() => void navigate({ to: '/queue' })}>Open queue</Button>
              {activeEncounter.workflowStage === 'in_consultation' ? (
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
        <section className="rounded-md border border-border bg-surface p-4">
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

      <VitalsTrend patientId={patient.id} />
      <LabHistory patientId={patient.id} />
      <MedicationHistory patientId={patient.id} />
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
    <section className="rounded-md border border-border bg-surface">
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
    <section className="rounded-md border border-border bg-surface">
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
    <section className="rounded-md border border-border bg-surface">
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
