import { useState } from 'react';
import { createRoute, useNavigate, Link } from '@tanstack/react-router';
import { useForm } from 'react-hook-form';
import { useLiveQuery } from 'dexie-react-hooks';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { AlertTriangle, ArrowLeft, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Route as rootRoute } from '@/routes/__root';
import { db } from '@/db';
import { requireAnyRole } from '@/features/auth/require-role';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/ui/form-field';
import { registerPatient, findLocalDuplicates } from '@/features/patients/write';
import { startVisit } from '@/features/queue/write';
import { VisitStartFields, type VisitStartValues } from '@/components/VisitStartFields';
import type { EncounterRow } from '@/db/types';
import type { PatientRow } from '@/db/types';
import { humanError } from '@/lib/errors';

/**
 * Registration form.
 *
 * ═══ THE AGE/DOB TOGGLE IS NOT A UI PREFERENCE ═══
 *
 * A clerk often knows "about eight" and not a birth date. Forcing a date makes
 * them invent one, and an invented date is worse than an admitted estimate —
 * it looks exact for ever. So the form asks which one they have, and the service
 * derives the other.
 *
 * Duplicates are a WARNING here, exactly as on the server: the clerk sees the
 * match, can open it, and chooses. Blocking would teach them to work around it.
 */
export const Route = createRoute({
  getParentRoute: () => rootRoute,
  path: '/patients/new',
  beforeLoad: () => requireAnyRole(['front_desk', 'nurse', 'doctor', 'admin']),
  validateSearch: (
    search: Record<string, unknown>,
  ): { emergency?: boolean; householdId?: string } => ({
    emergency:
      search.emergency === true || search.emergency === '1' || search.emergency === 'true'
        ? true
        : undefined,
    householdId:
      typeof search.householdId === 'string' && search.householdId
        ? search.householdId
        : undefined,
  }),
  component: NewPatientPage,
});

const schema = z
  .object({
    firstName: z.string().trim().min(1, 'First name is required.'),
    middleName: z.string().trim().optional(),
    surname: z.string().trim().min(1, 'Surname is required.'),
    householdId: z.string().optional(),
    gender: z.enum(['male', 'female', 'other', 'unknown']),
    ageMode: z.enum(['dob', 'age']),
    dateOfBirth: z.string().optional(),
    ageYears: z.string().optional(),
    ageMonths: z.string().optional(),
    maritalStatus: z.string().optional(),
    phone: z.string().optional(),
    address: z.string().optional(),
    addressLandmark: z.string().optional(),
    tribe: z.string().optional(),
    occupation: z.string().optional(),
    bloodGroup: z.string().optional(),
    genotype: z.string().optional(),
    allergies: z.string().optional(),
    startVisit: z.boolean().optional(),
    encounterType: z
      .enum(['opd', 'anc', 'immunisation', 'emergency', 'follow_up', 'inpatient'])
      .optional(),
    priority: z.enum(['0', '1', '2']).optional(),
    chiefComplaint: z.string().optional(),
  })
  .superRefine((values, ctx) => {
    if (values.ageMode === 'dob' && !values.dateOfBirth) {
      ctx.addIssue({ code: 'custom', path: ['dateOfBirth'], message: 'Enter a date of birth.' });
    }
    if (values.ageMode === 'age' && !values.ageYears && !values.ageMonths) {
      ctx.addIssue({
        code: 'custom',
        path: ['ageYears'],
        message: 'Enter an age in years or months.',
      });
    }
  });

type Values = z.infer<typeof schema>;

