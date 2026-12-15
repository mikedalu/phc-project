import type { ReactNode } from 'react';
import { createRoute, Link, useNavigate } from '@tanstack/react-router';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowRight,
  ArrowUpRight,
  Banknote,
  BedDouble,
  ClipboardList,
  FileText,
  FlaskConical,
  History,
  Pill,
  Search,
  Stethoscope,
  TriangleAlert,
  UserPlus,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { Route as rootRoute } from '@/routes/__root';
import { db } from '@/db';
import { Button } from '@/components/ui/button';
import { useSession } from '@/features/auth/session';
import { hasAnyRole, type AppRole } from '@/features/auth/roles';
import { useCommandPalette } from '@/features/ui/commandPalette';
import { HOSPITAL } from '@/lib/branding';
import { cn } from '@/lib/cn';

/**
 * The shift dashboard.
 *
 * Every number is a live Dexie query, so the screen is correct with no network
 * and updates the instant a colleague saves on this workstation. The layout is
 * deliberately a cockpit rather than a welcome page: the first screen of a
 * shift answers "what needs doing now?" before it says hello.
 */
export const Route = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: DashboardPage,
});

type RoutePath =
  | '/patients'
  | '/patients/new'
  | '/queue'
  | '/lab'
  | '/pharmacy'
  | '/billing'
  | '/ward'
  | '/referrals/new'
  | '/admin/activity';

interface RoleFocus {
  to: RoutePath;
  label: string;
  description: string;
  shortcut: string;
  icon: LucideIcon;
}

const QUEUE_ROLES: AppRole[] = ['front_desk', 'nurse', 'doctor', 'admin'];
const REGISTER_ROLES: AppRole[] = ['front_desk', 'admin'];

