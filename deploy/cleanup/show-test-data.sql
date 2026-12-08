-- KeyGo: shows the test data that a clean-up would remove. READ ONLY: this changes nothing.
-- Run on the VPS (see the steps you were given), then send the output.
BEGIN TRANSACTION READ ONLY;

\echo
\echo '===== Staff sign-ins (not touched by the clean-up)'
SELECT email, name, role FROM users ORDER BY role, email;

\echo
\echo '===== Customers that STAY'
SELECT id, first_name || ' ' || last_name AS name, email, phone, customer_code
FROM customers
WHERE lower(email) IN ('akshayakrishnan4147@gmail.com', 'upgrowateam@gmail.com');

\echo
\echo '===== Customers that would be REMOVED'
SELECT count(*) AS customers_to_remove
FROM customers
WHERE email IS NULL OR lower(email) NOT IN ('akshayakrishnan4147@gmail.com', 'upgrowateam@gmail.com');
SELECT first_name || ' ' || last_name AS name, email, phone, created_at::date AS added
FROM customers
WHERE email IS NULL OR lower(email) NOT IN ('akshayakrishnan4147@gmail.com', 'upgrowateam@gmail.com')
ORDER BY created_at
LIMIT 60;

\echo
\echo '===== Bookings by whose they are'
SELECT CASE
         WHEN c.id IS NULL THEN 'no customer linked'
         WHEN lower(c.email) IN ('akshayakrishnan4147@gmail.com', 'upgrowateam@gmail.com') THEN 'customer that stays'
         ELSE 'test customer'
       END AS whose,
       b.status, count(*)
FROM bookings b LEFT JOIN customers c ON c.id = b.customer_id
GROUP BY 1, 2 ORDER BY 1, 2;

\echo
\echo '===== Bookings of the customers that stay, and bookings with no customer'
SELECT b.id, b.customer_name, v.name AS car, v.registration_no, b.pickup_at::date AS pickup, b.status
FROM bookings b
JOIN vehicles v ON v.id = b.vehicle_id
LEFT JOIN customers c ON c.id = b.customer_id
WHERE c.id IS NULL OR lower(c.email) IN ('akshayakrishnan4147@gmail.com', 'upgrowateam@gmail.com')
ORDER BY b.pickup_at;

\echo
\echo '===== All cars (Swift cars marked)'
SELECT CASE WHEN name ILIKE '%swift%' THEN '>> SWIFT' ELSE '' END AS mark,
       id, name, registration_no, status,
       (SELECT count(*) FROM bookings b WHERE b.vehicle_id = v.id) AS bookings
FROM vehicles v ORDER BY mark DESC, name;

\echo
\echo '===== Other saved records, by kind'
SELECT collection, count(*) FROM app_records GROUP BY collection ORDER BY collection;

ROLLBACK;
