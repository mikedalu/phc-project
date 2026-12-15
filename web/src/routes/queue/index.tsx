import { useState } from 'react';
import { createRoute, Link, useNavigate } from '@tanstack/react-router';
import { useLiveQuery } from 'dexie-react-hooks';
import { toast } from 'sonner';
import { Route as rootRoute } from '@/routes/__root';
import { requireAnyRole } from '@/features/auth/require-role';
import { db } from '@/db';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { canMoveStage, moveStage, recordVitals } from '@/features/queue/write';
import type { EncounterRow } from '@/db/types';
import { cn } from '@/lib/cn';
import { useSession } from '@/features/auth/session';
import { hasAnyRole } from '@/features/auth/roles';

/**
 * The queue board, derived from `encounters` — an encounter IS the queue entry,
 * so a patient is in exactly one stage. Vitals are entered IN the card: the
 * nurse calls the next patient, types numbers, presses Enter, and the patient
 * moves to the doctor's column. A modal would add a click to the one action
 * performed forty times a day.
 */
export const Route = createRoute({
  getParentRoute: () => rootRoute,
  path: '/queue',
  beforeLoad: () => requireAnyRole(['front_desk', 'nurse', 'doctor', 'admin']),
  component: QueuePage,
});

const COLUMNS: Array<{ stages: string[]; title: string; dot: string }> = [
  { stages: ['registered'], title: 'Waiting for vitals', dot: 'bg-spring-500' },
  { stages: ['vitals_done', 'awaiting_doctor'], title: 'Waiting for doctor', dot: 'bg-info' },
  { stages: ['in_consultation'], title: 'In consultation', dot: 'bg-warning-600' },
  {
    stages: [
      'awaiting_lab',
      'awaiting_lab_payment',
      'lab_done',
      'awaiting_drug_payment',
      'awaiting_pharmacy',
      'pharmacy_done',
      'admitted',
    ],
    title: 'Elsewhere',
    dot: 'bg-grey-400',
  },
];

function QueuePage() {
  const encounters = useLiveQuery(
    () => db.encounters.filter((e) => e.status === 'active').toArray(),
    [],
    [],
  );
  const patients = useLiveQuery(() => db.patients.toArray(), [], []);

  const nameFor = (patientId: string) => {
    const p = patients.find((x) => x.id === patientId);
    return p ? `${p.firstName} ${p.surname}` : 'Unknown patient';
  };

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-text">Queue</h1>
          <p className="mt-1 text-sm text-text-muted">
            <span className="tnum">{encounters.length}</span> active{' '}
            {encounters.length === 1 ? 'visit' : 'visits'} · live from this device
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-success-soft px-2.5 py-1 text-xs font-medium text-success-fg ring-1 ring-inset ring-success/15">
          <span aria-hidden="true" className="size-1.5 rounded-full bg-spring-500" />
          Live board
        </span>
      </header>

      <div className="grid gap-4 lg:grid-cols-4">
        {COLUMNS.map((column) => {
          const items = encounters
            .filter((e) => column.stages.includes(e.workflowStage))
            .sort((a, b) => b.priority - a.priority || a.queuedAt.localeCompare(b.queuedAt));

          return (
            <section
              key={column.title}
              className="rounded-lg border border-border/80 bg-surface/80 shadow-card backdrop-blur-sm"
            >
              <h2 className="flex items-center justify-between gap-2 border-b border-border/70 px-4 py-3 text-sm font-semibold text-text">
                <span className="flex items-center gap-2">
                  <span aria-hidden="true" className={cn('size-2 rounded-full', column.dot)} />
                  {column.title}
                </span>
                <span className="rounded-full bg-surface-sunken px-2 py-0.5 text-xs font-semibold tnum text-text-subtle ring-1 ring-border">
                  {items.length}
                </span>
              </h2>
              <div className="space-y-2 p-2.5">
                {items.length === 0 ? (
                  <p className="rounded-md border border-dashed border-border px-3 py-8 text-center text-xs text-text-muted">
                    Nobody here.
                  </p>
                ) : null}
                {items.map((encounter) => (
                  <QueueCard
                    key={encounter.id}
                    encounter={encounter}
                    patientName={nameFor(encounter.patientId)}
                  />
                ))}
              </div>
            </section>
          );
        })}
      </div>

      <p className="text-xs text-text-muted">
        Start a visit from a patient&rsquo;s profile. The board updates on every device as visits
        sync.
      </p>
    </div>
  );
}