function DashboardPage() {
  const user = useSession((s) => s.user);
  const navigate = useNavigate();
  const openPalette = useCommandPalette((state) => state.openPalette);

  const queue = useLiveQuery(
    () => db.encounters.filter((e) => e.status === 'active').toArray(),
    [],
    [],
  );
  const patients = useLiveQuery(() => db.patients.count(), [], 0);
  const invoices = useLiveQuery(() => db.invoices.toArray(), [], []);
  const orders = useLiveQuery(() => db.lab_orders.toArray(), [], []);
  const prescriptions = useLiveQuery(() => db.prescriptions.toArray(), [], []);
  const admissions = useLiveQuery(() => db.admissions.toArray(), [], []);
  const charges = useLiveQuery(() => db.charges.toArray(), [], []);
  const allocations = useLiveQuery(() => db.payment_allocations.toArray(), [], []);

  const waitingVitals = queue.filter((e) => e.workflowStage === 'registered').length;
  const waitingDoctor = queue.filter((e) =>
    ['vitals_done', 'awaiting_doctor'].includes(e.workflowStage),
  ).length;
  const inConsultation = queue.filter((e) => e.workflowStage === 'in_consultation').length;
  const doctorQueue = waitingDoctor + inConsultation;

  const toCollect = orders.filter((o) => o.status === 'ordered').length;
  const awaitingResult = orders.filter((o) => o.status === 'collected').length;
  const pendingLabs = toCollect + awaitingResult;

  const toDispense = prescriptions.filter((p) => p.status === 'paid').length;
  const awaitingPayment = prescriptions.filter((p) => p.status === 'pending_payment').length;

  const inpatients = admissions.filter((a) => a.status === 'admitted').length;
  const unpaid = invoices.filter(
    (i) => i.status === 'unpaid' || i.status === 'partially_paid',
  ).length;

  const settledChargeIDs = new Set(allocations.map((a) => a.chargeId));
  const outstandingMinor = charges
    .filter((c) => c.status === 'active' && !settledChargeIDs.has(c.id))
    .reduce((sum, c) => sum + c.amountMinor, 0);

  const roles = user?.roles ?? [];
  const can = (wanted: AppRole[]) => hasAnyRole(roles, wanted);
  const canQueue = can(QUEUE_ROLES);
  const canRegister = can(REGISTER_ROLES);
  const canEmergency = can(['front_desk', 'nurse', 'doctor', 'admin']);
  const focus = focusFor(roles);
  const FocusIcon = focus.icon;
  const canLab = can(['lab_scientist', 'doctor', 'nurse', 'admin']);
  const canPharmacy = can(['pharmacist', 'doctor', 'nurse', 'admin']);
  const canBilling = can(['cashier', 'front_desk', 'accountant', 'admin']);
  const canWard = can(['nurse', 'doctor', 'admin']);

  const pulse = [
    ...(canQueue
      ? [
          {
            label: 'Active triage',
            value: waitingVitals,
            detail: 'registered, awaiting vitals',
            to: '/queue' as RoutePath,
            icon: Stethoscope,
            tone: 'spring' as const,
          },
          {
            label: 'Doctor queue',
            value: doctorQueue,
            detail: `${waitingDoctor} waiting · ${inConsultation} in consultation`,
            to: '/queue' as RoutePath,
            icon: ClipboardList,
            tone: 'info' as const,
          },
        ]
      : []),
    ...(canLab
      ? [
          {
            label: 'Pending labs',
            value: pendingLabs,
            detail: `${toCollect} to collect · ${awaitingResult} to result`,
            to: '/lab' as RoutePath,
            icon: FlaskConical,
            tone: 'warning' as const,
          },
        ]
      : []),
    ...(canWard
      ? [
          {
            label: 'Inpatients',
            value: inpatients,
            detail: 'currently admitted',
            to: '/ward' as RoutePath,
            icon: BedDouble,
            tone: 'neutral' as const,
          },
        ]
      : []),
    ...(canPharmacy
      ? [
          {
            label: 'Ready to dispense',
            value: toDispense,
            detail: `${awaitingPayment} awaiting payment`,
            to: '/pharmacy' as RoutePath,
            icon: Pill,
            tone: 'info' as const,
          },
        ]
      : []),
    ...(canBilling
      ? [
          {
            label: 'Unpaid invoices',
            value: unpaid,
            detail: `${formatMoney(outstandingMinor)} outstanding`,
            to: '/billing' as RoutePath,
            icon: Banknote,
            tone: 'warning' as const,
          },
        ]
      : []),
  ];

  const departments: Department[] = [
    {
      name: 'Reception',
      description: 'Quick intake & registration',
      to: '/patients/new',
      icon: ClipboardList,
      roles: REGISTER_ROLES,
    },
    {
      name: 'Outpatient',
      description: 'Triage, vitals & consultations',
      to: '/queue',
      icon: Stethoscope,
      roles: QUEUE_ROLES,
      badge: doctorQueue,
    },
    {
      name: 'Laboratory',
      description: 'Specimens & results',
      to: '/lab',
      icon: FlaskConical,
      roles: ['lab_scientist', 'doctor', 'nurse', 'admin'],
      badge: pendingLabs,
    },
    {
      name: 'Pharmacy',
      description: 'Dispense & verify',
      to: '/pharmacy',
      icon: Pill,
      roles: ['pharmacist', 'doctor', 'nurse', 'admin'],
      badge: toDispense,
    },
    {
      name: 'Cashier',
      description: 'Billing & POS',
      to: '/billing',
      icon: Banknote,
      roles: ['cashier', 'front_desk', 'accountant', 'admin'],
      badge: unpaid,
    },
    {
      name: 'Inpatient',
      description: 'Ward rounds & admissions',
      to: '/ward',
      icon: BedDouble,
      roles: ['nurse', 'doctor', 'admin'],
      badge: inpatients,
    },
    {
      name: 'Referrals',
      description: 'Digital referrals with QR',
      to: '/referrals/new',
      icon: FileText,
      roles: ['doctor', 'nurse', 'admin'],
    },
    {
      name: 'Admin logs',
      description: 'Audit trail & activity',
      to: '/admin/activity',
      icon: History,
      roles: ['admin'],
    },
  ];

  const visibleDepartments = departments.filter((department) => can(department.roles));

  const secondary =
    focus.to !== '/patients/new' && canRegister
      ? {
          label: 'Register patient',
          icon: UserPlus,
          onClick: () => void navigate({ to: '/patients/new' }),
        }
      : focus.to !== '/queue' && canQueue
        ? {
            label: 'Start triage',
            icon: Stethoscope,
            onClick: () => void navigate({ to: '/queue' }),
          }
        : {
            label: 'Find a patient',
            icon: Users,
            onClick: () => void navigate({ to: '/patients' }),
          };
  const SecondaryIcon = secondary.icon;

  return (
    <div className="space-y-8">
      {/* ── Shift command banner ─────────────────────────────────────── */}
      <section className="relative overflow-hidden rounded-xl border border-border/80 bg-surface/90 p-5 shadow-card backdrop-blur-sm sm:p-7">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-1 bg-linear-to-r from-spring-600 via-spring-400 to-info"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-24 -top-24 size-80 rounded-full bg-spring-100/60 blur-3xl"
        />
        <div className="relative">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.12em] text-spring-800">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-spring-500" />
              {HOSPITAL.name}
            </p>
            <p className="text-xs font-medium text-text-muted">{todayLabel()}</p>
          </div>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight text-text sm:text-4xl">
            {greeting()}, {user?.displayName ?? 'there'}.
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-text-muted">
            <span className="tnum">{patients}</span> patient{patients === 1 ? '' : 's'} on this
            workstation
            {canQueue ? (
              <>
                {' '}
                · <span className="tnum">{queue.length}</span> open visit
                {queue.length === 1 ? '' : 's'}
              </>
            ) : null}{' '}
            · everything below is live from this device
          </p>

          <div className="mt-6 flex flex-col gap-3 xl:flex-row xl:items-center">
            <button
              type="button"
              onClick={openPalette}
              className={cn(
                'group flex min-h-11 w-full max-w-xl items-center gap-3 rounded-lg',
                'border border-border-strong bg-surface px-4 text-left shadow-xs',
                'transition-all duration-100 hover:border-spring-600 hover:shadow-sm',
              )}
            >
              <Search aria-hidden="true" className="size-4 shrink-0 text-text-muted" />
              <span className="flex-1 truncate text-sm text-text-muted">
                Search patient ID, phone or name…
              </span>
              <kbd className="hidden rounded-sm border border-border bg-surface-sunken px-1.5 py-0.5 font-mono text-[11px] text-text-muted sm:inline">
                Ctrl K
              </kbd>
            </button>

            <div className="flex flex-wrap gap-2">
              <Button onClick={() => void navigate({ to: focus.to })}>
                <FocusIcon aria-hidden="true" className="size-4" />
                {focus.label}
                <kbd className="ml-1 hidden rounded-sm bg-white/15 px-1.5 py-0.5 font-mono text-[11px] text-white/90 lg:inline">
                  {focus.shortcut}
                </kbd>
              </Button>
              <Button variant="secondary" onClick={secondary.onClick}>
                <SecondaryIcon aria-hidden="true" className="size-4" />
                {secondary.label}
              </Button>
              {canEmergency ? (
                <Button
                  variant="secondary"
                  onClick={() =>
                    void navigate({ to: '/patients/new', search: { emergency: true } })
                  }
                >
                  <TriangleAlert aria-hidden="true" className="size-4 text-danger" />
                  Emergency check-in
                </Button>
              ) : null}
            </div>
          </div>

          <p className="mt-3 text-xs text-text-muted">{focus.description}</p>
        </div>
      </section>

      {/* ── Facility pulse ───────────────────────────────────────────── */}
      <section aria-labelledby="facility-pulse-heading">
        <SectionHeading
          id="facility-pulse-heading"
          title="Facility pulse"
          description="Live counts from this workstation's local replica"
          trailing={
            <span className="inline-flex items-center gap-1.5 rounded-full bg-success-soft px-2.5 py-1 text-xs font-medium text-success-fg ring-1 ring-inset ring-success/15">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-spring-500" />
              Live on this device
            </span>
          }
        />
        <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {pulse.map((card) => (
            <PulseCard key={card.label} {...card} />
          ))}
        </div>
      </section>

      {/* ── Department workstations ──────────────────────────────────── */}
      <section aria-labelledby="departments-heading">
        <SectionHeading
          id="departments-heading"
          title="Department workstations"
          description="Fast access to the work this facility runs on"
        />
        <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {visibleDepartments.map((department) => (
            <DepartmentTile key={department.name} department={department} />
          ))}
        </div>
      </section>

      {/* ── Queue of work that needs a human ─────────────────────────── */}
      <section
        aria-labelledby="attention-heading"
        className={cn('grid gap-4', canBilling && 'lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]')}
      >
        <div className="rounded-lg border border-border/80 bg-surface/90 p-5 shadow-card backdrop-blur-sm">
          <SectionHeading
            id="attention-heading"
            title="Needs attention"
            description="The counts staff ask about at handover"
          />
          <div className="mt-4 grid gap-2 sm:grid-cols-2">
            {canLab ? (
              <>
                <AttentionRow label="Specimens to collect" value={toCollect} to="/lab" />
                <AttentionRow label="Results to enter" value={awaitingResult} to="/lab" />
              </>
            ) : null}
            {canPharmacy ? (
              <>
                <AttentionRow label="Prescriptions ready" value={toDispense} to="/pharmacy" />
                <AttentionRow label="Prescriptions unpaid" value={awaitingPayment} to="/pharmacy" />
              </>
            ) : null}
            {canBilling ? (
              <AttentionRow label="Unpaid invoices" value={unpaid} to="/billing" />
            ) : null}
            {canQueue ? (
              <AttentionRow label="Open visits" value={queue.length} to="/queue" />
            ) : null}
          </div>
        </div>

        {canBilling ? (
          <div className="flex flex-col justify-between rounded-lg border border-border/80 bg-linear-to-br from-surface via-surface to-spring-50/70 p-5 shadow-card">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.12em] text-text-muted">
                Outstanding balance
              </p>
              <p className="mt-2 text-3xl font-semibold leading-tight tnum tracking-tight text-text">
                {formatMoney(outstandingMinor)}
              </p>
              <p className="mt-1 text-xs text-text-muted">Active charges not yet settled</p>
            </div>
            <Link
              to="/billing"
              className="mt-5 inline-flex items-center gap-1.5 self-start rounded-md bg-surface px-3 py-2 text-sm font-medium text-primary shadow-xs ring-1 ring-border transition-colors duration-100 hover:bg-primary-soft hover:ring-primary-200"
            >
              Open billing
              <ArrowRight aria-hidden="true" className="size-3.5" />
            </Link>
          </div>
        ) : null}
      </section>
    </div>
  );
}

