import { useState } from 'react';
import { createRoute, Link } from '@tanstack/react-router';
import { useLiveQuery } from 'dexie-react-hooks';
import { Loader2, Pill } from 'lucide-react';
import { toast } from 'sonner';
import { Route as rootRoute } from '@/routes/__root';
import { requireAnyRole } from '@/features/auth/require-role';
import { useSession } from '@/features/auth/session';
import { hasAnyRole } from '@/features/auth/roles';
import { db } from '@/db';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cancelPrescription, dispensePrescription } from '@/features/pharmacy/write';
import type { DispenseItemRow, PrescriptionItemRow, PrescriptionRow } from '@/db/types';
import { humanError } from '@/lib/errors';

/**
 * The pharmacy counter.
 *
 * Two columns, in the order the counter works: prescriptions waiting for money,
 * and prescriptions ready to hand over. A partial dispense records exactly what
 * left the shelf per drug line and leaves the remainder in the ready column.
 */
export const Route = createRoute({
  getParentRoute: () => rootRoute,
  path: '/pharmacy',
  beforeLoad: () => requireAnyRole(['pharmacist', 'doctor', 'nurse', 'admin']),
  component: PharmacyPage,
});

function PharmacyPage() {
  const roles = useSession((s) => s.user?.roles ?? []);
  const canDispense = hasAnyRole(roles, ['pharmacist', 'admin']);
  const canCancel = hasAnyRole(roles, ['pharmacist', 'doctor', 'admin']);
  const prescriptions = useLiveQuery(() => db.prescriptions.toArray(), [], []);
  const items = useLiveQuery(() => db.prescription_items.toArray(), [], []);
  const patients = useLiveQuery(() => db.patients.toArray(), [], []);
  const dispenseItems = useLiveQuery(() => db.dispense_items.toArray(), [], []);

  const nameFor = (id: string) => {
    const p = patients.find((x) => x.id === id);
    return p ? `${p.firstName} ${p.surname}` : 'Unknown patient';
  };

  const pending = prescriptions.filter((r) => r.status === 'pending_payment');
  const ready = prescriptions.filter(
    (r) => r.status === 'paid' || r.status === 'partially_dispensed',
  );
  const done = prescriptions
    .filter((r) => r.status === 'dispensed' || r.status === 'cancelled')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 12);

  const renderCard = (rx: PrescriptionRow) => (
    <RxCard
      key={rx.id}
      rx={rx}
      patientName={nameFor(rx.patientId)}
      lines={items.filter((i) => i.prescriptionId === rx.id)}
      dispenseItems={dispenseItems}
      canDispense={canDispense}
      canCancel={canCancel}
    />
  );

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-text">Pharmacy</h1>
        <p className="mt-1 text-sm text-text-muted">
          {pending.length} awaiting payment · {ready.length} ready to dispense · {done.length}{' '}
          completed
        </p>
      </header>

      <div className="grid gap-4 lg:grid-cols-2">
        <Column title={`Awaiting payment (${pending.length})`} empty="Nothing waiting for money.">
          {pending.map(renderCard)}
        </Column>

        <Column title={`Ready to dispense (${ready.length})`} empty="Nothing on the counter.">
          {ready.map(renderCard)}
        </Column>
      </div>

      <section className="rounded-lg border border-border/80 bg-surface shadow-card">
        <h2 className="border-b border-border/70 px-4 py-3 text-sm font-semibold text-text">
          Dispensed &amp; cancelled ({done.length})
        </h2>
        <div className="divide-y divide-border">
          {done.length === 0 ? (
            <p className="px-3 py-6 text-center text-xs text-text-muted">Nothing dispensed yet.</p>
          ) : null}
          {done.map((rx) => (
            <div key={rx.id} className="flex items-center justify-between px-3 py-2">
              <div>
                <p className="text-sm text-text">{nameFor(rx.patientId)}</p>
                <p className="font-mono text-xs text-text-muted">{rx.prescriptionNumber}</p>
              </div>
              <span
                className={
                  rx.status === 'cancelled'
                    ? 'rounded-xs bg-danger-soft px-1.5 py-0.5 text-xs text-danger-fg'
                    : 'rounded-xs bg-success-soft px-1.5 py-0.5 text-xs text-success-fg'
                }
              >
                {rx.status.replaceAll('_', ' ')}
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

function Column({
  title,
  empty,
  children,
}: {
  title: string;
  empty: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-lg border border-border/80 bg-surface shadow-card">
      <h2 className="flex items-center gap-2 border-b border-border/70 px-4 py-3 text-sm font-semibold text-text">
        <Pill aria-hidden="true" className="size-4" />
        {title}
      </h2>
      <div className="space-y-2 p-2">
        {Array.isArray(children) && children.length === 0 ? (
          <p className="px-2 py-6 text-center text-xs text-text-muted">{empty}</p>
        ) : null}
        {children}
      </div>
    </section>
  );
}

function RxCard({
  rx,
  patientName,
  lines,
  dispenseItems,
  canDispense,
  canCancel,
}: {
  rx: PrescriptionRow;
  patientName: string;
  lines: PrescriptionItemRow[];
  dispenseItems: DispenseItemRow[];
  canDispense: boolean;
  canCancel: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [showCancel, setShowCancel] = useState(false);
  const [cancelReason, setCancelReason] = useState('');

  const dispensedFor = (itemId: string) =>
    dispenseItems
      .filter((row) => row.prescriptionItemId === itemId)
      .reduce((sum, row) => sum + row.quantity, 0);

  const remainingFor = (line: PrescriptionItemRow) =>
    Math.max(0, Number(line.quantityPrescribed) - dispensedFor(line.id));

  const stageReady = rx.status === 'paid' || rx.status === 'partially_dispensed';

  const dispense = async () => {
    setBusy(true);
    try {
      const requested: Record<string, number> = {};
      for (const line of lines) {
        const remaining = remainingFor(line);
        if (remaining <= 0) continue;
        const raw = quantities[line.id];
        const value = raw === undefined || raw === '' ? remaining : Number(raw);
        if (Number.isFinite(value) && value > 0) requested[line.id] = value;
      }
      await dispensePrescription(rx.id, requested);
      setQuantities({});
      toast.success(
        rx.status === 'partially_dispensed'
          ? `${rx.prescriptionNumber} dispensed (remaining quantity recorded).`
          : `${rx.prescriptionNumber} dispensed.`,
      );
    } catch (error) {
      toast.error(humanError(error, 'Could not dispense the prescription.'));
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    setBusy(true);
    try {
      await cancelPrescription(rx.id, cancelReason);
      toast.success(`${rx.prescriptionNumber} cancelled.`);
      setShowCancel(false);
      setCancelReason('');
    } catch (error) {
      toast.error(humanError(error, 'Could not cancel the prescription.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="rounded-sm border border-border p-2.5">
      <div className="flex items-start justify-between gap-2">
        <div>
          <Link
            to="/patients/$id"
            params={{ id: rx.patientId }}
            className="block truncate text-sm font-medium text-primary hover:underline"
          >
            {patientName}
          </Link>
          <p className="font-mono text-xs text-text-muted">{rx.prescriptionNumber}</p>
        </div>
        <span className="rounded-xs bg-surface-sunken px-1.5 py-0.5 text-xs text-text-muted">
          {rx.prescriptionType} · {rx.status.replaceAll('_', ' ')}
        </span>
      </div>

      <ul className="mt-2 space-y-1">
        {lines.map((line) => {
          const remaining = remainingFor(line);
          return (
            <li key={line.id} className="text-xs text-text-subtle">
              <div className="flex items-baseline justify-between gap-2">
                <span>
                  <span className="text-text">{line.drugName}</span> · {line.dose} ·{' '}
                  {line.frequency}
                </span>
                <span className="tnum whitespace-nowrap text-text-muted">
                  {remaining > 0
                    ? `${remaining} of ${line.quantityPrescribed} left`
                    : `${line.quantityPrescribed} dispensed`}
                </span>
              </div>
              {canDispense && stageReady && remaining > 0 ? (
                <label className="mt-1 flex items-center gap-2">
                  <span className="text-text-muted">Dispense qty</span>
                  <Input
                    size="sm"
                    inputMode="decimal"
                    className="w-20"
                    value={quantities[line.id] ?? String(remaining)}
                    onChange={(event) =>
                      setQuantities((current) => ({
                        ...current,
                        [line.id]: event.target.value,
                      }))
                    }
                  />
                </label>
              ) : null}
            </li>
          );
        })}
      </ul>

      <div className="mt-2 flex flex-wrap gap-1.5">
        {stageReady && canDispense ? (
          <Button size="sm" onClick={() => void dispense()} disabled={busy}>
            {busy ? <Loader2 aria-hidden="true" className="size-3.5 animate-spin" /> : null}
            {rx.status === 'partially_dispensed' ? 'Dispense remaining' : 'Dispense'}
          </Button>
        ) : (
          <p className="text-xs text-warning-fg">
            {stageReady ? 'Waiting for the pharmacist.' : 'Waiting for the cashier.'}
          </p>
        )}
        {canCancel && rx.status !== 'dispensed' && rx.status !== 'cancelled' ? (
          <Button size="sm" variant="ghost" onClick={() => setShowCancel((value) => !value)}>
            Cancel
          </Button>
        ) : null}
      </div>

      {showCancel ? (
        <div className="mt-2 flex flex-wrap items-end gap-2 rounded-sm bg-surface-sunken p-2">
          <label className="flex min-w-[10rem] flex-1 flex-col gap-1">
            <span className="text-xs text-text-muted">Cancellation reason</span>
            <Input
              size="sm"
              value={cancelReason}
              onChange={(event) => setCancelReason(event.target.value)}
              placeholder="e.g. Patient referred"
            />
          </label>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy || !cancelReason.trim()}
            onClick={() => void cancel()}
          >
            Confirm cancel
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setShowCancel(false)}>
            Keep
          </Button>
        </div>
      ) : null}
    </article>
  );
}
