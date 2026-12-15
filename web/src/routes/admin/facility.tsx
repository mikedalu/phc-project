import { useEffect, useState } from 'react';
import { createRoute, redirect } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Building2, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Route as rootRoute } from '@/routes/__root';
import { db } from '@/db';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/ui/form-field';
import { ApiError } from '@/lib/api';
import { useSession } from '@/features/auth/session';
import {
  getFacility,
  updateFacility,
  type FacilitySettings,
  type FacilityUpdate,
} from '@/features/facilities/api';

/**
 * Facility configuration.
 *
 * One installation serves one health centre. This is the place the administrator
 * replaces the demo placeholders with the real facility name, code and contact
 * details. The name appears on referrals and printed documents; the code
 * prefixes every new patient, visit, invoice, receipt and referral number.
 */
export const Route = createRoute({
  getParentRoute: () => rootRoute,
  path: '/admin/facility',
  beforeLoad: () => {
    const roles = useSession.getState().user?.roles ?? [];
    if (!roles.includes('admin')) {
      throw redirect({ to: '/' });
    }
  },
  component: AdminFacilityPage,
});

const facilityKey = ['admin', 'facility'] as const;

function AdminFacilityPage() {
  const queryClient = useQueryClient();
  const {
    data: facility,
    isPending,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: facilityKey,
    queryFn: getFacility,
    staleTime: 30_000,
  });

  return (
    <div className="space-y-5">
      <header>
        <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight text-text">
          <Building2 aria-hidden="true" className="size-6" />
          Facility details
        </h1>
        <p className="mt-1 text-sm text-text-muted">
          This setup replaces demo placeholders. The name and address print on referrals and
          documents; the code prefixes every document number generated on devices.
        </p>
      </header>

      {isError ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-danger/30 bg-danger-soft p-4 text-sm text-danger-fg"
        >
          <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <div>
            <p className="font-medium">Could not load facility details.</p>
            <p className="mt-1">
              {error instanceof ApiError ? error.message : 'Check the connection and try again.'}
            </p>
            <Button variant="secondary" size="sm" className="mt-3" onClick={() => void refetch()}>
              Retry
            </Button>
          </div>
        </div>
      ) : null}

      {isPending ? (
        <div className="rounded-md border border-border bg-surface p-8 text-center">
          <Loader2 aria-hidden="true" className="mx-auto size-4 animate-spin text-text-muted" />
          <span className="sr-only">Loading facility details</span>
        </div>
      ) : null}

      {facility ? (
        <FacilityForm
          facility={facility}
          onSaved={(updated) => {
            queryClient.setQueryData(facilityKey, updated);
          }}
        />
      ) : null}
    </div>
  );
}

