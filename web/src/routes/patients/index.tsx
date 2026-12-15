import { useMemo, useState } from 'react';
import { createRoute, Link, useNavigate } from '@tanstack/react-router';
import { useLiveQuery } from 'dexie-react-hooks';
import { Plus, Search, Users } from 'lucide-react';
import { Route as rootRoute } from '@/routes/__root';
import { db } from '@/db';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { initials } from '@/lib/branding';
import { useSession } from '@/features/auth/session';
import { hasAnyRole } from '@/features/auth/roles';

/**
 * The patient list.
 *
 * Reads DEXIE, not the server. Every registered patient is already on the
 * device — that is the architecture — so a list that waits for a network round
 * trip would be slower and would simply fail offline.
 *
 * Ctrl+K now opens the global command palette, which searches this same local
 * register and jumps straight to a patient from any screen. This box remains for
 * filtering the list in place while working through search results.
 */
export const Route = createRoute({
  getParentRoute: () => rootRoute,
  path: '/patients',
  component: PatientListPage,
});

function PatientListPage() {
  const navigate = useNavigate();
  const roles = useSession((s) => s.user?.roles ?? []);
  const canRegister = hasAnyRole(roles, ['front_desk', 'nurse', 'doctor', 'admin']);
  const canRegisterFamily = hasAnyRole(roles, ['front_desk', 'admin']);
  const [term, setTerm] = useState('');

  const patients = useLiveQuery(() => db.patients.orderBy('updatedAt').reverse().toArray(), [], []);

  const visible = useMemo(() => {
    const needle = term.trim().toLowerCase();
    if (!needle) return patients.slice(0, 200);

    return patients
      .filter((p) => {
        const haystack = [
          p.firstName,
          p.middleName ?? '',
          p.surname,
          p.patientNumber,
          p.phone ?? '',
        ]
          .join(' ')
          .toLowerCase();
        return haystack.includes(needle);
      })
      .slice(0, 200);
  }, [patients, term]);

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-text">Patients</h1>
          <p className="mt-1 text-sm text-text-muted">
            <span className="tnum">{patients.length}</span> registered on this device
            {term ? (
              <>
                {' '}
                · <span className="tnum">{visible.length}</span> matching
              </>
            ) : null}
          </p>
        </div>
        {canRegister ? (
          <div className="flex flex-wrap gap-2">
            {canRegisterFamily ? (
              <Button variant="secondary" onClick={() => void navigate({ to: '/patients/family' })}>
                Register family
              </Button>
            ) : null}
            <Button onClick={() => void navigate({ to: '/patients/new' })}>
              <Plus aria-hidden="true" className="size-4" />
              Register patient
            </Button>
          </div>
        ) : null}
      </header>

      <div className="rounded-lg border border-border/80 bg-surface/90 p-3 shadow-card backdrop-blur-sm">
        <div className="relative">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-muted"
          />
          <Input
            value={term}
            onChange={(event) => setTerm(event.target.value)}
            placeholder="Search name, number or phone…"
            aria-label="Search patients"
            className="border-border bg-surface pl-9 shadow-none"
          />
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-border/80 bg-surface shadow-card">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[32rem] border-collapse text-left">
            <caption className="sr-only">Patients registered on this device</caption>
            <thead>
              <tr className="border-b border-border bg-surface-sunken/70 text-[11px] font-semibold uppercase tracking-[0.08em] text-text-muted">
                <th scope="col" className="px-4 py-3">
                  Patient
                </th>
                <th scope="col" className="px-4 py-3">
                  Age / sex
                </th>
                <th scope="col" className="px-4 py-3">
                  Phone
                </th>
                <th scope="col" className="px-4 py-3">
                  State
                </th>
              </tr>
            </thead>
            <tbody>
              {visible.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-4 py-14">
                    <div className="flex flex-col items-center justify-center gap-2 text-center">
                      <span className="grid size-10 place-items-center rounded-full bg-surface-sunken text-text-muted">
                        <Users aria-hidden="true" className="size-5" />
                      </span>
                      <p className="text-sm font-medium text-text">
                        {patients.length === 0 ? 'No patients yet' : 'No matching patients'}
                      </p>
                      <p className="max-w-sm text-xs text-text-muted">
                        {patients.length === 0
                          ? 'Use “Register patient” to add the first record on this device.'
                          : 'Try a different name, patient number or phone number.'}
                      </p>
                    </div>
                  </td>
                </tr>
              ) : null}

              {visible.map((patient) => (
                <tr
                  key={patient.id}
                  className="border-b border-border/70 last:border-b-0 hover:bg-spring-50/30"
                >
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-spring-50 text-xs font-semibold text-spring-800 ring-1 ring-spring-200/70">
                        {initials(`${patient.firstName} ${patient.surname}`)}
                      </span>
                      <div className="min-w-0">
                        <Link
                          to="/patients/$id"
                          params={{ id: patient.id }}
                          className="text-sm font-semibold text-text transition-colors duration-100 hover:text-primary"
                        >
                          {patient.firstName} {patient.surname}
                        </Link>
                        <p className="font-mono text-[11px] text-text-muted">
                          {patient.patientNumber}
                        </p>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-sm text-text-subtle">
                    {formatAge(patient.ageYears, patient.ageMonths)} · {patient.gender}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-text-subtle">
                    {patient.phone ?? '—'}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium capitalize ring-1 ring-inset',
                        patient.syncState === 'synced' &&
                          'bg-success-soft text-success-fg ring-success/15',
                        patient.syncState === 'pending' &&
                          'bg-primary-soft text-primary-fg ring-primary-200/70',
                        patient.syncState === 'conflict' &&
                          'bg-danger-soft text-danger-fg ring-danger/15',
                      )}
                    >
                      <span
                        aria-hidden="true"
                        className={cn(
                          'size-1.5 rounded-full',
                          patient.syncState === 'synced' && 'bg-success',
                          patient.syncState === 'pending' && 'bg-primary',
                          patient.syncState === 'conflict' && 'bg-danger',
                        )}
                      />
                      {patient.syncState}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function formatAge(years: number | null, months: number | null): string {
  if (months !== null && months < 24) return `${months} mo`;
  if (years !== null) return `${years} yr`;
  return '—';
}