function SectionHeading({
  id,
  title,
  description,
  trailing,
}: {
  id: string;
  title: string;
  description: string;
  trailing?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-2">
      <div>
        <h2 id={id} className="text-md font-semibold tracking-tight text-text">
          {title}
        </h2>
        <p className="mt-0.5 text-xs text-text-muted">{description}</p>
      </div>
      {trailing}
    </div>
  );
}

type PulseTone = 'spring' | 'info' | 'warning' | 'neutral';

const PULSE_TONES: Record<PulseTone, string> = {
  spring: 'bg-spring-50 text-spring-800 ring-spring-200/80',
  info: 'bg-info-soft text-info-fg ring-info/15',
  warning: 'bg-warning-soft text-warning-fg ring-warning/15',
  neutral: 'bg-surface-sunken text-text-subtle ring-border',
};

function PulseCard({
  label,
  value,
  detail,
  to,
  icon: Icon,
  tone,
}: {
  label: string;
  value: number;
  detail: string;
  to: RoutePath;
  icon: LucideIcon;
  tone: PulseTone;
}) {
  return (
    <Link
      to={to}
      className={cn(
        'group rounded-lg border border-border/80 bg-surface/90 p-4 shadow-card backdrop-blur-sm',
        'transition-all duration-150 ease-standard hover:-translate-y-0.5 hover:border-spring-300 hover:shadow-float',
      )}
    >
      <span className="flex items-start justify-between gap-3">
        <span className="text-xs font-semibold uppercase tracking-[0.1em] text-text-muted">
          {label}
        </span>
        <span
          className={cn(
            'grid size-9 place-items-center rounded-md ring-1 transition-colors duration-100',
            PULSE_TONES[tone],
          )}
        >
          <Icon aria-hidden="true" className="size-4" />
        </span>
      </span>
      <span className="mt-3 flex items-end justify-between gap-2">
        <span className="block text-3xl font-semibold leading-none tnum tracking-tight text-text">
          {value}
        </span>
        <ArrowUpRight
          aria-hidden="true"
          className="size-4 text-grey-400 opacity-0 transition-opacity duration-150 group-hover:opacity-100"
        />
      </span>
      <span className="mt-2 block text-xs tnum text-text-muted">{detail}</span>
    </Link>
  );
}

