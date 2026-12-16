/**
 * Clears every customer, booking, vehicle and the records that hang off them, so KeyGo can start fresh with real
 * data. Keeps the Owner login(s) and the shop's settings (company profile, branches, prices, policies, terms,
 * permissions, message texts, automation, theme, payment settings, encryption key check) and the activity log, which
 * the database keeps locked (it can never be changed or deleted).
 *
 * By default it only LISTS what it would remove and changes nothing:
 *   npm run data:clear
 * To really delete (after a backup), with the confirmation word:
 *   CONFIRM=DELETE-ALL-KEYGO-DATA npm run data:clear -- --apply
 *
 * Settings it does not recognise are kept and listed, so nothing unknown is ever deleted by guess.
 * All database changes happen in one transaction: if anything fails, nothing is deleted. Uploaded files of the
 * removed records are deleted from FILE_STORAGE_DIR afterwards (only those files; folders such as the WhatsApp
 * session are not touched).
 */
import { PrismaClient } from '@prisma/client';
import { existsSync, rmSync } from 'fs';
import { join, resolve } from 'path';

const prisma = new PrismaClient();
const APPLY = process.argv.includes('--apply');
const WORD = 'DELETE-ALL-KEYGO-DATA';

/** Shop settings that stay. */
const KEEP_EXACT = new Set([
  'auth.permissions',
  'security.keyCheck',
  'notifications.messages',
  'notificationSettings',
  'automations',
  'marketing.automation',
  'marketing.commissionRules',
  'master.lists',
  'loyaltyTiers',
  'agreements.terms',
  'agreements.penalties',
  'agreements.discountRules',
  'people.attendanceRules',
  'maintenance.intervals',
  'inspections.rates',
]);
const KEEP_PREFIX = ['settings.', 'theme'];

/** Settings that hold data (people, money, tolls, logs) and are removed. */
const DATA_SETTINGS = new Set([
  'finance.book',
  'fastag.manual',
  'fleet.extras',
  'maintenance.alertLog',
  'maintenance.scheduled',
  'marketing.offers',
  'marketing.waQueue',
  'marketing.waLog',
  'marketing.customerVehicleRates',
  'people.payouts',
  'people.profiles',
  'people.duty',
  'notifications.emiLog',
  'notifications.dailySummaryLog',
  'agreements.ledger',
  'customers.activity',
  'tracking.contacts',
]);

const keepSetting = (key: string) => KEEP_EXACT.has(key) || KEEP_PREFIX.some((p) => key.startsWith(p));