function QueueCard({ encounter, patientName }: { encounter: EncounterRow; patientName: string }) {
  const navigate = useNavigate();
  const roles = useSession((s) => s.user?.roles ?? []);
  const [showVitals, setShowVitals] = useState(false);
  const [busy, setBusy] = useState(false);

  const openConsultation = () =>
    navigate({
      to: '/consultations/$encounterId',
      params: { encounterId: encounter.id },
    });

  const advance = async (to: string) => {
    setBusy(true);
    try {
      await moveStage(encounter.id, to);
      // Opening a consultation goes STRAIGHT to the consultation screen: the
      // doctor's next action is to write in it, not to admire the queue.
      if (to === 'in_consultation') {
        await openConsultation();
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not move the patient.');
    } finally {
      setBusy(false);
    }
  };

  const stage = encounter.workflowStage;
  const canLab = hasAnyRole(roles, ['lab_scientist', 'doctor', 'nurse', 'admin']);
  const canBilling = hasAnyRole(roles, ['cashier', 'front_desk', 'admin']);
  const canPharmacy = hasAnyRole(roles, ['pharmacist', 'doctor', 'nurse', 'admin']);
  const canPrescribe = hasAnyRole(roles, ['doctor', 'admin']);

  return (
    <article
      className={cn(
        'rounded-md border p-3 shadow-xs transition-all duration-100',
        encounter.priority > 0
          ? 'border-danger/30 bg-danger-50/70 shadow-danger/5'
          : 'border-border/80 bg-surface hover:border-spring-300 hover:shadow-sm',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <Link
            to="/patients/$id"
            params={{ id: encounter.patientId }}
            className="block truncate text-sm font-semibold text-text transition-colors duration-100 hover:text-primary"
          >
            {patientName}
          </Link>
          <p className="font-mono text-[11px] text-text-muted">{encounter.visitNumber}</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
            <span className="rounded-full bg-surface-sunken px-2 py-0.5 text-[11px] font-medium capitalize text-text-subtle">
              {encounter.encounterType.replaceAll('_', ' ')}
            </span>
            {encounter.chiefComplaint ? (
              <span className="truncate text-text-subtle" title={encounter.chiefComplaint}>
                {encounter.chiefComplaint}
              </span>
            ) : null}
          </div>
        </div>
        {encounter.priority > 0 ? (
          <span className="rounded-full bg-danger px-2 py-0.5 text-[11px] font-semibold text-text-inverse shadow-xs">
            {encounter.priority === 2 ? 'Emergency' : 'Urgent'}
          </span>
        ) : null}
      </div>

      {showVitals ? (
        <VitalsForm
          encounter={encounter}
          onDone={() => {
            setShowVitals(false);
            toast.success('Vitals recorded.');
          }}
        />
      ) : (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {stage === 'registered' && canMoveStage('vitals_done', roles) ? (
            <Button size="sm" onClick={() => setShowVitals(true)}>
              Record vitals
            </Button>
          ) : null}
          {stage === 'vitals_done' && canMoveStage('awaiting_doctor', roles) ? (
            <Button size="sm" onClick={() => void advance('awaiting_doctor')} disabled={busy}>
              Send to doctor
            </Button>
          ) : null}
          {stage === 'awaiting_doctor' && canMoveStage('in_consultation', roles) ? (
            <Button size="sm" onClick={() => void advance('in_consultation')} disabled={busy}>
              Open consultation
            </Button>
          ) : null}
          {stage === 'in_consultation' ? (
            <>
              <Button size="sm" onClick={() => void openConsultation()} disabled={busy}>
                Resume consultation
              </Button>
              {canMoveStage('closed', roles) ? (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void advance('closed')}
                  disabled={busy}
                >
                  Close visit
                </Button>
              ) : null}
            </>
          ) : null}
          {['awaiting_lab', 'awaiting_lab_payment', 'lab_done'].includes(stage) && canLab ? (
            <Button size="sm" variant="secondary" onClick={() => void navigate({ to: '/lab' })}>
              Open laboratory
            </Button>
          ) : null}
          {stage === 'lab_done' && canMoveStage('awaiting_doctor', roles) ? (
            <Button size="sm" onClick={() => void advance('awaiting_doctor')} disabled={busy}>
              Send to doctor
            </Button>
          ) : null}
          {stage === 'awaiting_drug_payment' && canBilling ? (
            <Button size="sm" variant="secondary" onClick={() => void navigate({ to: '/billing' })}>
              Open billing
            </Button>
          ) : null}
          {stage === 'awaiting_pharmacy' && canPharmacy ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void navigate({ to: '/pharmacy' })}
            >
              Open pharmacy
            </Button>
          ) : null}
          {stage === 'admitted' ? (
            <Button size="sm" variant="secondary" onClick={() => void navigate({ to: '/ward' })}>
              Open ward
            </Button>
          ) : null}
          {[
            'awaiting_lab',
            'awaiting_lab_payment',
            'lab_done',
            'awaiting_drug_payment',
            'awaiting_pharmacy',
            'pharmacy_done',
          ].includes(stage) && canPrescribe ? (
            <Button size="sm" onClick={() => void openConsultation()} disabled={busy}>
              Resume consultation
            </Button>
          ) : null}
          {stage === 'pharmacy_done' && canMoveStage('closed', roles) ? (
            <Button size="sm" onClick={() => void advance('closed')} disabled={busy}>
              Close visit
            </Button>
          ) : null}
        </div>
      )}
    </article>
  );
}

