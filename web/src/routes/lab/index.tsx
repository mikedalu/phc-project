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

  const nameFor = (id: string) => {
    const p = patients.find((x) => x.id === id);
    return p ? `${p.firstName} ${p.surname}` : 'Unknown patient';
  };
  const invoiceStatusFor = (order: LabOrderRow): InvoiceRow['status'] | null => {
    if (!order.invoiceId) return null;
    return invoices.find((invoice) => invoice.id === order.invoiceId)?.status ?? null;
  };
  const resultsFor = (orderId: string) => results.filter((r) => r.labOrderId === orderId);

  const toCollect = orders
    .filter((o) => o.status === 'ordered')
    .sort((a, b) => priorityRank(b.priority) - priorityRank(a.priority));
  const toResult = orders.filter((o) => o.status === 'collected');
  const done = orders.filter((o) => o.status === 'resulted');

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
                  <p className="text-sm text-text">{order.testName}</p>
                  <p className="font-mono text-xs text-text-muted">{order.orderNumber}</p>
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
}: {
  order: LabOrderRow;
  patientName: string;
  orderResults: LabResultRow[];
  invoiceStatus: InvoiceRow['status'] | null;
  canCollect: boolean;
  canResult: boolean;
  canCancel: boolean;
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
          <p className="font-mono text-xs text-text-muted">{order.orderNumber}</p>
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
          {order.status === 'ordered' && canCollect ? (
            <Button size="sm" onClick={() => void collect()} disabled={busy}>
              {busy ? <Loader2 aria-hidden="true" className="size-3.5 animate-spin" /> : null}
              Collect specimen
            </Button>
          ) : null}
          {order.status === 'collected' && canResult ? (
            <Button
              size="sm"
              variant={orderResults.length > 0 ? 'secondary' : 'primary'}
              onClick={() => setShowResult(true)}
            >
              {orderResults.length > 0 ? 'Add parameter' : 'Enter result'}
              <ArrowRight aria-hidden="true" className="size-3.5" />
            </Button>
          ) : null}
          {order.status === 'collected' && orderResults.length > 0 && canResult ? (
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
          {!canCollect && order.status === 'ordered' ? (
            <p className="text-xs text-text-muted">Awaiting laboratory collection.</p>
          ) : null}
          {!canResult && order.status === 'collected' ? (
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