function FacilityForm({
  facility,
  onSaved,
}: {
  facility: FacilitySettings;
  onSaved: (updated: FacilitySettings) => void;
}) {
  const [form, setForm] = useState<FacilityUpdate>(() => ({
    name: facility.name,
    code: facility.code,
    lga: facility.lga ?? '',
    state: facility.state ?? '',
    address: facility.address ?? '',
    phone: facility.phone ?? '',
    currencyCode: facility.currencyCode,
    timezone: facility.timezone,
  }));

  useEffect(() => {
    setForm({
      name: facility.name,
      code: facility.code,
      lga: facility.lga ?? '',
      state: facility.state ?? '',
      address: facility.address ?? '',
      phone: facility.phone ?? '',
      currencyCode: facility.currencyCode,
      timezone: facility.timezone,
    });
  }, [facility]);

  const mutation = useMutation({
    mutationFn: updateFacility,
    onSuccess: async (updated) => {
      onSaved(updated);
      // Keep this device's offline metadata in step with the server without
      // waiting for the next boot-time /meta refresh.
      await db.syncMeta.bulkPut([
        { key: 'facilityName', value: updated.name },
        { key: 'facilityCode', value: updated.code },
        { key: 'facilityAddress', value: updated.address ?? '' },
        { key: 'facilityPhone', value: updated.phone ?? '' },
        { key: 'facilityLga', value: updated.lga ?? '' },
        { key: 'facilityState', value: updated.state ?? '' },
      ]);
      toast.success('Facility details saved.');
    },
    onError: (cause) => {
      toast.error(cause instanceof ApiError ? cause.message : 'Could not save facility details.');
    },
  });

  const update = (key: keyof FacilityUpdate, value: string) =>
    setForm((current) => ({ ...current, [key]: value }));

  const submit = () => {
    mutation.mutate({
      ...form,
      name: form.name.trim(),
      code: form.code.trim().toUpperCase(),
      lga: form.lga.trim(),
      state: form.state.trim(),
      address: form.address.trim(),
      phone: form.phone.trim(),
      currencyCode: form.currencyCode.trim().toUpperCase(),
      timezone: form.timezone.trim(),
    });
  };

  return (
    <section className="rounded-md border border-border bg-surface p-4">
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField label="Facility name" required className="sm:col-span-2">
            {(field) => (
              <Input
                id={field.id}
                value={form.name}
                onChange={(event) => update('name', event.target.value)}
                placeholder="e.g. University of Benin Teaching Hospital"
              />
            )}
          </FormField>

          <FormField
            label="Document prefix / code"
            required
            hint={
              facility.hasIssuedDocuments
                ? 'Locked — documents have already been issued with this code.'
                : '2–10 uppercase letters or digits, e.g. UBTH. Locked once documents are issued.'
            }
          >
            {(field) => (
              <Input
                id={field.id}
                value={form.code}
                disabled={facility.hasIssuedDocuments}
                onChange={(event) => update('code', event.target.value.toUpperCase())}
                placeholder="e.g. SCH"
              />
            )}
          </FormField>

          <FormField label="Phone">
            {(field) => (
              <Input
                id={field.id}
                value={form.phone}
                onChange={(event) => update('phone', event.target.value)}
                placeholder="e.g. 0803 000 0000"
              />
            )}
          </FormField>

          <FormField label="LGA">
            {(field) => (
              <Input
                id={field.id}
                value={form.lga}
                onChange={(event) => update('lga', event.target.value)}
                placeholder="Local Government Area"
              />
            )}
          </FormField>

          <FormField label="State">
            {(field) => (
              <Input
                id={field.id}
                value={form.state}
                onChange={(event) => update('state', event.target.value)}
                placeholder="State"
              />
            )}
          </FormField>

          <FormField label="Address" className="sm:col-span-2">
            {(field) => (
              <Input
                id={field.id}
                value={form.address}
                onChange={(event) => update('address', event.target.value)}
                placeholder="Street address"
              />
            )}
          </FormField>

          <FormField label="Currency code" required hint="Three-letter ISO code">
            {(field) => (
              <Input
                id={field.id}
                value={form.currencyCode}
                onChange={(event) => update('currencyCode', event.target.value.toUpperCase())}
                maxLength={3}
              />
            )}
          </FormField>

          <FormField label="Timezone" required hint="IANA name, e.g. Africa/Lagos">
            {(field) => (
              <Input
                id={field.id}
                value={form.timezone}
                onChange={(event) => update('timezone', event.target.value)}
              />
            )}
          </FormField>
        </div>

        {facility.hasIssuedDocuments ? (
          <p className="rounded-sm bg-warning-soft px-3 py-2 text-xs text-warning-fg">
            Documents have already been issued. The document prefix is locked to protect the
            existing numbering series; name, contact details and other settings remain editable.
          </p>
        ) : null}

        <div className="flex items-center gap-2">
          <Button
            type="submit"
            disabled={
              mutation.isPending ||
              !form.name.trim() ||
              !form.code.trim() ||
              !form.currencyCode.trim() ||
              !form.timezone.trim()
            }
          >
            {mutation.isPending ? (
              <Loader2 aria-hidden="true" className="size-4 animate-spin" />
            ) : null}
            Save facility details
          </Button>
          <span className="text-xs text-text-muted">
            Admin only · changes are recorded against your account.
          </span>
        </div>
      </form>
    </section>
  );
}
