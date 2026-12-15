-- +goose Up
-- +goose StatementBegin

-- ════════════════════════════════════════════════════════════════════
--  Discharge becomes a clinical document, not just a timestamp.
--
--  The ward needs a final diagnosis, a discharge summary and the
--  medication list handed to the patient/family on leaving. Keeping
--  them on the admission keeps the discharge record attached to the
--  encounter closed by the same action.
-- ════════════════════════════════════════════════════════════════════

ALTER TABLE admissions
    ADD COLUMN IF NOT EXISTS final_diagnosis TEXT NULL,
    ADD COLUMN IF NOT EXISTS discharge_summary TEXT NULL,
    ADD COLUMN IF NOT EXISTS discharge_prescription TEXT NULL;

-- +goose StatementEnd


-- +goose Down
-- +goose StatementBegin
ALTER TABLE admissions
    DROP COLUMN IF EXISTS discharge_prescription,
    DROP COLUMN IF EXISTS discharge_summary,
    DROP COLUMN IF EXISTS final_diagnosis;
-- +goose StatementEnd
