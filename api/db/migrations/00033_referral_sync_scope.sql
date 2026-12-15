-- +goose Up
-- +goose StatementBegin

-- Referrals are now issued offline from the device first. Doctors, nurses and
-- admins can issue/revoke them (same roles as the REST endpoint), so the sync
-- push scope must match.
UPDATE sync_table_scopes
   SET push_roles = '{doctor,nurse,admin}',
       notes = 'The issued note. The TOKEN is never stored; QR tokens are regenerated on request.'
 WHERE table_name = 'referrals';

-- +goose StatementEnd


-- +goose Down
-- +goose StatementBegin
UPDATE sync_table_scopes
   SET push_roles = '{doctor}',
       notes = 'The issued note. The TOKEN is never stored.'
 WHERE table_name = 'referrals';
-- +goose StatementEnd
