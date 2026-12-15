-- +goose Up
-- +goose StatementBegin

-- Align sync push roles with the REST role checks and the client role guards:
-- administrators may perform the same clinical writes they can do online, and
-- the tables that lacked admin were rejecting local-then-synced rows with
-- `forbidden`.
UPDATE sync_table_scopes
   SET push_roles = '{doctor,admin}'
 WHERE table_name = 'diagnoses';

UPDATE sync_table_scopes
   SET push_roles = '{lab_scientist,admin}'
 WHERE table_name = 'lab_results';

UPDATE sync_table_scopes
   SET push_roles = '{nurse,doctor,admin}'
 WHERE table_name = 'vitals';

UPDATE sync_table_scopes
   SET push_roles = '{pharmacist,admin}'
 WHERE table_name = 'dispenses';

-- +goose StatementEnd


-- +goose Down
-- +goose StatementBegin
UPDATE sync_table_scopes SET push_roles = '{doctor}' WHERE table_name = 'diagnoses';
UPDATE sync_table_scopes SET push_roles = '{lab_scientist}' WHERE table_name = 'lab_results';
UPDATE sync_table_scopes SET push_roles = '{nurse,doctor}' WHERE table_name = 'vitals';
UPDATE sync_table_scopes SET push_roles = '{pharmacist}' WHERE table_name = 'dispenses';
-- +goose StatementEnd
