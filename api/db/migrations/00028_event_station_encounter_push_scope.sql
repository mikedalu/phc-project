-- +goose Up
-- +goose StatementBegin

-- ════════════════════════════════════════════════════════════════════
--  Queue stages now advance as a consequence of work done at other
--  stations: the lab results a test, the cashier settles the drug bill,
--  the pharmacist dispenses it. Each of those devices writes the
--  encounter's new stage to its outbox, and 00013 allowed only
--  front_desk/nurse/doctor to push encounters — so those legitimate
--  stage updates were rejected as `forbidden` while the work itself
--  synced. The server queue stayed at the old stage forever.
--
--  The transition graph and event rules are enforced by the client's
--  workflow helper and the REST service; this scope lets the station
--  that performed the event replicate the resulting stage. Admin is
--  included for parity with every other clinical scope.
-- ════════════════════════════════════════════════════════════════════

UPDATE sync_table_scopes
   SET push_roles = '{front_desk,nurse,doctor,lab_scientist,cashier,pharmacist,admin}',
       notes = 'The queue lives here. Stations that complete a workflow event (lab, cashier, pharmacy) also advance it.'
 WHERE table_name = 'encounters';

-- Lab scientists and admins also record/complete results on the order row.
UPDATE sync_table_scopes
   SET push_roles = '{doctor,lab_scientist,nurse,admin}',
       notes = 'Status advances (ordered -> collected -> resulted) by the people who do the work.'
 WHERE table_name = 'lab_orders';

-- +goose StatementEnd


-- +goose Down
-- +goose StatementBegin
UPDATE sync_table_scopes
   SET push_roles = '{front_desk,nurse,doctor}',
       notes = 'The queue lives here. Every station needs to see it.'
 WHERE table_name = 'encounters';

UPDATE sync_table_scopes
   SET push_roles = '{doctor,lab_scientist,nurse}',
       notes = 'Status advances (ordered -> collected -> resulted) by the people who do the work.'
 WHERE table_name = 'lab_orders';
-- +goose StatementEnd
