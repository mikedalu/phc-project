-- +goose Up
-- +goose StatementBegin

-- ════════════════════════════════════════════════════════════════════
--  Billing completion: reversals and a small drug tariff list.
--
--  A reversal is an APPEND-ONLY compensating payment with a negative
--  amount, linked to the original by reversal_of_payment_id. Its
--  allocations are negative too, so the derived balance on every charge
--  returns to zero without updating or deleting any money row.
--  The original payment's paid_at/receipt stay intact for the audit
--  trail and reconciliation.
-- ════════════════════════════════════════════════════════════════════

ALTER TABLE payments DROP CONSTRAINT IF EXISTS chk_payments_amount;
ALTER TABLE payments ADD CONSTRAINT chk_payments_amount CHECK (
    (reversal_of_payment_id IS NULL AND amount_minor > 0)
    OR (reversal_of_payment_id IS NOT NULL AND amount_minor < 0)
);

ALTER TABLE payment_allocations DROP CONSTRAINT IF EXISTS chk_allocations_amount;
ALTER TABLE payment_allocations ADD CONSTRAINT chk_allocations_amount CHECK (amount_minor <> 0);

-- A minimal drug price list so prescriptions can pick a priced drug
-- instead of typing 500 naira by hand. It is a starting list; admins
-- may edit tariffs without rewriting charges already snapshotted.
INSERT INTO tariffs (id, code, name, category, unit_price_minor, unit, effective_from, created_by, updated_by)
SELECT gen_random_uuid(), v.code, v.name, 'drug', v.price, v.unit, CURRENT_DATE, u.id, u.id
  FROM (VALUES
    ('DRUG_ACT',     'Artemether/Lumefantrine 20/120mg', 180000::BIGINT, 'per_course'),
    ('DRUG_AMOX',    'Amoxicillin 500mg',                 15000::BIGINT, 'per_capsule'),
    ('DRUG_PARA',    'Paracetamol 500mg',                  5000::BIGINT, 'per_tablet'),
    ('DRUG_ORS',     'Oral rehydration salts',            20000::BIGINT, 'per_sachet'),
    ('DRUG_METRO',   'Metronidazole 400mg',               10000::BIGINT, 'per_tablet'),
    ('DRUG_IBU',     'Ibuprofen 400mg',                    8000::BIGINT, 'per_tablet'),
    ('DRUG_ZINC',    'Zinc sulfate 20mg',                 10000::BIGINT, 'per_tablet'),
    ('DRUG_ALBEN',   'Albendazole 400mg',                 30000::BIGINT, 'per_tablet'),
    ('DRUG_CIPRO',   'Ciprofloxacin 500mg',               15000::BIGINT, 'per_tablet')
  ) AS v(code, name, price, unit)
  CROSS JOIN (SELECT id FROM users WHERE staff_number = 'DEMO/STF/0001') AS u
ON CONFLICT (code) DO NOTHING;

-- Nurses and doctors can start visits and register patients, which now
-- raises registration/consultation invoices on their device. Let those
-- stations replicate the invoice and its lines.
UPDATE sync_table_scopes
   SET push_roles = '{front_desk,nurse,cashier,doctor,admin}'
 WHERE table_name IN ('invoices', 'charges');

-- +goose StatementEnd


-- +goose Down
-- +goose StatementBegin
UPDATE sync_table_scopes
   SET push_roles = '{front_desk,cashier,doctor,admin}'
 WHERE table_name IN ('invoices', 'charges');

DELETE FROM tariffs WHERE code IN
    ('DRUG_ACT','DRUG_AMOX','DRUG_PARA','DRUG_ORS','DRUG_METRO',
     'DRUG_IBU','DRUG_ZINC','DRUG_ALBEN','DRUG_CIPRO');

ALTER TABLE payment_allocations DROP CONSTRAINT IF EXISTS chk_allocations_amount;
ALTER TABLE payment_allocations ADD CONSTRAINT chk_allocations_amount CHECK (amount_minor > 0);

ALTER TABLE payments DROP CONSTRAINT IF EXISTS chk_payments_amount;
ALTER TABLE payments ADD CONSTRAINT chk_payments_amount CHECK (amount_minor > 0);
-- +goose StatementEnd
