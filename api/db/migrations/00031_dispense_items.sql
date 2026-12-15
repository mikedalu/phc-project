-- +goose Up
-- +goose StatementBegin

-- ════════════════════════════════════════════════════════════════════
--  Partial dispensing: what actually left the shelf, per drug line.
--
--  A dispense is still the header fact for one hand-over; dispense_items
--  records the quantity of each prescription item in that hand-over.
--  A prescription becomes `partially_dispensed` while any item still has
--  a remaining quantity, and `dispensed` once every item is fully handed
--  over. Rows are append-only, like dispenses.
-- ════════════════════════════════════════════════════════════════════

CREATE TABLE dispense_items (
    id                   UUID PRIMARY KEY,
    dispense_id          UUID NOT NULL REFERENCES dispenses(id),
    prescription_item_id UUID NOT NULL REFERENCES prescription_items(id),
    quantity             NUMERIC(10,2) NOT NULL,

    revision    BIGINT      NOT NULL DEFAULT 1,
    server_rev  BIGINT      NOT NULL DEFAULT 0,
    sync_state  TEXT        NOT NULL DEFAULT 'synced',
    deleted_at  TIMESTAMPTZ NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_by  UUID        NOT NULL REFERENCES users(id),
    updated_by  UUID        NOT NULL REFERENCES users(id),

    CONSTRAINT chk_dispense_items_qty CHECK (quantity > 0)
);

CREATE UNIQUE INDEX uq_dispense_items_dispense_item
    ON dispense_items (dispense_id, prescription_item_id) WHERE deleted_at IS NULL;
CREATE INDEX idx_dispense_items_dispense ON dispense_items (dispense_id);
CREATE INDEX idx_dispense_items_prescription_item ON dispense_items (prescription_item_id);
CREATE INDEX idx_dispense_items_server_rev ON dispense_items (server_rev);

CREATE TRIGGER trg_sync_log
    AFTER INSERT OR UPDATE OR DELETE ON dispense_items
    FOR EACH ROW EXECUTE FUNCTION sync_log_change();

INSERT INTO sync_table_scopes
    (table_name, pull_roles, push_roles, conflict_policy, retention_days, notes)
VALUES
    ('dispense_items', '{doctor,nurse,pharmacist,cashier,admin}', '{pharmacist,admin}',
     'append_only', 30, 'Quantities handed over per prescription item.')
ON CONFLICT (table_name) DO NOTHING;

-- Pharmacy may need to cancel an unpaid prescription and void its unpaid bill.
UPDATE sync_table_scopes
   SET push_roles = '{front_desk,nurse,doctor,cashier,pharmacist,admin}'
 WHERE table_name IN ('invoices', 'charges');

-- +goose StatementEnd


-- +goose Down
-- +goose StatementBegin
UPDATE sync_table_scopes
   SET push_roles = '{front_desk,nurse,cashier,doctor,admin}'
 WHERE table_name IN ('invoices', 'charges');
DELETE FROM sync_table_scopes WHERE table_name = 'dispense_items';
DROP TABLE IF EXISTS dispense_items;
-- +goose StatementEnd
