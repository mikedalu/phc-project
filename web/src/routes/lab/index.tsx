import { useState } from 'react';
import { createRoute, Link } from '@tanstack/react-router';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowRight, FlaskConical, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Route as rootRoute } from '@/routes/__root';
import { requireAnyRole } from '@/features/auth/require-role';
import { useSession } from '@/features/auth/session';
import { hasAnyRole } from '@/features/auth/roles';
import { db } from '@/db';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cancelOrder, collectOrder, completeOrder, recordResult } from '@/features/lab/write';
import type { InvoiceRow, LabOrderRow, LabResultRow } from '@/db/types';
import { cn } from '@/lib/cn';
import { humanError } from '@/lib/errors';

/**
 * The lab worklist.
 *
 * Ordered in the order the bench works: specimens to collect first, then
 * collected specimens awaiting a result. An order is a single row, so a
 * specimen cannot be in two states at once.
 */
export const Route = createRoute({
  getParentRoute: () => rootRoute,
  path: '/lab',
  beforeLoad: () => requireAnyRole(['lab_scientist', 'doctor', 'nurse', 'admin']),
  component: LabWorklistPage,
});

function LabWorklistPage() {
  const roles = useSession((s) => s.user?.roles ?? []);
  const canCollect = hasAnyRole(roles, ['lab_scientist', 'nurse', 'admin']);
  const canResult = hasAnyRole(roles, ['lab_scientist', 'admin']);
  const canCancel = hasAnyRole(roles, ['lab_scientist', 'doctor', 'admin']);
  const orders = useLiveQuery(() => db.lab_orders.toArray(), [], []);
  const patients = useLiveQuery(() => db.patients.toArray(), [], []);
  const results = useLiveQuery(() => db.lab_results.toArray(), [], []);
  const invoices = useLiveQuery(() => db.invoices.toArray(), [], []);
  const encounters = useLiveQuery(() => db.encounters.toArray(), [], []);

  const nameFor = (id: string) => {
    const p = patients.find((x) => x.id === id);
    return p ? `${p.firstName} ${p.surname}` : 'Unknown patient';
  };
  const invoiceStatusFor = (order: LabOrderRow): InvoiceRow['status'] | null => {
    if (!order.invoiceId) return null;
    return invoices.find((invoice) => invoice.id === order.invoiceId)?.status ?? null;
  };
  const resultsFor = (orderId: string) => results.filter((r) => r.labOrderId === orderId);

  const encounterById = new Map(encounters.map((encounter) => [encounter.id, encounter]));
  const visitIsClosed = (order: LabOrderRow) => {
    const encounter = encounterById.get(order.encounterId);
    return !encounter || encounter.status !== 'active' || encounter.workflowStage === 'closed';
  };

  // Newest first (after priority). Dexie returns rows in primary-key order, and
  // a v7 UUID sorts by creation time — so the OLDEST order was on top. A clinic
  // carried 12 stale orders from closed visits above the one just ordered, and
  // it was far too easy to work the wrong one; the doctor then saw no result on
  // the visit they were looking at.
  const recentFirst = (a: LabOrderRow, b: LabOrderRow) =>
    b.orderedAt.localeCompare(a.orderedAt);
  const byPriorityThenNewest = (a: LabOrderRow, b: LabOrderRow) =>
    priorityRank(b.priority) - priorityRank(a.priority) || recentFirst(a, b);

  const open = orders.filter((o) => o.status === 'ordered' || o.status === 'collected');
  const activeOrders = open.filter((o) => !visitIsClosed(o));
  const toCollect = activeOrders
    .filter((o) => o.status === 'ordered')
    .sort(byPriorityThenNewest);
  const toResult = activeOrders.filter((o) => o.status === 'collected').sort(recentFirst);
  const stale = open.filter(visitIsClosed).sort(recentFirst);
  const done = orders
    .filter((o) => o.status === 'resulted')
    .sort((a, b) => (b.completedAt ?? b.orderedAt).localeCompare(a.completedAt ?? a.orderedAt));

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-text">Laboratory</h1>
        <p className="mt-1 text-sm text-text-muted">
          {toCollect.length} to collect · {toResult.length} awaiting results · {done.length}{' '}
          reported
        </p>
      </header>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-lg border border-border/80 bg-surface shadow-card">
          <h2 className="flex items-center gap-2 border-b border-border/70 px-4 py-3 text-sm font-semibold text-text">
            <FlaskConical aria-hidden="true" className="size-4" />
            Collect specimen ({toCollect.length})
          </h2>
          <div className="space-y-2 p-2">
            {toCollect.length === 0 ? (
              <p className="px-2 py-6 text-center text-xs text-text-muted">Nothing waiting.</p>
            ) : null}
            {toCollect.map((order) => (
              <OrderCard
                key={order.id}
                order={order}
                patientName={nameFor(order.patientId)}
                orderResults={resultsFor(order.id)}
                invoiceStatus={invoiceStatusFor(order)}
                canCollect={canCollect}
                canResult={canResult}
                canCancel={canCancel}
              />
            ))}
          </div>
        </section>

        <section className="rounded-lg border border-border/80 bg-surface shadow-card">
          <h2 className="flex items-center gap-2 border-b border-border/70 px-4 py-3 text-sm font-semibold text-text">
            Awaiting result ({toResult.length})
          </h2>
          <div className="space-y-2 p-2">
            {toResult.length === 0 ? (
              <p className="px-2 py-6 text-center text-xs text-text-muted">Nothing on the bench.</p>
            ) : null}
            {toResult.map((order) => (
              <OrderCard
                key={order.id}
                order={order}
                patientName={nameFor(order.patientId)}
                orderResults={resultsFor(order.id)}
                invoiceStatus={invoiceStatusFor(order)}
                canCollect={canCollect}
                canResult={canResult}
                canCancel={canCancel}
              />
            ))}
          </div>
        </section>
      </div>

      {stale.length > 0 ? (
        <section className="rounded-lg border border-warning/30 bg-warning-soft/30 shadow-card">
          <details>
            <summary className="cursor-pointer list-none px-4 py-3 text-sm font-semibold text-warning-fg">
              Orders from closed visits ({stale.length}) — kept out of the active worklist
            </summary>
            <p className="px-4 pb-2 text-xs text-text-subtle">
              These visits closed before the test was collected. They sat at the top of the
              worklist and were easy to mistake for a current order. Cancel any you no longer
              need; a new test needs a new visit.
            </p>
            <div className="space-y-2 border-t border-border/60 p-2">
              {stale.slice(0, 100).map((order) => (
                <OrderCard
                  key={order.id}
                  order={order}
                  patientName={nameFor(order.patientId)}
                  orderResults={resultsFor(order.id)}
                  invoiceStatus={invoiceStatusFor(order)}
                  canCollect={canCollect}
                  canResult={canResult}
                  canCancel={canCancel}
                  archived
                />
              ))}
            </div>
          </details>
        </section>
      ) : null}

      <section className="rounded-lg border border-border/80 bg-surface shadow-card">
        <h2 className="border-b border-border/70 px-4 py-3 text-sm font-semibold text-text">
          Reported ({done.length})
        </h2>
        <div className="divide-y border-border">
          {done.length === 0 ? (
            <p className="px-3 py-6 text-center text-xs text-text-muted">No results yet.</p>
          ) : null}
          {done.map((order) => {
            const orderResults = resultsFor(order.id);
            return (
              <div
                key={order.id}
                className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-2"
              >
                <div>
                  <p className="text-sm text-text">
                    {order.testName} · {nameFor(order.patientId)}
                  </p>
                  <p className="font-mono text-xs text-text-muted">
                    {order.orderNumber} ·{' '}
                    {new Date(order.completedAt ?? order.orderedAt).toLocaleDateString()}
                  </p>
                </div>
                <p className="text-xs text-text-subtle">
                  {orderResults.length} parameter
                  {orderResults.length === 1 ? '' : 's'} ·{' '}
                  {orderResults.map((r) => resultSummary(r)).join(', ') || 'no values'}
                </p>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

function priorityRank(p: string) {
  return p === 'stat' ? 3 : p === 'urgent' ? 2 : 1;
}

function resultSummary(result: LabResultRow) {
  const value = result.valueText ?? result.valueNumeric ?? '—';
  const range = result.referenceRange ? ` (ref ${result.referenceRange})` : '';
  const flag = result.abnormalFlag ? ` · ${result.abnormalFlag.replaceAll('_', ' ')}` : '';
  return `${result.parameterName}: ${value}${result.unit ? ` ${result.unit}` : ''}${range}${flag}`;
}

function OrderCard({
  order,
  patientName,
  orderResults,
  invoiceStatus,
  canCollect,
  canResult,
  canCancel,
  archived = false,
}: {
  order: LabOrderRow;
  patientName: string;
  orderResults: LabResultRow[];
  invoiceStatus: InvoiceRow['status'] | null;
  canCollect: boolean;
  canResult: boolean;
  canCancel: boolean;
  archived?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [showResult, setShowResult] = useState(false);

  const collect = async () => {
    setBusy(true);
    try {
      await collectOrder(order.id);
      toast.success('Specimen collected.');
    } catch (error) {
      toast.error(humanError(error, 'Could not collect the specimen.'));
    } finally {
      setBusy(false);
    }
  };

  const complete = async () => {
    setBusy(true);
    try {
      await completeOrder(order.id);
      toast.success('Result completed and sent back to the doctor.');
    } catch (error) {
      toast.error(humanError(error, 'Could not complete the result.'));
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    setBusy(true);
    try {
      await cancelOrder(order.id);
      toast.success('Order cancelled.');
    } catch (error) {
      toast.error(humanError(error, 'Could not cancel the order.'));
    } finally {
      setBusy(false);
    }
  };

  const unpaid = invoiceStatus !== null && invoiceStatus !== 'paid' && invoiceStatus !== 'void';

  return (
    <article
      className={cn(
        'rounded-sm border p-2.5',
        order.priority !== 'routine' ? 'border-danger/40 bg-danger-soft/40' : 'border-border',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <Link
            to="/patients/$id"
            params={{ id: order.patientId }}
            className="block truncate text-sm font-medium text-primary hover:underline"
          >
            {patientName}
          </Link>
          <p className="text-sm text-text">{order.testName}</p>
          <p className="font-mono text-xs text-text-muted">
            {order.orderNumber} · ordered {new Date(order.orderedAt).toLocaleString()}
          </p>
          {archived ? <p className="text-xs text-warning-fg">Visit closed</p> : null}
        </div>
        <div className="flex flex-wrap justify-end gap-1">
          {order.priority !== 'routine' ? (
            <span className="rounded-xs bg-danger px-1.5 py-0.5 text-xs font-medium text-text-inverse">
              {order.priority}
            </span>
          ) : null}
          {invoiceStatus === 'paid' ? (
            <span className="rounded-xs bg-success-soft px-1.5 py-0.5 text-xs text-success-fg">
              Paid
            </span>
          ) : null}
          {unpaid ? (
            <span className="rounded-xs bg-warning-soft px-1.5 py-0.5 text-xs text-warning-fg">
              Unpaid · cashier
            </span>
          ) : null}
        </div>
      </div>

      {orderResults.length > 0 ? (
        <ul className="mt-2 space-y-0.5 rounded-sm bg-surface-sunken px-2 py-1.5">
          {orderResults.map((result) => (
            <li key={result.id} className="text-xs text-text-subtle">
              {resultSummary(result)}
            </li>
          ))}
        </ul>
      ) : null}

      {showResult && canResult ? (
        <ResultForm order={order} onDone={() => setShowResult(false)} />
      ) : (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {archived ? (
            <p className="text-xs text-text-muted">
              This visit is closed. Start a new visit to process this test.
            </p>
          ) : null}
          {!archived && order.status === 'ordered' && canCollect ? (
            <Button size="sm" onClick={() => void collect()} disabled={busy}>
              {busy ? <Loader2 aria-hidden="true" className="size-3.5 animate-spin" /> : null}
              Collect specimen
            </Button>
          ) : null}
          {!archived && order.status === 'collected' && canResult ? (
            <Button
              size="sm"
              variant={orderResults.length > 0 ? 'secondary' : 'primary'}
              onClick={() => setShowResult(true)}
            >
              {orderResults.length > 0 ? 'Add parameter' : 'Enter result'}
              <ArrowRight aria-hidden="true" className="size-3.5" />
            </Button>
          ) : null}
          {!archived && order.status === 'collected' && orderResults.length > 0 && canResult ? (
            <Button size="sm" onClick={() => void complete()} disabled={busy}>
              {busy ? <Loader2 aria-hidden="true" className="size-3.5 animate-spin" /> : null}
              Complete result
            </Button>
          ) : null}
          {(order.status === 'ordered' || order.status === 'collected') && canCancel ? (
            <Button size="sm" variant="ghost" onClick={() => void cancel()} disabled={busy}>
              Cancel order
            </Button>
          ) : null}
          {!archived && !canCollect && order.status === 'ordered' ? (
            <p className="text-xs text-text-muted">Awaiting laboratory collection.</p>
          ) : null}
          {!archived && !canResult && order.status === 'collected' ? (
            <p className="text-xs text-text-muted">Awaiting laboratory result.</p>
          ) : null}
        </div>
      )}
    </article>
  );
}

function ResultForm({ order, onDone }: { order: LabOrderRow; onDone: () => void }) {
  const [parameter, setParameter] = useState(defaultParameter(order.testCode));
  const [value, setValue] = useState('');
  const [unit, setUnit] = useState('');
  const [referenceRange, setReferenceRange] = useState('');
  const [abnormalFlag, setAbnormalFlag] = useState<
    'normal' | 'low' | 'high' | 'critical_low' | 'critical_high' | ''
  >('');
  const [saving, setSaving] = useState(false);

  const asNumber = Number(value);
  const numeric = value.trim() !== '' && !Number.isNaN(asNumber) && /^[0-9.]+$/.test(value.trim());

  const save = async () => {
    setSaving(true);
    try {
      await recordResult({
        orderId: order.id,
        parameterName: parameter,
        valueText: numeric ? null : value.trim() || null,
        valueNumeric: numeric ? asNumber : null,
        unit: unit || null,
        referenceRange: referenceRange || null,
        abnormalFlag: abnormalFlag || null,
      });
      toast.success('Result recorded.');
      onDone();
    } catch (error) {
      toast.error(humanError(error, 'Could not record the result.'));
      setSaving(false);
    }
  };

  return (
    <div className="mt-2 space-y-2 rounded-sm bg-surface-sunken p-2">
      <div className="grid gap-2 sm:grid-cols-3">
        <label className="flex flex-col gap-1">
          <span className="text-xs text-text-muted">Parameter</span>
          <Input size="sm" value={parameter} onChange={(e) => setParameter(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-text-muted">Value</span>
          <Input
            size="sm"
            autoFocus
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void save();
            }}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-text-muted">Unit</span>
          <Input size="sm" value={unit} onChange={(e) => setUnit(e.target.value)} />
        </label>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className="text-xs text-text-muted">Reference range</span>
          <Input
            size="sm"
            value={referenceRange}
            onChange={(e) => setReferenceRange(e.target.value)}
            placeholder="e.g. 11–16 g/dL"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-text-muted">Flag</span>
          <select
            value={abnormalFlag}
            onChange={(e) => setAbnormalFlag(e.target.value as typeof abnormalFlag)}
            className="h-8 rounded-md border border-border-strong bg-surface shadow-xs px-2 text-sm text-text"
          >
            <option value="">No flag</option>
            <option value="normal">Normal</option>
            <option value="low">Low</option>
            <option value="high">High</option>
            <option value="critical_low">Critical low</option>
            <option value="critical_high">Critical high</option>
          </select>
        </label>
      </div>
      <div className="flex gap-2">
        <Button size="sm" onClick={() => void save()} disabled={saving || !value.trim()}>
          Save result
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** Sensible default parameter per test, so the common case is one keystroke. */
function defaultParameter(testCode: string): string {
  switch (testCode) {
    case 'MP':
      return 'Malaria Parasite';
    case 'FBC':
      return 'Haemoglobin';
    case 'URIN':
      return 'Protein';
    case 'RBS':
      return 'Glucose';
    case 'WIDAL':
      return 'O antigen';
    case 'GENEXP':
      return 'MTB detected';
    default:
      return 'Result';
  }
}
