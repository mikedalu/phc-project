import { useState } from 'react';
import { createRoute, Link } from '@tanstack/react-router';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Banknote,
  ChevronDown,
  ChevronUp,
  Loader2,
  Plus,
  Printer,
  Receipt,
  RotateCcw,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { Route as rootRoute } from '@/routes/__root';
import { requireAnyRole } from '@/features/auth/require-role';
import { db } from '@/db';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/ui/form-field';
import { takePayment, formatMoney } from '@/features/billing/write';
import { raiseTariffCharge, reversePayment, voidInvoice } from '@/features/billing/charges';
import { buildTariffOptions, type TariffOption } from '@/features/billing/tariffs';
import { printInvoiceDocument, printReceiptDocument } from '@/features/billing/print';
import { useSession } from '@/features/auth/session';
import { hasAnyRole } from '@/features/auth/roles';
import type { AllocationRow, ChargeRow, InvoiceRow, PaymentRow } from '@/db/types';
import { cn } from '@/lib/cn';
import { humanError } from '@/lib/errors';

/**
 * The cashier's desk.
 *
 * Outstanding invoices, newest first, with the balance DERIVED from charges minus
 * allocations on every render. Nothing on this screen trusts a stored total to
 * tell it what is owed.
 */
export const Route = createRoute({
  getParentRoute: () => rootRoute,
  path: '/billing',
  beforeLoad: () => requireAnyRole(['cashier', 'front_desk', 'accountant', 'admin']),
  component: BillingPage,
});

const RECEIPTS_PER_PAGE = 10;

