-- +goose Up
-- +goose StatementBegin

-- ════════════════════════════════════════════════════════════════════
--  The pharmacy must be able to WRITE the prescription it dispenses.
--
--  Dispensing is a dispense INSERT plus a status change on the prescription
--  (paid -> dispensed). 00018 scoped `prescriptions` push_roles to {doctor}
--  only, so an offline pharmacist's two local writes split: the dispense row
--  was accepted (dispenses allows pharmacist) while the prescription update was
--  rejected as `forbidden`.
--
--  The symptom is exactly "some operations do not sync": the drugs are recorded
--  as handed over, but the prescription stays 'paid' on every other device and
--  at the server, so it reappears in the readiness queue forever.
--
--  This mirrors the REST path, where Dispense() already lets a pharmacist mark
--  the prescription dispensed, and Billing.RecordPayment() lets the cashier's
--  settled invoice release the prescriptions billed on it.
--
--  The cashier is included because taking payment now flips the linked
--  prescriptions to 'paid' on the device and pushes that change through the
--  outbox; it is the same status the server sets on the REST payment path.
-- ════════════════════════════════════════════════════════════════════

UPDATE sync_table_scopes
   SET push_roles = '{doctor,pharmacist,cashier,admin}',
       notes = 'Status advances after payment (cashier) and when dispensed (pharmacist), so LWW on the header is right.'
 WHERE table_name = 'prescriptions';

-- +goose StatementEnd


-- +goose Down
-- +goose StatementBegin
UPDATE sync_table_scopes
   SET push_roles = '{doctor}',
       notes = 'Status advances after payment, so LWW on the header is right.'
 WHERE table_name = 'prescriptions';
-- +goose StatementEnd