interface Department {
  name: string;
  description: string;
  to: RoutePath;
  icon: LucideIcon;
  roles: AppRole[];
  badge?: number;
}

function DepartmentTile({ department }: { department: Department }) {
  const Icon = department.icon;

  return (
    <Link
      to={department.to}
      className={cn(
        'group flex min-h-24 flex-col justify-between gap-3 rounded-lg border border-border/80 bg-surface/90 p-4',
        'shadow-card backdrop-blur-sm transition-all duration-150 ease-standard',
        'hover:-translate-y-0.5 hover:border-spring-300 hover:shadow-float',
      )}
    >
      <span className="flex items-start justify-between gap-2">
        <span className="grid size-9 place-items-center rounded-md bg-spring-50 text-spring-800 ring-1 ring-spring-200/70 transition-colors duration-100 group-hover:bg-spring-100">
          <Icon aria-hidden="true" className="size-4" />
        </span>
        {department.badge !== undefined ? (
          <span className="rounded-full bg-surface-sunken px-2 py-0.5 text-xs font-semibold tnum text-text-subtle ring-1 ring-border">
            {department.badge}
          </span>
        ) : null}
      </span>
      <span>
        <span className="flex items-center gap-1 text-sm font-semibold text-text group-hover:text-spring-900">
          {department.name}
        </span>
        <span className="mt-0.5 block text-xs text-text-muted">{department.description}</span>
      </span>
    </Link>
  );
}

