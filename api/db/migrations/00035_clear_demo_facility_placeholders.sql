-- +goose Up
-- +goose StatementBegin

-- Clear the remaining demo placeholders from the seed facility so an admin can
-- enter the real LGA/state/address/phone in Administration → Facility details.
UPDATE facilities
   SET lga = CASE WHEN lga = 'Demo LGA' THEN NULL ELSE lga END,
       state = CASE WHEN state = 'Demo State' THEN NULL ELSE state END,
       address = CASE WHEN address = '1 Health Centre Road' THEN NULL ELSE address END,
       phone = CASE WHEN phone = '08000000000' THEN NULL ELSE phone END,
       updated_at = now()
 WHERE id = '018f0000-0000-7000-8000-000000000001'
   AND (lga = 'Demo LGA' OR state = 'Demo State'
        OR address = '1 Health Centre Road' OR phone = '08000000000');

-- +goose StatementEnd


-- +goose Down
-- +goose StatementBegin
UPDATE facilities
   SET lga = COALESCE(lga, 'Demo LGA'),
       state = COALESCE(state, 'Demo State'),
       address = COALESCE(address, '1 Health Centre Road'),
       phone = COALESCE(phone, '08000000000'),
       updated_at = now()
 WHERE id = '018f0000-0000-7000-8000-000000000001';
-- +goose StatementEnd