function VitalsForm({ encounter, onDone }: { encounter: EncounterRow; onDone: () => void }) {
  const [values, setValues] = useState({
    bpSystolic: '',
    bpDiastolic: '',
    temperatureC: '',
    pulseRate: '',
    respiratoryRate: '',
    heightCm: '',
    weightKg: '',
    spo2: '',
  });
  const [saving, setSaving] = useState(false);

  const num = (v: string) => (v.trim() === '' ? null : Number(v));

  const save = async () => {
    setSaving(true);
    try {
      await recordVitals({
        patientId: encounter.patientId,
        encounterId: encounter.id,
        bpSystolic: num(values.bpSystolic),
        bpDiastolic: num(values.bpDiastolic),
        temperatureC: num(values.temperatureC),
        pulseRate: num(values.pulseRate),
        respiratoryRate: num(values.respiratoryRate),
        heightCm: num(values.heightCm),
        weightKg: num(values.weightKg),
        spo2: num(values.spo2),
      });
      onDone();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save vitals.');
      setSaving(false);
    }
  };

  const field = (key: keyof typeof values, label: string, suffix?: string, autoFocus = false) => (
    <label className="flex flex-col gap-1">
      <span className="text-xs text-text-muted">
        {label}
        {suffix ? ` (${suffix})` : ''}
      </span>
      <Input
        size="sm"
        inputMode="decimal"
        autoFocus={autoFocus}
        value={values[key]}
        onChange={(event) => setValues((v) => ({ ...v, [key]: event.target.value }))}
        onKeyDown={(event) => {
          if (event.key === 'Enter') void save();
        }}
      />
    </label>
  );

  return (
    <div className="mt-3 space-y-3 rounded-md border border-border/80 bg-surface-sunken/70 p-3">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {field('bpSystolic', 'Systolic', 'mmHg', true)}
        {field('bpDiastolic', 'Diastolic', 'mmHg')}
        {field('temperatureC', 'Temp', '°C')}
        {field('pulseRate', 'Pulse', 'bpm')}
        {field('respiratoryRate', 'Resp', '/min')}
        {field('spo2', 'SpO₂', '%')}
        {field('heightCm', 'Height', 'cm')}
        {field('weightKg', 'Weight', 'kg')}
      </div>
      <div className="flex gap-2 border-t border-border/70 pt-3">
        <Button size="sm" onClick={() => void save()} disabled={saving}>
          Save vitals
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