function AttentionRow({ label, value, to }: { label: string; value: number; to: RoutePath }) {
  return (
    <Link
      to={to}
      className="flex items-center justify-between gap-3 rounded-md border border-border/80 bg-surface px-3 py-2.5 text-sm transition-colors duration-100 hover:border-spring-300 hover:bg-spring-50/40"
    >
      <span className="text-text-subtle">{label}</span>
      <span
        className={cn(
          'min-w-6 rounded-full px-2 py-0.5 text-center text-xs font-semibold tnum',
          value > 0 ? 'bg-warning-soft text-warning-fg' : 'bg-surface-sunken text-text-muted',
        )}
      >
        {value}
      </span>
    </Link>
  );
}

function focusFor(roles: readonly string[]): RoleFocus {
  if (roles.includes('front_desk')) {
    return {
      to: '/patients/new',
      label: 'Register a patient',
      description: 'Rapid check-in is ready. Press Alt+N from anywhere in the app.',
      shortcut: 'Alt+N',
      icon: UserPlus,
    };
  }

  if (roles.includes('nurse')) {
    return {
      to: '/queue',
      label: 'Start triage',
      description: 'The triage board is live. Press Alt+T from anywhere in the app.',
      shortcut: 'Alt+T',
      icon: Stethoscope,
    };
  }

  if (roles.includes('doctor')) {
    return {
      to: '/queue',
      label: 'Open your queue',
      description: 'Consultations waiting on this workstation are one click away.',
      shortcut: 'Alt+T',
      icon: Stethoscope,
    };
  }

  if (roles.includes('lab_scientist')) {
    return {
      to: '/lab',
      label: 'Open laboratory',
      description: 'Specimens to collect and results to enter are waiting.',
      shortcut: 'Alt+L',
      icon: FlaskConical,
    };
  }

  if (roles.includes('pharmacist')) {
    return {
      to: '/pharmacy',
      label: 'Open pharmacy',
      description: 'Prescriptions ready for dispensing are waiting.',
      shortcut: 'Alt+D',
      icon: Pill,
    };
  }

  if (roles.includes('cashier')) {
    return {
      to: '/billing',
      label: 'Open billing',
      description: 'Unpaid invoices and payments are waiting at the cashier.',
      shortcut: 'Alt+P',
      icon: Banknote,
    };
  }

  if (roles.includes('accountant')) {
    return {
      to: '/billing',
      label: 'Open billing',
      description: 'Review invoices, receipts and outstanding balances.',
      shortcut: 'Alt+P',
      icon: Banknote,
    };
  }

  if (roles.includes('admin')) {
    return {
      to: '/admin/activity',
      label: 'Review activity',
      description: 'The audit trail and facility-wide changes are available here.',
      shortcut: 'Alt+A',
      icon: History,
    };
  }

  return {
    to: '/patients',
    label: 'Find a patient',
    description: 'Search the local register by name, number or phone.',
    shortcut: 'Ctrl+K',
    icon: Users,
  };
}

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

function todayLabel(): string {
  return new Date().toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function formatMoney(minor: number): string {
  return `₦${Math.floor(minor / 100).toLocaleString()}.${String(minor % 100).padStart(2, '0')}`;
}