function NewPatientPage() {
  const navigate = useNavigate();
  const { emergency = false, householdId: initialHouseholdId } = Route.useSearch();
  const households = useLiveQuery(
    () => db.households.orderBy('familyName').toArray(),
    [],
    [],
  );
  const [saving, setSaving] = useState(false);
  const [duplicates, setDuplicates] = useState<PatientRow[] | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { errors },
  } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      firstName: '',
      middleName: '',
      surname: '',
      householdId: initialHouseholdId ?? '',
      gender: 'female',
      ageMode: 'dob',
      dateOfBirth: '',
      ageYears: '',
      ageMonths: '',
      maritalStatus: '',
      phone: '',
      address: '',
      addressLandmark: '',
      tribe: '',
      occupation: '',
      bloodGroup: '',
      genotype: '',
      allergies: '',
      startVisit: emergency,
      encounterType: emergency ? 'emergency' : 'opd',
      priority: emergency ? '2' : '0',
      chiefComplaint: '',
    },
  });

  const ageMode = watch('ageMode');
  const startVisitNow = Boolean(watch('startVisit'));
  const encounterType = (watch('encounterType') ?? 'opd') as EncounterRow['encounterType'];
  const priority = Number(watch('priority') ?? '0') as VisitStartValues['priority'];
  const chiefComplaint = watch('chiefComplaint') ?? '';

  const save = async (values: Values) => {
    setSaving(true);
    try {
      const row = await registerPatient({
        firstName: values.firstName,
        middleName: values.middleName || null,
        surname: values.surname,
        householdId: values.householdId || null,
        gender: values.gender,
        dateOfBirth: values.ageMode === 'dob' ? values.dateOfBirth || null : null,
        ageYears: values.ageMode === 'age' && values.ageYears ? Number(values.ageYears) : null,
        ageMonths: values.ageMode === 'age' && values.ageMonths ? Number(values.ageMonths) : null,
        maritalStatus: values.maritalStatus || null,
        phone: values.phone || null,
        altPhone: null,
        tribe: values.tribe || null,
        occupation: values.occupation || null,
        address: values.address || null,
        addressLandmark: values.addressLandmark || null,
        bloodGroup: values.bloodGroup || null,
        genotype: values.genotype || null,
        allergies: values.allergies || null,
      });

      if (values.startVisit) {
        await startVisit({
          patientId: row.id,
          householdId: row.householdId,
          encounterType: values.encounterType ?? 'opd',
          priority: Number(values.priority ?? '0') as VisitStartValues['priority'],
          chiefComplaint: values.chiefComplaint?.trim() || null,
        });
      }

      const savedMessage = navigator.onLine
        ? `Registered ${row.patientNumber}`
        : `Saved on this device as ${row.patientNumber}. It will sync when the connection returns.`;
      toast.success(
        values.startVisit ? `${savedMessage} · checked in to the queue.` : savedMessage,
      );
      await navigate(
        values.startVisit ? { to: '/queue' } : { to: '/patients/$id', params: { id: row.id } },
      );
    } catch (error) {
      toast.error(humanError(error, 'Could not register the patient.'));
      setSaving(false);
    }
  };

  /** Check duplicates first, then confirm. */
  const onSubmit = handleSubmit(async (values) => {
    const matches = await findLocalDuplicates({
      firstName: values.firstName,
      surname: values.surname,
      dateOfBirth: values.ageMode === 'dob' ? values.dateOfBirth || null : null,
      phone: values.phone || null,
    });

    if (matches.length > 0 && pendingId === null) {
      setDuplicates(matches);
      return;
    }

    await save(values);
  });

  return (
    <div className="space-y-6">
      <Link
        to="/patients"
        className="inline-flex items-center gap-1.5 text-sm text-text-muted hover:text-text"
      >
        <ArrowLeft aria-hidden="true" className="size-3.5" />
        Patients
      </Link>

      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-text">
          {emergency ? 'Emergency check-in' : 'Register a patient'}
        </h1>
        <p className="mt-1 text-sm text-text-muted">
          {emergency
            ? 'Register and add directly to the triage queue with emergency priority.'
            : 'Saved on this device first. The record syncs when a connection is available.'}
        </p>
      </header>

      {emergency ? (
        <section
          role="status"
          className="flex items-start gap-2 rounded-md border border-danger/30 bg-danger-soft p-3 text-sm text-danger-fg"
        >
          <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <p>
            Emergency check-in is pre-set to start a visit immediately at emergency priority. Add
            the chief complaint so the nurse and doctor know what to prepare.
          </p>
        </section>
      ) : null}

      {duplicates ? (
        <section role="alert" className="rounded-md border border-warning/30 bg-warning-soft p-4">
          <div className="flex items-start gap-2">
            <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning-fg" />
            <div>
              <p className="text-sm font-medium text-warning-fg">
                {duplicates.length} patient{duplicates.length === 1 ? '' : 's'} already match
              </p>
              <ul className="mt-2 space-y-1">
                {duplicates.map((match) => (
                  <li key={match.id} className="text-sm text-text-subtle">
                    <Link
                      to="/patients/$id"
                      params={{ id: match.id }}
                      className="font-medium text-primary hover:underline"
                    >
                      {match.firstName} {match.surname}
                    </Link>{' '}
                    · {match.patientNumber} · {match.dateOfBirth}
                  </li>
                ))}
              </ul>
              <div className="mt-3 flex gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setDuplicates(null);
                    setPendingId('confirmed');
                  }}
                >
                  Register anyway
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setDuplicates(null)}>
                  Cancel
                </Button>
              </div>
            </div>
          </div>
        </section>
      ) : null}

      <form
        onSubmit={onSubmit}
        noValidate
        aria-busy={saving}
        className="grid max-w-3xl gap-5 rounded-lg border border-border/80 bg-surface shadow-card p-4 sm:grid-cols-2 sm:p-6"
      >
        <FormField label="First name" required error={errors.firstName?.message}>
          {(field) => (
            <Input
              {...register('firstName')}
              id={field.id}
              aria-invalid={field.invalid}
              autoFocus
            />
          )}
        </FormField>

        <FormField label="Surname" required error={errors.surname?.message}>
          {(field) => <Input {...register('surname')} id={field.id} aria-invalid={field.invalid} />}
        </FormField>

        <FormField label="Middle name" error={errors.middleName?.message}>
          {(field) => <Input {...register('middleName')} id={field.id} />}
        </FormField>

        <FormField label="Sex" required error={errors.gender?.message}>
          {(field) => (
            <select
              {...register('gender')}
              id={field.id}
              className="h-9 w-full rounded-md border border-border-strong bg-surface shadow-xs px-3 text-md text-text"
            >
              <option value="female">Female</option>
              <option value="male">Male</option>
              <option value="other">Other</option>
              <option value="unknown">Unknown</option>
            </select>
          )}
        </FormField>

        <fieldset className="sm:col-span-2">
          <legend className="text-base font-medium text-text">Age</legend>
          <p className="mt-1 text-sm text-text-muted">
            A date of birth is better when you have it. An estimate is honest; an invented date is
            not.
          </p>

          <div className="mt-2 flex gap-4">
            <label className="flex items-center gap-2 text-sm text-text">
              <input type="radio" value="dob" {...register('ageMode')} /> Date of birth
            </label>
            <label className="flex items-center gap-2 text-sm text-text">
              <input type="radio" value="age" {...register('ageMode')} /> Age only
            </label>
          </div>

          <div className="mt-3 grid gap-4 sm:grid-cols-3">
            {ageMode === 'dob' ? (
              <FormField label="Date of birth" required error={errors.dateOfBirth?.message}>
                {(field) => (
                  <Input
                    type="date"
                    max={new Date().toISOString().slice(0, 10)}
                    {...register('dateOfBirth')}
                    id={field.id}
                    aria-invalid={field.invalid}
                  />
                )}
              </FormField>
            ) : (
              <>
                <FormField label="Years" error={errors.ageYears?.message}>
                  {(field) => (
                    <Input
                      inputMode="numeric"
                      {...register('ageYears')}
                      id={field.id}
                      aria-invalid={field.invalid}
                    />
                  )}
                </FormField>
                <FormField label="Months" hint="Under 2 years">
                  {(field) => (
                    <Input inputMode="numeric" {...register('ageMonths')} id={field.id} />
                  )}
                </FormField>
              </>
            )}
          </div>
        </fieldset>

        <FormField label="Phone">
          {(field) => <Input inputMode="tel" {...register('phone')} id={field.id} />}
        </FormField>

        <FormField label="Marital status">
          {(field) => (
            <select
              {...register('maritalStatus')}
              id={field.id}
              className="h-9 w-full rounded-md border border-border-strong bg-surface shadow-xs px-3 text-md text-text"
            >
              <option value="">—</option>
              <option value="single">Single</option>
              <option value="married">Married</option>
              <option value="divorced">Divorced</option>
              <option value="widowed">Widowed</option>
              <option value="separated">Separated</option>
            </select>
          )}
        </FormField>

        <FormField
          label="Household"
          hint="Optional — links this patient to a family for billing"
          className="sm:col-span-2"
        >
          {(field) => (
            <select
              {...register('householdId')}
              id={field.id}
              className="h-9 w-full rounded-md border border-border-strong bg-surface shadow-xs px-3 text-md text-text"
            >
              <option value="">Not in a household (independent patient)</option>
              {households.map((household) => (
                <option key={household.id} value={household.id}>
                  {household.familyName} · {household.familyNumber}
                </option>
              ))}
            </select>
          )}
        </FormField>

        <FormField label="Address">
          {(field) => <Input {...register('address')} id={field.id} />}
        </FormField>

        <FormField label="Landmark" hint="“Opposite the market gate”">
          {(field) => <Input {...register('addressLandmark')} id={field.id} />}
        </FormField>

        <FormField label="Tribe">
          {(field) => <Input {...register('tribe')} id={field.id} list="tribes" />}
        </FormField>

        <FormField label="Occupation">
          {(field) => <Input {...register('occupation')} id={field.id} />}
        </FormField>

        <FormField label="Blood group">
          {(field) => <Input {...register('bloodGroup')} id={field.id} placeholder="A+ / O−" />}
        </FormField>

        <FormField label="Genotype">
          {(field) => <Input {...register('genotype')} id={field.id} placeholder="AA / AS" />}
        </FormField>

        <FormField label="Allergies" className="sm:col-span-2">
          {(field) => <Input {...register('allergies')} id={field.id} />}
        </FormField>

        <fieldset className="rounded-sm border border-border p-4 sm:col-span-2">
          <legend className="px-1 text-base font-medium text-text">Visit check-in</legend>
          <label className="flex items-center gap-2 text-sm text-text">
            <input type="checkbox" {...register('startVisit')} />
            Start a visit now and add the patient to the queue
          </label>
          <p className="mt-1 text-sm text-text-muted">
            Leave unchecked to register the record only and start a visit later from the patient
            profile.
          </p>
          {startVisitNow ? (
            <div className="mt-4">
              <VisitStartFields
                value={{ encounterType, priority, chiefComplaint }}
                onChange={(next) => {
                  setValue('encounterType', next.encounterType);
                  setValue('priority', String(next.priority) as '0' | '1' | '2');
                  setValue('chiefComplaint', next.chiefComplaint);
                }}
              />
            </div>
          ) : null}
        </fieldset>

        <datalist id="tribes">
          <option value="Hausa" />
          <option value="Igbo" />
          <option value="Yoruba" />
          <option value="Fulani" />
          <option value="Tiv" />
          <option value="Kanuri" />
        </datalist>

        <div className="sm:col-span-2">
          <Button type="submit" size="lg" disabled={saving}>
            {saving ? (
              <>
                <Loader2 aria-hidden="true" className="size-4 animate-spin" />
                Saving…
              </>
            ) : (
              'Register patient'
            )}
          </Button>
        </div>
      </form>
    </div>
  );
}
