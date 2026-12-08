-- KeyGo: removes the test data agreed on 8 Dec 2026.
--   * Customers: shaziya@gmail.com, arjun@gmail.com, amal@gmail.com (Akshaya P V stays; staff logins are not touched)
--   * Bookings: every booking of those customers, and KG-MWOUK3FFRK (Akshaya's test rental)
--   * Car: "Test Swifttt" KA 01 TT 1234 (car-mx7c3emn). The real "Swift" KA 03 MS 2210 stays.
--   * Everything linked to them: agreements, inspections, payments and receipts, tolls, points, vouchers, messages,
--     notifications, follow-ups, ID documents (their encryption keys are removed, so the files can never be opened).
--   * The audit log is locked by design and is not changed.
--
-- DRY RUN by default: shows what would be removed, then undoes everything.
-- To really remove, run it again with  -v apply=1
-- It stops and changes nothing if the data is not exactly what was checked (3 customers, 6 bookings, the test car).

\set ON_ERROR_STOP on
BEGIN;

-- ---------------------------------------------------------------- what goes
CREATE TEMP TABLE rm_customers ON COMMIT DROP AS
  SELECT id, customer_code FROM customers WHERE lower(email) IN ('shaziya@gmail.com', 'arjun@gmail.com', 'amal@gmail.com');
CREATE TEMP TABLE rm_bookings ON COMMIT DROP AS
  SELECT id FROM bookings WHERE customer_id IN (SELECT id FROM rm_customers) OR id = 'KG-MWOUK3FFRK';
CREATE TEMP TABLE rm_vehicles ON COMMIT DROP AS
  SELECT id FROM vehicles WHERE id = 'car-mx7c3emn' AND registration_no = 'KA 01 TT 1234';
-- Every id whose records go (customer ids and referral codes, booking ids, the car id); matched as whole words
CREATE TEMP TABLE rm_ids ON COMMIT DROP AS
  SELECT id AS v FROM rm_customers
  UNION SELECT customer_code FROM rm_customers WHERE customer_code IS NOT NULL AND length(customer_code) >= 5
  UNION SELECT id FROM rm_bookings
  UNION SELECT id FROM rm_vehicles;

DO $$
DECLARE c int; b int; v int; vb int;
BEGIN
  SELECT count(*) INTO c FROM rm_customers;
  SELECT count(*) INTO b FROM rm_bookings;
  SELECT count(*) INTO v FROM rm_vehicles;
  SELECT count(*) INTO vb FROM bookings WHERE vehicle_id = 'car-mx7c3emn';
  IF c <> 3 OR b <> 6 OR v <> 1 OR vb <> 0 THEN
    RAISE EXCEPTION 'Data is not what was checked (customers %, bookings %, test car %, test car bookings %). Nothing was changed.', c, b, v, vb;
  END IF;
END $$;

\echo
\echo '===== Will remove'
SELECT 'customers' AS what, count(*) FROM rm_customers
UNION ALL SELECT 'bookings', count(*) FROM rm_bookings
UNION ALL SELECT 'car (Test Swifttt)', count(*) FROM rm_vehicles;

-- ---------------------------------------------------------------- linked saved records
-- Drivers, staff and their pay are never removed: only the test bookings are taken out of their lists (below).
CREATE TEMP TABLE keep_collections ON COMMIT DROP AS
  SELECT unnest(ARRAY['drivers', 'staffPunches', 'staffAttendance', 'driverSalaries', 'driverPayEntries', 'driverPayslips', 'commissions']) AS collection;
CREATE TEMP TABLE rm_records ON COMMIT DROP AS
  SELECT a.collection, a.id, a.data
  FROM app_records a
  WHERE a.collection NOT IN (SELECT collection FROM keep_collections)
    AND EXISTS (SELECT 1 FROM rm_ids r WHERE a.data::text ~ ('(^|[^A-Za-z0-9_-])' || r.v || '([^A-Za-z0-9_-]|$)') OR a.id ~ ('(^|[^A-Za-z0-9_-])' || r.v || '([^A-Za-z0-9_-]|$)'));

\echo
\echo '===== Linked records that will be removed, by kind'
SELECT collection, count(*) FROM rm_records GROUP BY collection ORDER BY collection;

-- Driver and staff records that mention a removed booking/customer/car: keep the record, drop those list items
-- (e.g. a driver's assigned trips) and clear a field that points at the removed car.
CREATE TEMP TABLE kept_touched ON COMMIT DROP AS
  SELECT a.collection, a.id, coalesce(a.data->>'name', a.data->>'staffName', a.data->>'driverName', a.id) AS who
  FROM app_records a
  WHERE a.collection IN (SELECT collection FROM keep_collections)
    AND EXISTS (SELECT 1 FROM rm_ids r WHERE a.data::text ~ ('(^|[^A-Za-z0-9_-])' || r.v || '([^A-Za-z0-9_-]|$)'));
UPDATE app_records a SET data = (
  SELECT jsonb_object_agg(t.k, CASE
           WHEN jsonb_typeof(t.v) = 'array' THEN (
             SELECT coalesce(jsonb_agg(e), '[]'::jsonb) FROM jsonb_array_elements(t.v) e
             WHERE NOT EXISTS (SELECT 1 FROM rm_ids r WHERE e::text ~ ('(^|[^A-Za-z0-9_-])' || r.v || '([^A-Za-z0-9_-]|$)')))
           WHEN EXISTS (SELECT 1 FROM rm_ids r WHERE t.v::text ~ ('(^|[^A-Za-z0-9_-])' || r.v || '([^A-Za-z0-9_-]|$)')) THEN 'null'::jsonb
           ELSE t.v END)
  FROM jsonb_each(a.data) AS t(k, v))
FROM kept_touched kt WHERE a.collection = kt.collection AND a.id = kt.id;

\echo
\echo '===== Kept (drivers / staff): test bookings taken out of their lists'
SELECT kt.collection, kt.who,
       EXISTS (SELECT 1 FROM rm_ids r WHERE a.data::text ~ ('(^|[^A-Za-z0-9_-])' || r.v || '([^A-Za-z0-9_-]|$)')) AS still_mentions_test_data
FROM kept_touched kt JOIN app_records a ON a.collection = kt.collection AND a.id = kt.id;

-- Points earned on removed bookings by a customer who stays come off that customer's balance
\echo
\echo '===== Points taken back from customers who stay'
SELECT c.first_name || ' ' || c.last_name AS customer, c.loyalty_points AS before,
       greatest(0, c.loyalty_points - sum((r.data->>'points')::int)) AS after
FROM rm_records r JOIN customers c ON c.id = r.data->>'customerId'
WHERE r.collection = 'pointsLedger' AND c.id NOT IN (SELECT id FROM rm_customers) AND (r.data->>'points') ~ '^-?[0-9]+$'
GROUP BY c.id, c.first_name, c.last_name, c.loyalty_points;

UPDATE customers c SET loyalty_points = greatest(0, c.loyalty_points - x.pts)
FROM (SELECT r.data->>'customerId' AS cid, sum((r.data->>'points')::int) AS pts
      FROM rm_records r WHERE r.collection = 'pointsLedger' AND (r.data->>'points') ~ '^-?[0-9]+$' GROUP BY 1) x
WHERE c.id = x.cid AND c.id NOT IN (SELECT id FROM rm_customers);

DELETE FROM app_records a USING rm_records r WHERE a.collection = r.collection AND a.id = r.id;

-- ---------------------------------------------------------------- settings documents (finance book, logs, queues)
-- In each settings document: list items that mention a removed id are dropped, and so are keys that contain one
-- (for example the maintenance alert log, keyed by car).
CREATE TEMP TABLE settings_before ON COMMIT DROP AS SELECT key, value FROM app_settings;
DO $$
DECLARE s record; k text; item jsonb; out jsonb; arr jsonb;
  hit boolean;
BEGIN
  FOR s IN SELECT key, value FROM app_settings
           WHERE EXISTS (SELECT 1 FROM rm_ids r WHERE app_settings.value::text ~ ('(^|[^A-Za-z0-9_-])' || r.v || '([^A-Za-z0-9_-]|$)')) LOOP
    IF jsonb_typeof(s.value) = 'array' THEN
      SELECT coalesce(jsonb_agg(e), '[]'::jsonb) INTO out FROM jsonb_array_elements(s.value) e
        WHERE NOT EXISTS (SELECT 1 FROM rm_ids r WHERE e::text ~ ('(^|[^A-Za-z0-9_-])' || r.v || '([^A-Za-z0-9_-]|$)'));
    ELSIF jsonb_typeof(s.value) = 'object' THEN
      out := '{}'::jsonb;
      FOR k IN SELECT jsonb_object_keys(s.value) LOOP
        SELECT EXISTS (SELECT 1 FROM rm_ids r WHERE k ~ ('(^|[^A-Za-z0-9_-])' || r.v || '([^A-Za-z0-9_-]|$)')) INTO hit;
        CONTINUE WHEN hit;
        item := s.value -> k;
        IF jsonb_typeof(item) = 'array' THEN
          SELECT coalesce(jsonb_agg(e), '[]'::jsonb) INTO arr FROM jsonb_array_elements(item) e
            WHERE NOT EXISTS (SELECT 1 FROM rm_ids r WHERE e::text ~ ('(^|[^A-Za-z0-9_-])' || r.v || '([^A-Za-z0-9_-]|$)'));
          out := out || jsonb_build_object(k, arr);
        ELSE
          out := out || jsonb_build_object(k, item);
        END IF;
      END LOOP;
    ELSE
      out := s.value;
    END IF;
    UPDATE app_settings SET value = out, updated_by = 'test data clean-up' WHERE key = s.key;
  END LOOP;
END $$;

\echo
\echo '===== Settings documents cleaned (items removed)'
SELECT b.key,
       length(b.value::text) - length(a.value::text) AS characters_removed
FROM settings_before b JOIN app_settings a ON a.key = b.key
WHERE a.value::text <> b.value::text ORDER BY b.key;

-- ---------------------------------------------------------------- ID documents of removed customers
CREATE TEMP TABLE rm_files ON COMMIT DROP AS
  SELECT file_id FROM identity_documents WHERE owner_type = 'customer' AND owner_id IN (SELECT id FROM rm_customers);
DELETE FROM identity_documents WHERE owner_type = 'customer' AND owner_id IN (SELECT id FROM rm_customers);
DELETE FROM stored_files f USING rm_files r
  WHERE f.id = r.file_id AND NOT EXISTS (SELECT 1 FROM identity_documents d WHERE d.file_id = f.id);

-- ---------------------------------------------------------------- bookings, customers, the test car
DELETE FROM bookings WHERE id IN (SELECT id FROM rm_bookings);
DELETE FROM customers WHERE id IN (SELECT id FROM rm_customers);
DELETE FROM vehicles WHERE id IN (SELECT id FROM rm_vehicles);

\echo
\echo '===== After the clean-up'
SELECT 'customers' AS what, count(*) FROM customers
UNION ALL SELECT 'bookings', count(*) FROM bookings
UNION ALL SELECT 'cars', count(*) FROM vehicles
UNION ALL SELECT 'ID documents', count(*) FROM identity_documents
UNION ALL SELECT 'saved records', count(*) FROM app_records;

\if :{?apply}
  COMMIT;
  \echo
  \echo '===== DONE: test data removed.'
\else
  ROLLBACK;
  \echo
  \echo '===== DRY RUN ONLY: nothing was changed. To remove for real, run again with -v apply=1'
\endif
