/**
 * One-time import of the cars kept in RentDocs (the old document-storage site): each car with its photo(s),
 * insurance, RC and PUC files and their expiry dates. RentDocs itself is never contacted or changed: the import
 * reads a folder prepared from its export (cars.json + files/<RentDocs file id>).
 *
 * Cars are added in Maintenance with no price, so customers cannot book them until staff check the details,
 * add the daily price and deposit in Fleet and set them Available. Files are added as "Pending" documents for
 * staff to verify.
 *
 * By default it only LISTS what it would add and changes nothing:
 *   npm run import:rentdocs -- /tmp/rentdocs-import
 * To really add them (after a backup), with the confirmation word:
 *   CONFIRM=IMPORT-RENTDOCS npm run import:rentdocs -- /tmp/rentdocs-import --apply
 *
 * Never deletes or changes anything already in KeyGo: a car whose number plate is already in KeyGo is skipped,
 * and only new cars are added to the car documents setting. All database changes happen in one transaction;
 * if it fails, the files copied for it are removed again. Close the admin pages while it runs, as they save
 * the car documents setting as a whole.
 */
import { PrismaClient, type Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';
import { vehicleFromApi } from '../src/domain/mappers';
import { codeNumber, normaliseRegistration, vehicleCode } from '../src/domain/vehicle-rules';

type Json = Record<string, unknown>;
interface SourceFile { docId: number; kind: 'photo' | 'insurance' | 'rc' | 'puc'; name: string; mime: string; size: number; sha256: string }
interface SourceCar {
  rentdocsId: number; rentdocsSlug: string; rentdocsName: string; plate: string;
  name: string; brand: string; type: string; fuel: string; transmission: string; seats: number;
  insuranceExpiry: string | null; pucExpiry: string | null; rcValidTill: string | null; files: SourceFile[];
}

const prisma = new PrismaClient();
const APPLY = process.argv.includes('--apply');
const WORD = 'IMPORT-RENTDOCS';
const MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
const PHOTO_SLOTS = ['main', 'front', 'back', 'left', 'right', 'interior', 'dashboard'];
const UPLOADER = 'RentDocs import';
const LABEL = { photo: 'Photo', insurance: 'Insurance', rc: 'RC', puc: 'PUC' } as const;
const EXT: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

const fail = (msg: string): never => {
  console.error(`\nSTOPPED: ${msg}\nNothing was changed.`);
  process.exit(1);
};

async function main() {
  const dir = process.argv.slice(2).find((a) => !a.startsWith('--'));
  if (!dir) fail('Give the import folder, e.g. npm run import:rentdocs -- /tmp/rentdocs-import');
  const src = resolve(dir!);
  if (!existsSync(join(src, 'cars.json'))) fail(`No cars.json in ${src}.`);
  const cars = (JSON.parse(readFileSync(join(src, 'cars.json'), 'utf8')) as { cars: SourceCar[] }).cars;

  // 1. Check everything before changing anything
  const problems: string[] = [];
  const seen = new Map<string, string>();
  const existing = await prisma.vehicle.findMany({ select: { id: true, registrationNo: true, details: true } });
  const inKeyGo = new Map(existing.map((v) => [v.registrationNo.replace(/\s+/g, ''), v.registrationNo]));
  const toAdd: (SourceCar & { reg: string })[] = [];
  const skipped: string[] = [];
  for (const c of cars) {
    let reg = '';
    try {
      reg = normaliseRegistration(c.plate);
    } catch {
      problems.push(`${c.rentdocsSlug}: number plate "${c.plate}" is not valid`);
      continue;
    }
    const key = reg.replace(/\s+/g, '');
    if (seen.has(key)) problems.push(`${c.rentdocsSlug}: number plate ${reg} appears twice (also ${seen.get(key)})`);
    seen.set(key, c.rentdocsSlug);
    for (const f of c.files) {
      const p = join(src, 'files', String(f.docId));
      if (!existsSync(p)) { problems.push(`${c.rentdocsSlug}: file ${f.docId} is missing`); continue; }
      const buf = readFileSync(p);
      if (buf.length !== f.size || createHash('sha256').update(buf).digest('hex') !== f.sha256) problems.push(`${c.rentdocsSlug}: file ${f.docId} is damaged (size or checksum differs)`);
      if (!ALLOWED.includes(f.mime)) problems.push(`${c.rentdocsSlug}: file ${f.docId} has type ${f.mime}, which KeyGo does not accept`);
      if (f.size > MAX_BYTES) problems.push(`${c.rentdocsSlug}: file ${f.docId} is over 10 MB`);
    }
    if (c.files.filter((f) => f.kind === 'photo').length > PHOTO_SLOTS.length) problems.push(`${c.rentdocsSlug}: more photos than photo positions`);
    if (inKeyGo.has(key)) skipped.push(`${reg} (${c.rentdocsName}): already in KeyGo, skipped`);
    else toAdd.push({ ...c, reg });
  }
  if (problems.length) fail(`${problems.length} problem(s) in the import folder:\n  ${problems.join('\n  ')}`);

  const files = toAdd.flatMap((c) => c.files);
  const mb = (files.reduce((n, f) => n + f.size, 0) / 1024 / 1024).toFixed(1);
  console.log(`\nRentDocs import (${APPLY ? 'ADDING' : 'list only, nothing is changed'})`);
  console.log(`  Cars in the import folder: ${cars.length}. To add: ${toAdd.length}. Files to add: ${files.length} (${mb} MB).\n`);
  for (const c of toAdd) {
    const n = (k: string) => c.files.filter((f) => f.kind === k).length;
    console.log(
      `  ${c.reg.padEnd(14)} ${`${c.brand} ${c.name}`.padEnd(28)} ${c.type.padEnd(9)} ${c.fuel.padEnd(6)} ${c.transmission.padEnd(6)} ${c.seats} seats` +
        ` | photo ${n('photo')} insurance ${n('insurance')} RC ${n('rc')} PUC ${n('puc')}` +
        ` | ins ${c.insuranceExpiry ?? '-'} PUC ${c.pucExpiry ?? '-'}`,
    );
  }
  if (skipped.length) console.log(`\n  ${skipped.join('\n  ')}`);
  console.log('\n  Every car is added in Maintenance with no price; add the daily price and deposit in Fleet, then set it Available.');
  console.log('  Nothing already in KeyGo is changed or deleted.');

  if (!APPLY) {
    console.log(`\nList only: nothing was changed. To add them (after a backup):\n  CONFIRM=${WORD} npm run import:rentdocs -- ${dir} --apply\n`);
    return;
  }
  if (process.env.CONFIRM !== WORD) fail(`To add them, set CONFIRM=${WORD}.`);
  if (!toAdd.length) {
    console.log('\nNothing to add.');
    return;
  }

  // 2. Build the cars, files and document lists
  const root = resolve(process.env.FILE_STORAGE_DIR || './storage');
  const folder = new Date().toISOString().slice(0, 7);
  const today = new Date().toISOString().slice(0, 10);
  let nextCode = existing.reduce((m, v) => Math.max(m, codeNumber((v.details as Json | null)?.code)), 0) + 1;
  const base = Date.now();
  const storedFiles: Prisma.StoredFileCreateManyInput[] = [];
  const copies: { from: string; to: string }[] = [];
  const vehicles: Prisma.VehicleCreateInput[] = [];
  const documents: Record<string, Json[]> = {};
  const added: { id: string; reg: string; code: string }[] = [];

  toAdd.forEach((c, i) => {
    const vid = `car-${(base + i).toString(36)}`;
    const stored = new Map<number, Json>();
    const count: Record<string, number> = {};
    for (const f of c.files) {
      const id = randomUUID();
      const path = join(folder, id);
      // A readable name instead of RentDocs' random one, e.g. "KL 59 AB 3751 Insurance.jpg"
      const n = (count[f.kind] = (count[f.kind] ?? 0) + 1);
      const name = `${c.reg} ${LABEL[f.kind]}${n > 1 ? ` ${n}` : ''}.${EXT[f.mime] ?? 'bin'}`;
      storedFiles.push({ id, name, mimeType: f.mime, size: f.size, path, uploadedBy: UPLOADER });
      copies.push({ from: join(src, 'files', String(f.docId)), to: join(root, path) });
      stored.set(f.docId, { key: id, name, type: f.mime, size: f.size });
    }
    const photos: Record<string, string> = {};
    c.files.filter((f) => f.kind === 'photo').forEach((f, n) => (photos[PHOTO_SLOTS[n]] = String(stored.get(f.docId)!.key)));
    const code = vehicleCode(nextCode++);
    const body: Json = {
      name: c.name,
      brand: c.brand,
      type: c.type,
      seats: c.seats,
      transmission: c.transmission,
      fuel: c.fuel,
      status: 'Maintenance',
      vehicleNumber: c.reg,
      insuranceExpiry: c.insuranceExpiry ?? undefined,
      pucExpiry: c.pucExpiry ?? undefined,
      odometerKm: 0,
      fuelLevelPercent: 100,
      code,
      fastagBalance: 0,
      fuelHistory: [],
      photoLabels: [],
      ...(Object.keys(photos).length ? { photos, mainPhoto: 'main' } : {}),
      importedFrom: { source: 'RentDocs', id: c.rentdocsId, name: c.rentdocsName, plate: c.plate, on: today },
    };
    const { data } = vehicleFromApi(body);
    vehicles.push({ ...(data as Prisma.VehicleCreateInput), id: vid });

    const docFile = (f: SourceFile) => ({ status: 'Pending', uploadedAt: today, file: stored.get(f.docId) });
    const custom = (suffix: string, name: string, expiry: string | null, f: SourceFile) => ({
      id: `${vid}-doc-${suffix}`, name, reference: 'Not recorded', ...(expiry ? { expiry } : {}), custom: true, ...docFile(f),
    });
    const rc = c.files.filter((f) => f.kind === 'rc');
    const list: Json[] = [
      { id: `${vid}-rc`, name: 'Registration certificate (RC)', reference: 'Not recorded', ...(c.rcValidTill ? { expiry: c.rcValidTill } : {}), ...(rc[0] ? docFile(rc[0]) : { status: 'Not uploaded' }) },
      { id: `${vid}-fit`, name: 'Fitness certificate', reference: 'Not recorded', status: 'Not uploaded' },
      { id: `${vid}-tax`, name: 'Road tax receipt', reference: 'Not recorded', status: 'Not uploaded' },
    ];
    rc.slice(1).forEach((f, n) => list.push(custom(`rc${n + 2}`, `RC (page ${n + 2})`, c.rcValidTill, f)));
    c.files.filter((f) => f.kind === 'insurance').forEach((f, n) => list.push(custom(`ins${n + 1}`, n ? `Insurance policy (${n + 1})` : 'Insurance policy', c.insuranceExpiry, f)));
    c.files.filter((f) => f.kind === 'puc').forEach((f, n) => list.push(custom(`puc${n + 1}`, n ? `PUC certificate (${n + 1})` : 'PUC certificate', c.pucExpiry, f)));
    documents[vid] = list;
    added.push({ id: vid, reg: c.reg, code });
  });

  // 3. Copy the files, then add everything in one transaction (files are removed again if it fails)
  mkdirSync(join(root, folder), { recursive: true });
  const written: string[] = [];
  try {
    for (const c of copies) {
      writeFileSync(c.to, readFileSync(c.from), { flag: 'wx' });
      written.push(c.to);
    }
    await prisma.$transaction(
      async (tx) => {
        await tx.storedFile.createMany({ data: storedFiles });
        for (const v of vehicles) await tx.vehicle.create({ data: v });
        const current = await tx.appSetting.findUnique({ where: { key: 'fleet.extras' } });
        const value = (current?.value && typeof current.value === 'object' ? current.value : {}) as Json;
        const docs = { ...((value.documents ?? {}) as Json) };
        for (const [vid, list] of Object.entries(documents)) {
          if (vid in docs) throw new Error(`fleet.extras already has documents for ${vid}`);
          docs[vid] = list;
        }
        const next = { categories: {}, gpsEvents: {}, ...value, documents: docs } as Prisma.InputJsonValue;
        await tx.appSetting.upsert({ where: { key: 'fleet.extras' }, create: { key: 'fleet.extras', value: next, updatedBy: UPLOADER }, update: { value: next, updatedBy: UPLOADER } });
        await tx.auditLog.create({
          data: {
            actorName: UPLOADER,
            action: 'fleet.imported',
            subjectType: 'vehicle',
            subjectId: 'rentdocs',
            subjectName: `${added.length} cars from RentDocs`,
            detail: { cars: added.map((a) => `${a.code} ${a.reg}`), files: storedFiles.length, skipped: skipped.length },
          },
        });
      },
      { timeout: 120_000, maxWait: 20_000 },
    );
  } catch (e) {
    for (const p of written) rmSync(p, { force: true });
    fail(`Import failed: ${(e as Error).message}`);
  }
  console.log(`\nDone. Added ${added.length} cars (${added[0].code} to ${added[added.length - 1].code}) and ${storedFiles.length} files.`);
  console.log('Open KeyGo admin → Fleet: each car is in Maintenance. Add the prices, check the details and documents, then set it Available.\n');
}

main()
  .catch((e) => fail((e as Error).message))
  .finally(() => prisma.$disconnect());