function BillingPage() {
  const roles = useSession((s) => s.user?.roles ?? []);
  const canCollect = hasAnyRole(roles, ['cashier', 'admin']);
  const canVoid = hasAnyRole(roles, ['cashier', 'admin']);
  const canRaise = hasAnyRole(roles, ['front_desk', 'cashier', 'admin']);

  const invoices = useLiveQuery(() => db.invoices.toArray(), [], []);
  const charges = useLiveQuery(() => db.charges.toArray(), [], []);
  const allocations = useLiveQuery(() => db.payment_allocations.toArray(), [], []);
  const patients = useLiveQuery(() => db.patients.toArray(), [], []);
  const households = useLiveQuery(() => db.households.toArray(), [], []);
  const tariffRows = useLiveQuery(() => db.tariffs.toArray(), [], []);
  const payments = useLiveQuery(
    async () => (await db.payments.toArray()).sort((a, b) => b.paidAt.localeCompare(a.paidAt)),
    [],
    [],
  );
  const facilityMeta = useLiveQuery(
    async () => {
      const entries = await Promise.all([
        db.syncMeta.get('facilityName'),
        db.syncMeta.get('facilityAddress'),
        db.syncMeta.get('facilityPhone'),
      ]);
      const value = (index: number) => {
        const entry = entries[index];
        return typeof entry?.value === 'string' ? entry.value : undefined;
      };
      return {
        name: value(0),
        address: value(1),
        phone: value(2),
      };
    },
    [],
    {
      name: undefined as string | undefined,
      address: undefined as string | undefined,
      phone: undefined as string | undefined,
    },
  );

  const [selectedInvoiceId, setSelectedInvoiceId] = useState<string | null>(null);
  const [showClosed, setShowClosed] = useState(false);
  const [receiptLimit, setReceiptLimit] = useState(RECEIPTS_PER_PAGE);

  const nameFor = (id: string) => {
    const p = patients.find((x) => x.id === id);
    return p ? `${p.firstName} ${p.surname}` : 'Unknown patient';
  };
  const householdNameFor = (id: string | null) =>
    id ? (households.find((household) => household.id === id)?.familyName ?? null) : null;

  // DERIVED, never read from a column.
  const paidFor = (invoiceId: string) => {
    const chargeIds = new Set(
      charges.filter((c) => c.invoiceId === invoiceId && c.status === 'active').map((c) => c.id),
    );
    return allocations
      .filter((a) => chargeIds.has(a.chargeId))
      .reduce((sum, a) => sum + a.amountMinor, 0);
  };
  const totalFor = (invoiceId: string) =>
    charges
      .filter((c) => c.invoiceId === invoiceId && c.status === 'active')
      .reduce((s, c) => s + c.amountMinor, 0);

  const outstanding = invoices
    .filter((i) => i.status !== 'paid' && i.status !== 'void')
    .sort((a, b) => a.issuedAt.localeCompare(b.issuedAt));
  const closed = invoices
    .filter((i) => i.status === 'paid' || i.status === 'void')
    .sort((a, b) => b.issuedAt.localeCompare(a.issuedAt));
  const selectedInvoice = invoices.find((invoice) => invoice.id === selectedInvoiceId) ?? null;

  const collected = payments
    .filter((payment) => payment.amountMinor > 0)
    .reduce((sum, p) => sum + p.amountMinor, 0);
  const tariffOptions = buildTariffOptions(tariffRows);

  const printReceiptFor = (payment: PaymentRow) => {
    const applied = allocations
      .filter((allocation) => allocation.paymentId === payment.id)
      .map((allocation) => {
        const charge = charges.find((item) => item.id === allocation.chargeId);
        return {
          description: charge?.description ?? 'Charge',
          amountMinor: allocation.amountMinor,
        };
      });
    printReceiptDocument({
      payment,
      patientName: payment.payerPatientId ? nameFor(payment.payerPatientId) : 'Household',
      applied,
      facility: facilityMeta,
    });
  };

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-text">Billing</h1>
          <p className="mt-1 text-sm text-text-muted">
            {outstanding.length} unpaid · collected {formatMoney(collected)}
          </p>
        </div>
      </header>

      {selectedInvoice ? (
        <InvoiceDetail
          invoice={selectedInvoice}
          patientName={nameFor(selectedInvoice.patientId)}
          householdName={householdNameFor(selectedInvoice.householdId)}
          charges={charges.filter((charge) => charge.invoiceId === selectedInvoice.id)}
          allocations={allocations}
          payments={payments}
          canVoid={canVoid}
          facility={facilityMeta}
          onClose={() => setSelectedInvoiceId(null)}
        />
      ) : null}

      <section className="rounded-lg border border-border/80 bg-surface shadow-card">
        <h2 className="flex items-center gap-2 border-b border-border/70 px-4 py-3 text-sm font-semibold text-text">
          <Banknote aria-hidden="true" className="size-4" />
          Outstanding invoices
        </h2>

        <div className="divide-y divide-border">
          {outstanding.length === 0 ? (
            <p className="px-3 py-10 text-center text-sm text-text-muted">
              Nothing outstanding. Order a test or raise a bill from a consultation.
            </p>
          ) : null}

          {outstanding.map((invoice) => {
            const total = totalFor(invoice.id);
            const paid = paidFor(invoice.id);
            const due = total - paid;
            return (
              <div
                key={invoice.id}
                className="flex flex-wrap items-center justify-between gap-3 px-3 py-3"
              >
                <div className="min-w-0">
                  <Link
                    to="/patients/$id"
                    params={{ id: invoice.patientId }}
                    className="text-sm font-medium text-primary hover:underline"
                  >
                    {nameFor(invoice.patientId)}
                  </Link>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setSelectedInvoiceId(invoice.id)}
                      className="font-mono text-xs text-primary hover:underline"
                    >
                      {invoice.invoiceNumber}
                    </button>
                    <span className="rounded-xs bg-surface-sunken px-1.5 py-0.5 text-xs text-text-muted">
                      {invoice.invoiceType}
                    </span>
                  </div>
                </div>

                <div className="text-right">
                  <p className="text-sm font-semibold tnum text-text">{formatMoney(due)}</p>
                  <p className="text-xs text-text-muted">
                    of {formatMoney(total)}
                    {invoice.status === 'partially_paid' ? ' · part paid' : ''}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setSelectedInvoiceId(invoice.id)}
                  >
                    Details
                  </Button>
                  {canCollect ? <TakePayment invoiceId={invoice.id} due={due} /> : null}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {canRaise ? <RaiseChargeForm patients={patients} tariffOptions={tariffOptions} /> : null}

      {closed.length > 0 ? (
        <section className="rounded-lg border border-border/80 bg-surface shadow-card">
          <button
            type="button"
            onClick={() => setShowClosed((value) => !value)}
            className="flex w-full items-center justify-between border-b border-border/70 px-4 py-3 text-sm font-semibold text-text"
          >
            <span>Closed invoices ({closed.length}) — paid &amp; void</span>
            {showClosed ? (
              <ChevronUp aria-hidden="true" className="size-4" />
            ) : (
              <ChevronDown aria-hidden="true" className="size-4" />
            )}
          </button>
          {showClosed ? (
            <div className="divide-y divide-border">
              {closed.map((invoice) => (
                <div
                  key={invoice.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-3 py-2"
                >
                  <div>
                    <Link
                      to="/patients/$id"
                      params={{ id: invoice.patientId }}
                      className="text-sm text-primary hover:underline"
                    >
                      {nameFor(invoice.patientId)}
                    </Link>
                    <button
                      type="button"
                      onClick={() => setSelectedInvoiceId(invoice.id)}
                      className="block font-mono text-xs text-text-muted hover:underline"
                    >
                      {invoice.invoiceNumber}
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm tnum text-text">
                      {formatMoney(invoice.totalMinor)}
                    </span>
                    <span
                      className={cn(
                        'rounded-xs px-1.5 py-0.5 text-xs',
                        invoice.status === 'void'
                          ? 'bg-danger-soft text-danger-fg'
                          : 'bg-success-soft text-success-fg',
                      )}
                    >
                      {invoice.status}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </section>
      ) : null}

      <section className="rounded-lg border border-border/80 bg-surface shadow-card">
        <h2 className="flex items-center gap-2 border-b border-border/70 px-4 py-3 text-sm font-semibold text-text">
          <Receipt aria-hidden="true" className="size-4" />
          Receipts ({payments.length})
        </h2>
        <div className="divide-y divide-border">
          {payments.length === 0 ? (
            <p className="px-3 py-8 text-center text-sm text-text-muted">No payments yet.</p>
          ) : null}
          {payments.slice(0, receiptLimit).map((payment) => {
            const reversed = payments.some((other) => other.reversalOfPaymentId === payment.id);
            return (
              <ReceiptRow
                key={payment.id}
                payment={payment}
                patientName={payment.payerPatientId ? nameFor(payment.payerPatientId) : 'Household'}
                canReverse={canCollect && !payment.reversalOfPaymentId && !reversed}
                reversed={reversed}
                onPrint={() => printReceiptFor(payment)}
              />
            );
          })}
        </div>
        {payments.length > receiptLimit ? (
          <div className="border-t border-border p-2 text-center">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setReceiptLimit((limit) => limit + RECEIPTS_PER_PAGE)}
            >
              Show more receipts ({payments.length - receiptLimit} remaining)
            </Button>
          </div>
        ) : null}
      </section>
    </div>
  );
}

function InvoiceDetail({
  invoice,
  patientName,
  householdName,
  charges,
  allocations,
  payments,
  canVoid,
  facility,
  onClose,
}: {
  invoice: InvoiceRow;
  patientName: string;
  householdName: string | null;
  charges: ChargeRow[];
  allocations: AllocationRow[];
  payments: PaymentRow[];
  canVoid: boolean;
  facility: { name?: string; address?: string; phone?: string };
  onClose: () => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const active = charges.filter((charge) => charge.status === 'active');
  const chargeIds = new Set(active.map((charge) => charge.id));
  const paid = allocations
    .filter((allocation) => chargeIds.has(allocation.chargeId))
    .reduce((sum, allocation) => sum + allocation.amountMinor, 0);
  const total = active.reduce((sum, charge) => sum + charge.amountMinor, 0);
  const balance = total - paid;

  const appliedByPayment = new Map<string, number>();
  for (const allocation of allocations) {
    if (!chargeIds.has(allocation.chargeId)) continue;
    appliedByPayment.set(
      allocation.paymentId,
      (appliedByPayment.get(allocation.paymentId) ?? 0) + allocation.amountMinor,
    );
  }
  const applied = [...appliedByPayment.entries()]
    .map(([paymentId, amountMinor]) => ({
      payment: payments.find((payment) => payment.id === paymentId),
      amountMinor,
    }))
    .filter((entry): entry is { payment: PaymentRow; amountMinor: number } =>
      Boolean(entry.payment),
    );

  const printInvoice = () =>
    printInvoiceDocument({
      invoice,
      patientName,
      charges,
      paidMinor: paid,
      balanceMinor: Math.max(0, balance),
      facility,
    });

  const voidNow = async () => {
    setBusy(true);
    try {
      await voidInvoice(invoice.id, reason);
      toast.success(`Invoice ${invoice.invoiceNumber} voided.`);
      setReason('');
      onClose();
    } catch (error) {
      toast.error(humanError(error, 'Could not void the invoice.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-md border border-primary/30 bg-surface">
      <div className="flex items-start justify-between gap-3 border-b border-border bg-surface-sunken px-4 py-2.5">
        <div>
          <h2 className="text-sm font-medium text-text">Invoice details</h2>
          <p className="font-mono text-xs text-text-muted">{invoice.invoiceNumber}</p>
        </div>
        <Button size="sm" variant="ghost" onClick={onClose}>
          <X aria-hidden="true" className="size-4" />
          Close
        </Button>
      </div>

      <div className="space-y-4 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3 text-sm">
          <div>
            <p className="text-text">{patientName}</p>
            <p className="text-xs text-text-muted">
              {invoice.invoiceType} · issued {new Date(invoice.issuedAt).toLocaleString()}
            </p>
            {householdName ? (
              <p className="text-xs text-text-muted">Billed to household: {householdName}</p>
            ) : null}
          </div>
          <span
            className={cn(
              'rounded-xs px-2 py-0.5 text-xs font-medium',
              invoice.status === 'void'
                ? 'bg-danger-soft text-danger-fg'
                : invoice.status === 'paid'
                  ? 'bg-success-soft text-success-fg'
                  : 'bg-warning-soft text-warning-fg',
            )}
          >
            {invoice.status.replaceAll('_', ' ')}
          </span>
        </div>

        {invoice.status === 'void' ? (
          <p className="rounded-sm bg-danger-soft px-3 py-2 text-xs text-danger-fg">
            Voided {invoice.voidedAt ? new Date(invoice.voidedAt).toLocaleString() : ''} —{' '}
            {invoice.voidReason ?? 'no reason recorded'}
          </p>
        ) : null}

        <div className="overflow-x-auto rounded-sm border border-border">
          <table className="w-full min-w-[32rem] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-border bg-surface-sunken text-xs uppercase tracking-wide text-text-muted">
                <th className="px-3 py-1.5 font-medium">Item</th>
                <th className="px-3 py-1.5 text-right font-medium">Qty</th>
                <th className="px-3 py-1.5 text-right font-medium">Unit</th>
                <th className="px-3 py-1.5 text-right font-medium">Amount</th>
              </tr>
            </thead>
            <tbody>
              {charges.map((charge) => (
                <tr key={charge.id} className="border-b border-border last:border-b-0">
                  <td className="px-3 py-1.5">
                    <span
                      className={
                        charge.status === 'void' ? 'text-text-muted line-through' : 'text-text'
                      }
                    >
                      {charge.description}
                    </span>
                    <span className="ml-1.5 text-xs text-text-muted">{charge.chargeType}</span>
                  </td>
                  <td className="px-3 py-1.5 text-right tnum text-text-subtle">
                    {charge.quantity}
                  </td>
                  <td className="px-3 py-1.5 text-right tnum text-text-subtle">
                    {formatMoney(charge.unitPriceMinor)}
                  </td>
                  <td className="px-3 py-1.5 text-right tnum text-text">
                    {formatMoney(charge.amountMinor)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="ml-auto max-w-xs space-y-1 text-sm">
          <div className="flex justify-between gap-4">
            <span className="text-text-muted">Total</span>
            <span className="tnum text-text">{formatMoney(total)}</span>
          </div>
          <div className="flex justify-between gap-4">
            <span className="text-text-muted">Paid</span>
            <span className="tnum text-text">{formatMoney(paid)}</span>
          </div>
          <div className="flex justify-between gap-4 border-t border-border pt-1 font-semibold">
            <span className="text-text">Balance</span>
            <span className="tnum text-text">
              {formatMoney(invoice.status === 'void' ? 0 : Math.max(0, balance))}
            </span>
          </div>
        </div>

        {applied.length > 0 ? (
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted">
              Payments applied
            </h3>
            <ul className="mt-1 space-y-1">
              {applied.map(({ payment, amountMinor }) => (
                <li key={payment.id} className="flex justify-between gap-3 text-xs">
                  <span className="font-mono text-text-muted">
                    {payment.receiptNumber}
                    {payment.reversalOfPaymentId ? ' (reversal)' : ''}
                  </span>
                  <span className="tnum text-text">{formatMoney(amountMinor)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="flex flex-wrap items-end gap-2 border-t border-border pt-3">
          <Button size="sm" variant="secondary" onClick={printInvoice}>
            <Printer aria-hidden="true" className="size-3.5" />
            Print invoice
          </Button>
          {canVoid && invoice.status !== 'void' ? (
            <>
              <label className="flex min-w-[12rem] flex-1 flex-col gap-1">
                <span className="text-xs text-text-muted">Void reason</span>
                <Input
                  size="sm"
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  placeholder="e.g. Duplicate charge"
                />
              </label>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy || !reason.trim() || paid > 0}
                onClick={() => void voidNow()}
              >
                {busy ? <Loader2 aria-hidden="true" className="size-3.5 animate-spin" /> : null}
                Void invoice
              </Button>
              {paid > 0 ? (
                <p className="w-full text-xs text-warning-fg">
                  Reverse the payments on this invoice before voiding it.
                </p>
              ) : null}
            </>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function ReceiptRow({
  payment,
  patientName,
  canReverse,
  reversed,
  onPrint,
}: {
  payment: PaymentRow;
  patientName: string;
  canReverse: boolean;
  reversed: boolean;
  onPrint: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const reverseNow = async () => {
    setBusy(true);
    try {
      await reversePayment(payment.id, reason);
      toast.success(`Reversed ${payment.receiptNumber}.`);
      setOpen(false);
      setReason('');
    } catch (error) {
      toast.error(humanError(error, 'Could not reverse the payment.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-mono text-xs text-text-muted">{payment.receiptNumber}</p>
          <p className="text-xs text-text-subtle">
            {patientName} · {new Date(payment.paidAt).toLocaleString()} ·{' '}
            {payment.paymentMethod.replaceAll('_', ' ')}
            {payment.reversalOfPaymentId ? ' · reversal' : ''}
            {reversed ? ' · reversed' : ''}
          </p>
          {payment.reversalReason || payment.notes ? (
            <p className="text-xs text-text-muted">{payment.reversalReason ?? payment.notes}</p>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <div className="text-right">
            <p
              className={cn(
                'text-sm tnum',
                payment.amountMinor < 0 ? 'text-danger-fg' : 'text-text',
              )}
            >
              {formatMoney(payment.amountMinor)}
            </p>
            <p className="text-xs text-text-muted">{payment.syncState}</p>
          </div>
          <Button size="sm" variant="ghost" onClick={onPrint} aria-label="Print receipt">
            <Printer aria-hidden="true" className="size-3.5" />
          </Button>
          {canReverse ? (
            <Button size="sm" variant="ghost" onClick={() => setOpen((value) => !value)}>
              <RotateCcw aria-hidden="true" className="size-3.5" />
              Reverse
            </Button>
          ) : null}
        </div>
      </div>
      {open ? (
        <div className="mt-2 flex flex-wrap items-end gap-2 rounded-sm bg-surface-sunken p-2">
          <label className="flex min-w-[12rem] flex-1 flex-col gap-1">
            <span className="text-xs text-text-muted">Reversal reason</span>
            <Input
              size="sm"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Why is this payment being reversed?"
            />
          </label>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy || !reason.trim()}
            onClick={() => void reverseNow()}
          >
            {busy ? <Loader2 aria-hidden="true" className="size-3.5 animate-spin" /> : null}
            Confirm reversal
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function RaiseChargeForm({
  patients,
  tariffOptions,
}: {
  patients: Array<{ id: string; firstName: string; surname: string; householdId: string | null }>;
  tariffOptions: TariffOption[];
}) {
  const [patientId, setPatientId] = useState('');
  const [tariffCode, setTariffCode] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [billToHousehold, setBillToHousehold] = useState(false);
  const [busy, setBusy] = useState(false);

  const selectedPatient = patients.find((patient) => patient.id === patientId);
  const sortedPatients = [...patients].sort((a, b) =>
    `${a.surname} ${a.firstName}`.localeCompare(`${b.surname} ${b.firstName}`),
  );

  const raised = async () => {
    setBusy(true);
    try {
      const invoice = await raiseTariffCharge({
        patientId,
        tariffCode,
        quantity: Number(quantity),
        billToHousehold,
      });
      toast.success(`Invoice ${invoice.invoiceNumber} raised · ${formatMoney(invoice.totalMinor)}`);
      setTariffCode('');
      setQuantity('1');
      setBillToHousehold(false);
    } catch (error) {
      toast.error(humanError(error, 'Could not raise the charge.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-lg border border-border/80 bg-surface shadow-card">
      <h2 className="flex items-center gap-2 border-b border-border/70 px-4 py-3 text-sm font-semibold text-text">
        <Plus aria-hidden="true" className="size-4" />
        Raise a charge from the tariff list
      </h2>
      <div className="grid gap-3 p-3 sm:grid-cols-2 lg:grid-cols-5">
        <FormField label="Patient">
          {(field) => (
            <select
              id={field.id}
              value={patientId}
              onChange={(event) => {
                setPatientId(event.target.value);
                setBillToHousehold(false);
              }}
              className="h-9 w-full rounded-md border border-border-strong bg-surface shadow-xs px-2 text-sm text-text"
            >
              <option value="">Choose patient…</option>
              {sortedPatients.map((patient) => (
                <option key={patient.id} value={patient.id}>
                  {patient.surname}, {patient.firstName}
                </option>
              ))}
            </select>
          )}
        </FormField>

        <FormField label="Charge">
          {(field) => (
            <select
              id={field.id}
              value={tariffCode}
              onChange={(event) => setTariffCode(event.target.value)}
              className="h-9 w-full rounded-md border border-border-strong bg-surface shadow-xs px-2 text-sm text-text"
            >
              <option value="">Choose tariff…</option>
              {tariffOptions.map((option) => (
                <option key={option.code} value={option.code}>
                  {option.category} · {option.name} — {formatMoney(option.priceMinor)}
                </option>
              ))}
            </select>
          )}
        </FormField>

        <FormField label="Quantity">
          {(field) => (
            <Input
              id={field.id}
              inputMode="numeric"
              value={quantity}
              onChange={(event) => setQuantity(event.target.value)}
            />
          )}
        </FormField>

        <div className="flex flex-col justify-end gap-3">
          <label className="flex items-center gap-2 text-sm text-text">
            <input
              type="checkbox"
              checked={billToHousehold}
              disabled={!selectedPatient?.householdId}
              onChange={(event) => setBillToHousehold(event.target.checked)}
            />
            Bill to household
          </label>
          {!selectedPatient?.householdId ? (
            <span className="text-xs text-text-muted">No household linked</span>
          ) : null}
        </div>

        <div className="flex items-end">
          <Button
            className="w-full"
            disabled={busy || !patientId || !tariffCode || Number(quantity) <= 0}
            onClick={() => void raised()}
          >
            {busy ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : null}
            Raise invoice
          </Button>
        </div>
      </div>
    </section>
  );
}

function TakePayment({ invoiceId, due }: { invoiceId: string; due: number }) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<'cash' | 'transfer' | 'pos_card'>('cash');
  const [busy, setBusy] = useState(false);

  const minor = Math.round(Number(amount) * 100);

  const pay = async () => {
    setBusy(true);
    try {
      const payment = await takePayment({
        invoiceId,
        amountMinor: minor,
        method,
      });
      toast.success(`Paid ${formatMoney(payment.amountMinor)} · ${payment.receiptNumber}`);
      setOpen(false);
      setAmount('');
    } catch (error) {
      toast.error(humanError(error, 'Could not take the payment.'));
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <Button size="sm" onClick={() => setOpen(true)}>
        Take payment
      </Button>
    );
  }

  return (
    <div className="flex flex-wrap items-end gap-2">
      <label className="flex flex-col gap-1">
        <span className="text-xs text-text-muted">Amount (₦)</span>
        <Input
          size="sm"
          autoFocus
          inputMode="decimal"
          value={amount}
          placeholder={(due / 100).toFixed(2)}
          onChange={(e) => setAmount(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && minor > 0) void pay();
          }}
          className="w-28"
        />
      </label>
      <select
        value={method}
        onChange={(e) => setMethod(e.target.value as typeof method)}
        className="h-8 rounded-md border border-border-strong bg-surface shadow-xs px-2 text-sm text-text"
        aria-label="Payment method"
      >
        <option value="cash">Cash</option>
        <option value="transfer">Transfer</option>
        <option value="pos_card">POS</option>
      </select>
      <Button size="sm" onClick={() => void pay()} disabled={busy || minor <= 0 || minor > due}>
        {busy ? <Loader2 aria-hidden="true" className="size-3.5 animate-spin" /> : null}
        Pay
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
        Cancel
      </Button>
      {minor > due ? (
        <span className={cn('text-xs text-danger')}>More than the balance</span>
      ) : null}
    </div>
  );
}
