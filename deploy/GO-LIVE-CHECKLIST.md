# KeyGo go-live checklist

Work through this list once before going live, and again after any big update. Each line says where to check and
what you should see. Live status for most of it is in **Admin → Settings → Integrations**.

Never run `docker compose down -v`. The `-v` deletes KeyGo's data. Never touch the other apps on the VPS.

---

## 1. Server and apps

| Check | Where | Should see |
|---|---|---|
| All KeyGo containers running | VPS: `cd /opt/keygo/deploy && docker compose ps` | `keygo-db`, `keygo-api`, `keygo-admin`, `keygo-customer`, `keygo-traccar` all **running** |
| API answers | Browser: `https://<API_DOMAIN>/health` | `{"status":"ok"…}` |
| Admin portal | `https://<ADMIN_DOMAIN>` | Sign-in page; Integrations shows **KeyGo server: Online**, **Database: Healthy** |
| Customer app | `https://<APP_DOMAIN>` and the Android app | Sign-in works; a test booking shows in the admin portal within seconds |
| Customer app update | After publishing an update | Close and reopen the Android app twice; the new version shows |

## 2. Secrets in `/opt/keygo/deploy/.env` (typed in by you only, never sent to anyone)

| Value | Needed for | If missing |
|---|---|---|
| `DB_PASSWORD`, `JWT_ACCESS_SECRET` | Everything | The API does not start |
| `DATA_ENCRYPTION_KEY` | ID documents, face photos, Aadhaar numbers | Keep a copy **outside the VPS** too (see `backup/README.md`). Lose it and those files cannot be opened |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Real online payments | Integrations shows **Test mode**: no real money is taken |
| `TRACCAR_EMAIL`, `TRACCAR_PASSWORD` | Live car locations | Integrations shows GPS **Not set up** |
| `GPS_DOMAIN`, `GPS_INGEST_DOMAIN` | GPS setup guide addresses | The guide shows placeholder addresses |
| `MSG91_AUTH_KEY` | SMS | SMS **not set up**; app and WhatsApp messages still work |

After changing `.env`: `cd /opt/keygo/deploy && docker compose up -d api`.

## 3. Payments (Razorpay)

- [ ] Live keys saved (Admin → Settings → Payment Settings, or `.env`). Integrations shows **Payment gateway: Live**.
- [ ] Webhook in the Razorpay dashboard points to `https://<API_DOMAIN>/public/webhooks/razorpay` with the same webhook secret.
- [ ] Pay ₹1 for a real test booking from the customer app; it shows in **Billing → Payments** with a receipt number, and **Last online payment** on Integrations updates.

## 4. Messages (app, WhatsApp, SMS)

- [ ] **Settings → Company Profile**: the company phone is set (staff messages, EMI reminders and the daily summary go there).
- [ ] **Notifications → WhatsApp & SMS Settings**: WhatsApp linked (scan the QR code with KeyGo's phone). Integrations shows **WhatsApp live**.
- [ ] SMS: DLT registration done, templates approved, `MSG91_AUTH_KEY` in `.env`. Paste each approved template ID in **Notifications → Templates → Edit**, then **Save and send test** to your own phone.
- [ ] **Notifications → Automation**: switch on the messages you want and set the daily summary time.
- [ ] **Notifications → Delivery History**: test messages show **Sent**. A **Failed** line gives the reason.

## 5. GPS (Traccar)

- [ ] Open `https://<GPS_DOMAIN>` and sign in with the Traccar account in `.env`.
- [ ] For each car, follow **Settings → Integrations → How to add a GPS device** (phone app or tracker → device in the GPS server → **GPS device ID** on the car).
- [ ] Integrations shows **Live (n)** with every linked car reporting.
- [ ] Route history (optional, free): follow `deploy/gps-roads/README.md`. Integrations then shows **road snapping running · own map on server**. GPS points are kept 6 months.
- [ ] Hardware trackers that use their own protocol (GT06, Teltonika, H02…): send the model to your developer first. Its port has to be switched on and opened on the VPS.

## 6. FASTag

- [ ] Each car has its **FASTag ID** and an opening balance (FASTag → Overview → set balance, with a reason).
- [ ] Once a week (or before closing a month): download the statement from the bank's fleet portal (CSV or Excel) and upload it in **FASTag → Toll Transactions → Upload bank statement**. Rows already recorded are skipped, so uploading the same statement twice is safe.
- [ ] Compare each car's balance with the bank's closing balance; correct it if needed (with a reason).

## 7. Backups (see `backup/README.md` for setup and restore)

- [ ] Nightly backup runs: `tail -n 20 /var/log/keygo-backup.log` ends with **Backup finished.**
- [ ] Copies are in Google Drive: `rclone ls keygo-backup:db` lists recent dates.
- [ ] Both encryption passwords and `DATA_ENCRYPTION_KEY` are stored safely **outside the VPS** (password manager).
- [ ] Once a month, test a restore into a **separate test database**, never over the live one. If you are unsure, ask your developer.

## 8. Full run-through (one real rental, start to finish)

1. Customer signs up in the app, uploads licence and ID; staff verify them (**Customers**).
2. Customer books a car with an offer code or points; the price matches the admin quote.
3. Booking is confirmed: the customer gets the **Booking confirmation** (app + WhatsApp/SMS).
4. Customer pays the advance online, and the receipt appears in **Billing → Payments**.
5. Pickup reminder arrives at the set time; staff sign the agreement and do the pickup inspection with photos.
6. GPS shows the car moving; a toll from the bank statement upload is linked to this rental.
7. Return reminder arrives before the return time; staff do the return inspection, add any charges, and close the rental.
8. Deposit is used for charges or refunded, and any balance due gets the **Balance due** reminder until paid.
9. **Reports**: the rental appears in Vehicle-wise, Customer-wise (booked / received / still owed), Income & Expense and the daily summary.
10. Points, referral commission and staff attendance and payroll show in their reports.

If any step does not behave as written, note the booking number and the time, and send it to your developer.
