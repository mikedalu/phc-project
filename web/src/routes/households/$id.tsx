import { createRoute, Link } from '@tanstack/react-router';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowLeft, Crown, UserPlus } from 'lucide-react';
import { Route as rootRoute } from '@/routes/__root';
import { db } from '@/db';
import { useSession } from '@/features/auth/session';
import { hasAnyRole } from '@/features/auth/roles';
import { formatMoney } from '@/features/billing/write';

/**
 * Household view.
 *
 * The billing party: every member, who the head is, and the balance. The balance
 * is DERIVED, never stored — it is 0 until Sprint 6 writes invoices, and the
 * screen says so rather than pretending the number is trustworthy.
 */
export const Route = createRoute({
  getParentRoute: () => rootRoute,
  path: '/households/$id',
  component: HouseholdPage,
});

function HouseholdPage() {
  const { id } = Route.useParams();
  const roles = useSession((s) => s.user?.roles ?? []);
  const canManageMembers = hasAnyRole(roles, ['front_desk', 'admin']);

  const household = useLiveQuery(() => db.households.get(id), [id]);
  const members = useLiveQuery(
    () => db.patients.where('householdId').equals(id).toArray(),
    [id],
    [],
  );
  const invoices = useLiveQuery(
    () => db.invoices.where('householdId').equals(id).toArray(),
    [id],
    [],
  );
  const charges = useLiveQuery(() => db.charges.toArray(), [], []);
  const allocations = useLiveQuery(() => db.payment_allocations.toArray(), [], []);

  const householdBalance = invoices
    .filter((invoice) => invoice.status !== 'void')
    .reduce((sum, invoice) => {
      const activeCharges = charges.filter(
        (charge) => charge.invoiceId === invoice.id && charge.status === 'active',
      );
      const chargeIds = new Set(activeCharges.map((charge) => charge.id));
      const total = activeCharges.reduce((lineSum, charge) => lineSum + charge.amountMinor, 0);
      const paid = allocations
        .filter((allocation) => chargeIds.has(allocation.chargeId))
        .reduce((lineSum, allocation) => lineSum + allocation.amountMinor, 0);
      return sum + Math.max(0, total - paid);
    }, 0);

  if (household === undefined) {
    return <p className="text-sm text-text-muted">Loading…</p>;
  }
  if (household === null) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-text">No household with that id on this device.</p>
        <Link to="/patients" className="text-sm text-primary hover:underline">
          Back to patients
        </Link>
      </div>
    );
  }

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
            {household.familyName} family
          </h1>
          <p className="mt-1 font-mono text-sm text-text-muted">{household.familyNumber}</p>
          {household.phone ? (
            <p className="mt-1 text-sm text-text-subtle">{household.phone}</p>
          ) : null}
          {household.address ? (
            <p className="text-sm text-text-subtle">{household.address}</p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canManageMembers ? (
            <Link
              to="/patients/new"
              search={{ householdId: id }}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border-strong bg-surface px-3 text-sm font-medium text-text shadow-xs transition-colors hover:bg-surface-sunken"
            >
              <UserPlus aria-hidden="true" className="size-4" />
              Add member
            </Link>
          ) : null}
          <span
            className={
              household.syncState === 'synced'
                ? 'rounded-xs bg-success-soft px-2 py-0.5 text-xs font-medium text-success-fg'
                : 'rounded-xs bg-primary-soft px-2 py-0.5 text-xs font-medium text-primary-fg'
            }
          >
            {household.syncState === 'synced' ? 'Synced to server' : 'Saved on this device'}
          </span>
        </div>
      </header>

      <section className="overflow-x-auto rounded-lg border border-border/80 bg-surface shadow-card">
        <table className="w-full min-w-[28rem] border-collapse text-left">
          <caption className="sr-only">Members of this household</caption>
          <thead>
            <tr className="border-b border-border bg-surface-sunken text-xs uppercase tracking-wide text-text-muted">
              <th scope="col" className="px-4 py-2">
                Member
              </th>
              <th scope="col" className="px-4 py-2">
                Age
              </th>
              <th scope="col" className="px-4 py-2">
                Phone
              </th>
            </tr>
          </thead>
          <tbody>
            {members.length === 0 ? (
              <tr>
                <td colSpan={3} className="px-4 py-8 text-center text-sm text-text-muted">
                  No members on this device yet.
                </td>
              </tr>
            ) : null}
            {members.map((patient) => {
              const isHead = household.headPatientId === patient.id;
              return (
                <tr key={patient.id} className="border-b border-border last:border-b-0">
                  <td className="px-4 py-2.5">
                    <Link
                      to="/patients/$id"
                      params={{ id: patient.id }}
                      className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
                    >
                      {isHead ? (
                        <Crown aria-hidden="true" className="size-3.5 text-warning" />
                      ) : null}
                      {patient.firstName} {patient.surname}
                    </Link>
                    <p className="font-mono text-xs text-text-muted">{patient.patientNumber}</p>
                  </td>
                  <td className="px-4 py-2.5 text-sm text-text-subtle">
                    {patient.ageYears ?? '—'} yr
                  </td>
                  <td className="px-4 py-2.5 font-mono text-xs text-text-subtle">
                    {patient.phone ?? '—'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <section className="rounded-lg border border-border/80 bg-surface shadow-card p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-medium text-text">Family balance</h2>
            <p className="mt-1 text-2xl font-semibold tnum text-text">
              {formatMoney(householdBalance)}
            </p>
            <p className="mt-1 text-xs text-text-muted">
              Derived from active household invoices minus payments, never stored.
            </p>
          </div>
          <Link to="/billing" className="text-sm text-primary hover:underline">
            Open billing
          </Link>
        </div>
      </section>
    </div>
  );
}
