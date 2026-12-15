import { useState } from 'react';
import { createRoute, Link } from '@tanstack/react-router';
import { useLiveQuery } from 'dexie-react-hooks';
import { BedDouble, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Route as rootRoute } from '@/routes/__root';
import { requireAnyRole } from '@/features/auth/require-role';
import { db } from '@/db';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { chargeNight, dischargePatient, nightOf, transferPatient } from '@/features/ward/write';
import { recordVitals } from '@/features/queue/write';
import { formatMoney } from '@/features/billing/write';
import { humanError } from '@/lib/errors';
import type { AdmissionRow } from '@/db/types';

/**
 * The ward board.
 *
 * Bed-days are charged one NIGHT at a time, because that is how a ward bills and
 * because it makes the double-charge impossible to hide: a night already on the
 * list cannot be added again. Discharge automatically accrues any missing
 * nights up to today before applying the balance gate.
 */
export const Route = createRoute({
  getParentRoute: () => rootRoute,
  path: '/ward',
  beforeLoad: () => requireAnyRole(['nurse', 'doctor', 'admin']),
  component: WardPage,
});

function WardPage() {
  const admissions = useLiveQuery(() => db.admissions.toArray(), [], []);
  const charges = useLiveQuery(() => db.ward_charges.toArray(), [], []);
  const patients = useLiveQuery(() => db.patients.toArray(), [], []);
  const vitals = useLiveQuery(() => db.vitals.toArray(), [], []);

  const nameFor = (id: string) => {
    const p = patients.find((x) => x.id === id);
    return p ? `${p.firstName} ${p.surname}` : 'Unknown patient';
  };

  const current = admissions.filter((a) => a.status === 'admitted');
  const discharged = admissions
    .filter((a) => a.status === 'discharged')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 12);

  const wards = [...new Set(current.map((admission) => admission.ward))].sort();
  const occupancy = wards.map((ward) => ({
    ward,
    admissions: current.filter((admission) => admission.ward === ward),
  }));

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-text">Ward</h1>
        <p className="mt-1 text-sm text-text-muted">
          {current.length} inpatient{current.length === 1 ? '' : 's'} · billed nights:{' '}
          {charges.length}
        </p>
      </header>

      <section className="rounded-lg border border-border/80 bg-surface shadow-card p-4">
        <h2 className="text-sm font-medium text-text">Bed occupancy</h2>
        {occupancy.length === 0 ? (
          <p className="mt-2 text-sm text-text-muted">No occupied beds.</p>
        ) : (
          <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {occupancy.map(({ ward, admissions: wardAdmissions }) => (
              <div key={ward} className="rounded-sm border border-border bg-surface-sunken p-3">
                <p className="text-sm font-medium text-text">{ward}</p>
                <p className="mt-1 text-xs text-text-muted">
                  {wardAdmissions.length} inpatient{wardAdmissions.length === 1 ? '' : 's'}
                </p>
                <p className="mt-1 font-mono text-xs text-text-subtle">
                  {wardAdmissions
                    .map(
                      (admission) =>
                        `${nameFor(admission.patientId)}${admission.bedNumber ? ` (bed ${admission.bedNumber})` : ''}`,
                    )
                    .join(' · ')}
                </p>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="rounded-lg border border-border/80 bg-surface shadow-card">
        <h2 className="flex items-center gap-2 border-b border-border/70 px-4 py-3 text-sm font-semibold text-text">
          <BedDouble aria-hidden="true" className="size-4" />
          In the ward ({current.length})
        </h2>

        <div className="divide-y divide-border">
          {current.length === 0 ? (
            <p className="px-3 py-10 text-center text-sm text-text-muted">
              No inpatients. Open a consultation and use “Admit to ward”.
            </p>
          ) : null}

          {current.map((admission) => {
            const nights = charges
              .filter((c) => c.admissionId === admission.id)
              .sort((a, b) => a.chargeDate.localeCompare(b.chargeDate));
            const observations = vitals
              .filter((v) => v.admissionId === admission.id)
              .sort((a, b) => b.recordedAt.localeCompare(a.recordedAt))
              .slice(0, 4);

            return (
              <div key={admission.id} className="px-3 py-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <Link
                      to="/patients/$id"
                      params={{ id: admission.patientId }}
                      className="text-sm font-medium text-primary hover:underline"
                    >
                      {nameFor(admission.patientId)}
                    </Link>
                    <p className="text-xs text-text-muted">
                      {admission.ward}
                      {admission.bedNumber ? ` · bed ${admission.bedNumber}` : ''} · admitted{' '}
                      {new Date(admission.admittedAt).toLocaleDateString()}
                    </p>
                    <Link
                      to="/consultations/$encounterId"
                      params={{ encounterId: admission.encounterId }}
                      className="mt-0.5 inline-block text-xs text-primary hover:underline"
                    >
                      Open chart
                    </Link>
                  </div>
                  <p className="text-sm tnum text-text">
                    {formatMoney(nights.reduce((sum, n) => sum + n.amountMinor, 0))}
                  </p>
                </div>

                {observations.length > 0 ? (
                  <ul className="mt-2 space-y-0.5 rounded-sm bg-surface-sunken px-2 py-1.5">
                    {observations.map((observation) => (
                      <li key={observation.id} className="text-xs text-text-subtle">
                        {new Date(observation.recordedAt).toLocaleString()} · BP{' '}
                        {observation.bpSystolic ?? '—'}/{observation.bpDiastolic ?? '—'} · Temp{' '}
                        {observation.temperatureC ?? '—'}°C · Pulse {observation.pulseRate ?? '—'} ·
                        SpO₂ {observation.spo2 ?? '—'}%
                        {observation.painScore !== null
                          ? ` · Pain ${observation.painScore}/10`
                          : ''}
                        {observation.notes ? ` · ${observation.notes}` : ''}
                      </li>
                    ))}
                  </ul>
                ) : null}

                <WardActions admission={admission} nights={nights.map((n) => n.chargeDate)} />
              </div>
            );
          })}
        </div>
      </section>

      <section className="rounded-lg border border-border/80 bg-surface shadow-card">
        <h2 className="border-b border-border/70 px-4 py-3 text-sm font-semibold text-text">
          Discharged ({discharged.length})
        </h2>
        <div className="divide-y divide-border">
          {discharged.length === 0 ? (
            <p className="px-3 py-6 text-center text-xs text-text-muted">Nobody discharged yet.</p>
          ) : null}
          {discharged.map((admission) => {
            const nights = charges.filter((c) => c.admissionId === admission.id);
            return (
              <div key={admission.id} className="space-y-1 px-3 py-2.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <Link
                      to="/patients/$id"
                      params={{ id: admission.patientId }}
                      className="text-sm font-medium text-primary hover:underline"
                    >
                      {nameFor(admission.patientId)}
                    </Link>
                    <p className="text-xs text-text-muted">
                      {admission.ward}
                      {admission.bedNumber ? ` · bed ${admission.bedNumber}` : ''} · discharged{' '}
                      {admission.dischargedAt
                        ? new Date(admission.dischargedAt).toLocaleString()
                        : ''}{' '}
                      · {nights.length} night{nights.length === 1 ? '' : 's'} ·{' '}
                      {formatMoney(nights.reduce((sum, n) => sum + n.amountMinor, 0))}
                    </p>
                  </div>
                  <span className="rounded-xs bg-success-soft px-1.5 py-0.5 text-xs text-success-fg">
                    discharged
                  </span>
                </div>
                {admission.finalDiagnosis ? (
                  <p className="text-xs text-text">
                    <span className="text-text-muted">Final diagnosis:</span>{' '}
                    {admission.finalDiagnosis}
                  </p>
                ) : null}
                {admission.dischargeSummary ? (
                  <p className="text-xs text-text-subtle">
                    <span className="text-text-muted">Summary:</span> {admission.dischargeSummary}
                  </p>
                ) : null}
                {admission.dischargePrescription ? (
                  <p className="text-xs text-text-subtle">
                    <span className="text-text-muted">Discharge prescription:</span>{' '}
                    {admission.dischargePrescription}
                  </p>
                ) : null}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

function WardActions({ admission, nights }: { admission: AdmissionRow; nights: string[] }) {
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState<'none' | 'transfer' | 'observation' | 'discharge'>('none');
  const [transferWard, setTransferWard] = useState(admission.ward);
  const [transferBed, setTransferBed] = useState(admission.bedNumber ?? '');
  const [obs, setObs] = useState({
    bpSystolic: '',
    bpDiastolic: '',
    temperatureC: '',
    pulseRate: '',
    respiratoryRate: '',
    spo2: '',
    painScore: '',
    notes: '',
  });
  const [finalDiagnosis, setFinalDiagnosis] = useState('');
  const [dischargeSummary, setDischargeSummary] = useState('');
  const [dischargePrescription, setDischargePrescription] = useState('');

  const tonight = nightOf(new Date());
  const already = nights.includes(tonight);
  const num = (value: string) => (value.trim() === '' ? null : Number(value));

  const charge = async () => {
    setBusy(true);
    try {
      const billed = await chargeNight({ admissionId: admission.id, night: tonight });
      toast[billed ? 'success' : 'message'](
        billed ? `Charged ${tonight}` : `${tonight} was already billed.`,
      );
    } catch (error) {
      toast.error(humanError(error, 'Could not charge the bed-day.'));
    } finally {
      setBusy(false);
    }
  };

  const transfer = async () => {
    setBusy(true);
    try {
      await transferPatient(admission.id, transferWard, transferBed || null);
      toast.success(
        `Transferred to ${transferWard.trim()}${transferBed.trim() ? `, bed ${transferBed.trim()}` : ''}.`,
      );
      setPanel('none');
    } catch (error) {
      toast.error(humanError(error, 'Could not transfer the patient.'));
    } finally {
      setBusy(false);
    }
  };

  const saveObservation = async () => {
    setBusy(true);
    try {
      await recordVitals({
        patientId: admission.patientId,
        encounterId: admission.encounterId,
        admissionId: admission.id,
        bpSystolic: num(obs.bpSystolic),
        bpDiastolic: num(obs.bpDiastolic),
        temperatureC: num(obs.temperatureC),
        pulseRate: num(obs.pulseRate),
        respiratoryRate: num(obs.respiratoryRate),
        heightCm: null,
        weightKg: null,
        spo2: num(obs.spo2),
        painScore: num(obs.painScore),
        notes: obs.notes,
      });
      toast.success('Ward observation recorded.');
      setObs({
        bpSystolic: '',
        bpDiastolic: '',
        temperatureC: '',
        pulseRate: '',
        respiratoryRate: '',
        spo2: '',
        painScore: '',
        notes: '',
      });
      setPanel('none');
    } catch (error) {
      toast.error(humanError(error, 'Could not record the observation.'));
    } finally {
      setBusy(false);
    }
  };

  const discharge = async () => {
    setBusy(true);
    try {
      const result = await dischargePatient(admission.id, {
        finalDiagnosis,
        dischargeSummary,
        dischargePrescription,
      });
      toast.success(
        result.nightsBilled > 0
          ? `Discharged · ${result.nightsBilled} unbilled night${result.nightsBilled === 1 ? '' : 's'} added.`
          : 'Discharged.',
      );
      setPanel('none');
    } catch (error) {
      toast.error(humanError(error, 'Could not discharge the patient.'));
    } finally {
      setBusy(false);
    }
  };

  const field = (key: keyof typeof obs, label: string, suffix?: string) => (
    <label key={key} className="flex flex-col gap-1">
      <span className="text-xs text-text-muted">
        {label}
        {suffix ? ` (${suffix})` : ''}
      </span>
      <Input
        size="sm"
        inputMode={key === 'notes' ? undefined : 'decimal'}
        value={obs[key]}
        onChange={(event) => setObs((current) => ({ ...current, [key]: event.target.value }))}
      />
    </label>
  );

  return (
    <div className="mt-2 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void charge()}
          disabled={busy || already}
        >
          {busy && panel === 'none' ? (
            <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
          ) : null}
          {already ? 'Tonight billed' : `Charge ${tonight}`}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => setPanel(panel === 'observation' ? 'none' : 'observation')}
          disabled={busy}
        >
          Record observation
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => setPanel(panel === 'transfer' ? 'none' : 'transfer')}
          disabled={busy}
        >
          Transfer
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setPanel(panel === 'discharge' ? 'none' : 'discharge')}
          disabled={busy}
        >
          Discharge
        </Button>
        {nights.length > 0 ? (
          <span className="font-mono text-xs text-text-muted">{nights.join(' · ')}</span>
        ) : null}
      </div>

      {panel === 'observation' ? (
        <div className="space-y-2 rounded-sm bg-surface-sunken p-2">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {field('bpSystolic', 'Systolic', 'mmHg')}
            {field('bpDiastolic', 'Diastolic', 'mmHg')}
            {field('temperatureC', 'Temp', '°C')}
            {field('pulseRate', 'Pulse', 'bpm')}
            {field('respiratoryRate', 'Resp', '/min')}
            {field('spo2', 'SpO₂', '%')}
            {field('painScore', 'Pain', '0–10')}
            {field('notes', 'Notes')}
          </div>
          <Button size="sm" onClick={() => void saveObservation()} disabled={busy}>
            Save observation
          </Button>
        </div>
      ) : null}

      {panel === 'transfer' ? (
        <div className="space-y-2 rounded-sm bg-surface-sunken p-2">
          <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <label className="flex flex-col gap-1">
              <span className="text-xs text-text-muted">Ward</span>
              <Input
                size="sm"
                value={transferWard}
                onChange={(event) => setTransferWard(event.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs text-text-muted">Bed</span>
              <Input
                size="sm"
                value={transferBed}
                onChange={(event) => setTransferBed(event.target.value)}
              />
            </label>
            <Button
              size="sm"
              className="self-end"
              onClick={() => void transfer()}
              disabled={busy || !transferWard.trim()}
            >
              Confirm transfer
            </Button>
          </div>
        </div>
      ) : null}

      {panel === 'discharge' ? (
        <div className="space-y-2 rounded-sm bg-surface-sunken p-2">
          <label className="flex flex-col gap-1">
            <span className="text-xs text-text-muted">Final diagnosis</span>
            <Input
              size="sm"
              value={finalDiagnosis}
              onChange={(event) => setFinalDiagnosis(event.target.value)}
              placeholder="e.g. Severe malaria"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-text-muted">Discharge summary</span>
            <textarea
              value={dischargeSummary}
              onChange={(event) => setDischargeSummary(event.target.value)}
              rows={3}
              className="w-full rounded-md border border-border-strong bg-surface shadow-xs px-3 py-2 text-sm text-text"
              placeholder="Course in ward, treatment given, condition on discharge"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-text-muted">Discharge prescription / medication</span>
            <textarea
              value={dischargePrescription}
              onChange={(event) => setDischargePrescription(event.target.value)}
              rows={2}
              className="w-full rounded-md border border-border-strong bg-surface shadow-xs px-3 py-2 text-sm text-text"
              placeholder="e.g. Artemether/Lumefantrine 4 tabs BD × 3 days"
            />
          </label>
          <p className="text-xs text-text-muted">
            Any unbilled nights up to today will be added automatically. The ward balance must be
            settled before discharge.
          </p>
          <Button
            size="sm"
            onClick={() => void discharge()}
            disabled={busy || !finalDiagnosis.trim() || !dischargeSummary.trim()}
          >
            {busy ? <Loader2 aria-hidden="true" className="size-3.5 animate-spin" /> : null}
            Confirm discharge
          </Button>
        </div>
      ) : null}
    </div>
  );
}
