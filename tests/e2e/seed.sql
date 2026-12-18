-- E2E seed: one tracked product with offers in three countries, 30 days of history,
-- a threshold rule and an open alert. psql variable: user_id. Fixed ids for the tests.
\set ON_ERROR_STOP on
BEGIN;

INSERT INTO products (id, name, brand, model, "updatedAt") VALUES
  ('e2e00000-0000-4000-8000-000000000001', 'Sony WH-1000XM5', 'Sony', 'WH-1000XM5', now());
INSERT INTO product_identifiers (id, "productId", type, value) VALUES
  (gen_random_uuid(), 'e2e00000-0000-4000-8000-000000000001', 'EAN', '4548736132610');
INSERT INTO tracked_products (id, "userId", "productId", countries, "updatedAt") VALUES
  ('e2e00000-0000-4000-8000-000000000010', :'user_id', 'e2e00000-0000-4000-8000-000000000001',
   ARRAY['BE','NL','DE']::"Country"[], now());
INSERT INTO price_rules (id, "trackedProductId", type, "thresholdPrice", "updatedAt") VALUES
  (gen_random_uuid(), 'e2e00000-0000-4000-8000-000000000010', 'BELOW_THRESHOLD', 299.00, now());

INSERT INTO retailers (id, name, country, "baseUrl") VALUES
  ('e2e00000-0000-4000-8000-000000000021', 'Winkel België', 'BE', 'https://winkel-be.example'),
  ('e2e00000-0000-4000-8000-000000000022', 'Laden Deutschland', 'DE', 'https://laden-de.example'),
  ('e2e00000-0000-4000-8000-000000000023', 'Winkel Nederland', 'NL', 'https://winkel-nl.example');

-- BE: verified, shipping known. DE: verified, shipping known. NL: cheaper but shipping
-- unknown and not verified, so it is never the "best verified offer".
INSERT INTO product_offers (id, "productId", "retailerId", "productUrl", "productPrice",
  "shippingCost", "totalPrice", country, "inStock", "verifiedAt", "matchScore", "lastCheckedAt", "updatedAt") VALUES
  ('e2e00000-0000-4000-8000-000000000031', 'e2e00000-0000-4000-8000-000000000001',
   'e2e00000-0000-4000-8000-000000000021', 'https://winkel-be.example/p/sony', 289.00, 0, 289.00,
   'BE', true, now(), 100, now(), now()),
  ('e2e00000-0000-4000-8000-000000000032', 'e2e00000-0000-4000-8000-000000000001',
   'e2e00000-0000-4000-8000-000000000022', 'https://laden-de.example/p/sony', 279.00, 9.99, 288.99,
   'DE', true, now(), 98, now(), now()),
  ('e2e00000-0000-4000-8000-000000000033', 'e2e00000-0000-4000-8000-000000000001',
   'e2e00000-0000-4000-8000-000000000023', 'https://winkel-nl.example/p/sony', 259.00, NULL, 259.00,
   'NL', true, NULL, 80, now(), now());

INSERT INTO price_observations ("offerId", "productPrice", "shippingCost", "totalPrice", "observedAt", "alertEligible")
SELECT o.id,
       (o."productPrice" + (30 - d) * 1.5)::numeric(12, 2),
       o."shippingCost",
       (o."totalPrice" + (30 - d) * 1.5)::numeric(12, 2),
       now() - make_interval(days => 30 - d),
       o."shippingCost" IS NOT NULL AND o."verifiedAt" IS NOT NULL
FROM product_offers o, generate_series(0, 30) d
WHERE o."productId" = 'e2e00000-0000-4000-8000-000000000001';

INSERT INTO alerts (id, "trackedProductId", "offerId", "ruleType", "observedPrice", "thresholdPrice", status, "dedupeKey") VALUES
  ('e2e00000-0000-4000-8000-000000000041', 'e2e00000-0000-4000-8000-000000000010',
   'e2e00000-0000-4000-8000-000000000032', 'BELOW_THRESHOLD', 288.99, 299.00, 'SENT', 'e2e-seed-alert');

COMMIT;
