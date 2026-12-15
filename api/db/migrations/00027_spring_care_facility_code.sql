-- +goose Up
-- +goose StatementBegin

-- The seed facility carried the demo code `DEMO`, so every document number a
-- device generated was prefixed `DEMO/…`. The product is branded Spring Care
-- Hospital; use its initials as the document prefix instead.
--
-- Existing numbers are deliberately left untouched: a printed number is a
-- historical fact, and renumbering it would break the paper trail.
UPDATE facilities
SET code = 'SCH',
    name = 'Spring Care Hospital',
    updated_at = now()
WHERE id = '018f0000-0000-7000-8000-000000000001'
  AND code = 'DEMO';

-- +goose StatementEnd


-- +goose Down
-- +goose StatementBegin
UPDATE facilities
SET code = 'DEMO',
    name = 'Demo Primary Health Centre',
    updated_at = now()
WHERE id = '018f0000-0000-7000-8000-000000000001'
  AND code = 'SCH';
-- +goose StatementEnd
