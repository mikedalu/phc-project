import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import type { EncounterRow } from '@/db/types';

export interface VisitStartValues {
  encounterType: EncounterRow['encounterType'];
  priority: 0 | 1 | 2;
  chiefComplaint: string;
}

export const DEFAULT_VISIT_START: VisitStartValues = {
  encounterType: 'opd',
  priority: 0,
  chiefComplaint: '',
};

export const ENCOUNTER_TYPE_LABELS: Record<EncounterRow['encounterType'], string> = {
  opd: 'Outpatient (OPD)',
  anc: 'Antenatal care (ANC)',
  immunisation: 'Immunisation',
  emergency: 'Emergency',
  follow_up: 'Follow-up',
  inpatient: 'Inpatient',
};

const PRIORITY_LABELS: Array<{ value: VisitStartValues['priority']; label: string }> = [
  { value: 0, label: 'Routine' },
  { value: 1, label: 'Urgent' },
  { value: 2, label: 'Emergency' },
];

/**
 * The intake details that turn a patient record into a visit.
 *
 * Shared by the registration check-in and the patient profile so both routes
 * capture the same chief complaint, encounter type and triage priority. The
 * fields are controlled: the caller owns the form or local component state.
 */
export function VisitStartFields({
  value,
  onChange,
  disabled = false,
}: {
  value: VisitStartValues;
  onChange: (next: VisitStartValues) => void;
  disabled?: boolean;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <FormField label="Encounter type">
        {(field) => (
          <select
            id={field.id}
            value={value.encounterType}
            disabled={disabled}
            onChange={(event) =>
              onChange({
                ...value,
                encounterType: event.target.value as EncounterRow['encounterType'],
              })
            }
            className="h-9 w-full rounded-sm border border-border-strong bg-surface px-3 text-md text-text disabled:bg-surface-sunken"
          >
            {Object.entries(ENCOUNTER_TYPE_LABELS).map(([code, label]) => (
              <option key={code} value={code}>
                {label}
              </option>
            ))}
          </select>
        )}
      </FormField>

      <FormField label="Triage priority">
        {(field) => (
          <select
            id={field.id}
            value={String(value.priority)}
            disabled={disabled}
            onChange={(event) =>
              onChange({
                ...value,
                priority: Number(event.target.value) as VisitStartValues['priority'],
              })
            }
            className="h-9 w-full rounded-sm border border-border-strong bg-surface px-3 text-md text-text disabled:bg-surface-sunken"
          >
            {PRIORITY_LABELS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        )}
      </FormField>

      <FormField
        label="Chief complaint"
        hint="What brought the patient in today?"
        className="sm:col-span-2"
      >
        {(field) => (
          <Input
            id={field.id}
            value={value.chiefComplaint}
            disabled={disabled}
            onChange={(event) => onChange({ ...value, chiefComplaint: event.target.value })}
            placeholder="e.g. Fever and chills for 3 days"
            maxLength={500}
          />
        )}
      </FormField>
    </div>
  );
}