async function main() {
  const owners = await prisma.user.findMany({ where: { role: 'OWNER' }, select: { id: true, name: true, email: true, active: true } });
  if (!owners.some((o) => o.active)) {
    console.log('Stopped: no active Owner login found. Nothing was changed.');
    process.exit(1);
  }

  const settings = await prisma.appSetting.findMany({ select: { key: true, value: true } });
  const settingsKept = settings.filter((s) => keepSetting(s.key));
  const settingsRemoved = settings.filter((s) => !keepSetting(s.key) && DATA_SETTINGS.has(s.key));
  const settingsUnknown = settings.filter((s) => !keepSetting(s.key) && !DATA_SETTINGS.has(s.key));

  // Files used by settings that stay (e.g. a company logo) are kept
  const keptText = JSON.stringify([...settingsKept, ...settingsUnknown].map((s) => s.value));
  const files = await prisma.storedFile.findMany({ select: { id: true, path: true, size: true } });
  const filesKept = files.filter((f) => keptText.includes(f.id));
  const filesRemoved = files.filter((f) => !keptText.includes(f.id));

  const collections = await prisma.appRecord.groupBy({ by: ['collection'], _count: { _all: true }, orderBy: { collection: 'asc' } });
  const staffRemoved = await prisma.user.findMany({ where: { role: { not: 'OWNER' } }, select: { name: true, role: true } });

  const counts = {
    customers: await prisma.customer.count(),
    bookings: await prisma.booking.count(),
    vehicles: await prisma.vehicle.count(),
    vehiclePriceLists: await prisma.vehicleRate.count(),
    carHolds: await prisma.vehicleHold.count(),
    identityDocuments: await prisma.identityDocument.count(),
    identityChecks: await prisma.identityCheck.count(),
    savedGpsRoutes: await prisma.gpsRouteCache.count(),
  };

  console.log(`\n${APPLY ? 'DELETING' : 'LIST ONLY (nothing is changed)'}\n`);
  console.log('KEPT');
  owners.forEach((o) => console.log(`  Owner login: ${o.name}${o.active ? '' : ' (inactive)'}`));
  console.log(`  Branches: ${await prisma.branch.count()}`);
  // The activity log is locked in the database (it can never be changed or deleted), so it stays
  console.log(`  Activity log: ${await prisma.auditLog.count()} entries (locked by design; one entry is added for this clean-up)`);
  console.log(`  Settings: ${settingsKept.map((s) => s.key).join(', ') || 'none'}`);
  if (filesKept.length) console.log(`  Files used by settings: ${filesKept.length}`);
  if (settingsUnknown.length) console.log(`  NOT RECOGNISED, kept for now (please review): ${settingsUnknown.map((s) => s.key).join(', ')}`);

  console.log('\nREMOVED');
  for (const [k, v] of Object.entries(counts)) console.log(`  ${k}: ${v}`);
  console.log(`  Staff / driver logins: ${staffRemoved.length}${staffRemoved.length ? ` (${staffRemoved.map((u) => `${u.name} – ${u.role}`).join(', ')})` : ''}`);
  console.log(`  Records: ${collections.map((c) => `${c.collection} ${c._count._all}`).join(', ') || 'none'}`);
  console.log(`  Data settings: ${settingsRemoved.map((s) => s.key).join(', ') || 'none'}`);
  console.log(`  Uploaded files: ${filesRemoved.length} (${(filesRemoved.reduce((n, f) => n + f.size, 0) / 1024 / 1024).toFixed(1)} MB)`);

  if (!APPLY) {
    console.log(`\nNothing was changed. To delete, take a backup first, then run:\n  CONFIRM=${WORD} npm run data:clear -- --apply\n`);
    return;
  }
  if (process.env.CONFIRM !== WORD) {
    console.log(`\nStopped: the confirmation word is missing (CONFIRM=${WORD}). Nothing was changed.`);
    process.exit(1);
  }

  const removedFileIds = filesRemoved.map((f) => f.id);
  await prisma.$transaction(
    async (tx) => {
      await tx.gpsRouteCache.deleteMany({});
      await tx.vehicleHold.deleteMany({});
      await tx.identityCheck.deleteMany({});
      await tx.identityDocument.deleteMany({});
      await tx.booking.deleteMany({});
      await tx.customer.deleteMany({});
      await tx.vehicleRate.deleteMany({});
      await tx.vehicle.deleteMany({});
      await tx.appRecord.deleteMany({});
      await tx.appSetting.deleteMany({ where: { key: { in: settingsRemoved.map((s) => s.key) } } });
      await tx.user.deleteMany({ where: { role: { not: 'OWNER' } } });
      await tx.storedFile.deleteMany({ where: { id: { in: removedFileIds } } });
      await tx.auditLog.create({
        data: {
          actorName: 'System clean-up',
          action: 'data.cleared',
          subjectType: 'system',
          subjectId: 'all',
          detail: { ...counts, staffLogins: staffRemoved.length, records: collections.reduce((n, c) => n + c._count._all, 0), files: removedFileIds.length },
        },
      });
    },
    { timeout: 120_000, maxWait: 20_000 },
  );

  // The database is clean; now the files of the removed records
  const root = resolve(process.env.FILE_STORAGE_DIR || './storage');
  let deleted = 0;
  for (const f of filesRemoved) {
    const full = resolve(join(root, f.path));
    if (!full.startsWith(root)) continue; // never outside the storage folder
    if (existsSync(full)) {
      rmSync(full, { force: true });
      deleted++;
    }
  }
  console.log(`\nDone. Database cleared; ${deleted} uploaded file(s) deleted from ${root}.`);
  console.log('Restart the API so every screen reloads:  docker compose restart api\n');
}

main()
  .catch((e) => {
    console.error(`Failed: ${(e as Error).message}\nIf this happened before "Done", nothing in the database was changed.`);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
