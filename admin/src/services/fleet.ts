import { newId } from '../config/defaults';
import { allNames, masterLists } from '../lib/catalog';
import { serverDoc } from '../lib/serverState';
import type { VerificationStatus } from '../types';

/** Vehicle categories come from Settings → Master data. */
export type VehicleCategory = string;
export const vehicleCategories = () => allNames(masterLists().categories);

/** A document file kept in the server's document storage (`key` is the stored file id). */
export interface StoredFile {
  key: string;
  name: string;
  type: string;
  size: number;
}

export type DocKind = 'rc' | 'insurance' | 'puc';

/**
 * One of a car's three papers (RC, Insurance, PUC), like the old RentDocs site. Each holds one or more files
 * (e.g. RC front and back). For insurance and PUC the expiry and number live on the vehicle itself.
 */
export interface VehicleDocument {
  id: string;
  kind: DocKind;
  name: string;
  reference: string;
  expiry?: string;
  status: VerificationStatus;
  uploadedAt?: string;
  files: StoredFile[];
}

export interface GpsEvent {
  id: string;
  time: string;
  event: string;
  area: string;
}

export interface FleetExtras {
  categories: Record<string, VehicleCategory>;
  documents: Record<string, VehicleDocument[]>;
  gpsEvents: Record<string, GpsEvent[]>;
}

/** Vehicle categories, document checklists and GPS events, stored on the server as one document. */
const extrasDoc = serverDoc<FleetExtras>('fleet.extras', { categories: {}, documents: {}, gpsEvents: {} });

const save = (patch: Partial<FleetExtras>) => {
  extrasDoc.set({ ...extrasDoc.get(), ...patch }).catch(() => undefined);
};

export const DOC_KINDS: DocKind[] = ['rc', 'insurance', 'puc'];
export const DOC_NAMES: Record<DocKind, string> = { rc: 'Registration certificate (RC)', insurance: 'Insurance', puc: 'Pollution under control (PUC)' };
export const DOC_SHORT: Record<DocKind, string> = { rc: 'RC', insurance: 'Insurance', puc: 'PUC' };
const SUFFIX: Record<DocKind, string> = { rc: 'rc', insurance: 'ins', puc: 'puc' };
const NOT_RECORDED = 'Not recorded';
type Raw = Record<string, unknown>;

/** Which slot an older document row belongs to (RC, "RC (page 2)", "Insurance policy", "PUC certificate"...). */
function kindOf(d: Raw): DocKind | null {
  if (DOC_KINDS.includes(d.kind as DocKind)) return d.kind as DocKind;
  const id = String(d.id ?? '');
  const name = String(d.name ?? '').trim();
  if (/-rc$/.test(id) || /^(RC\b|registration certificate)/i.test(name)) return 'rc';
  if (/-ins$/.test(id) || /^insurance/i.test(name)) return 'insurance';
  if (/-puc$/.test(id) || /^(PUC\b|pollution)/i.test(name)) return 'puc';
  return null;
}

const filesOf = (d: Raw): StoredFile[] => {
  const list = Array.isArray(d.files) ? d.files : d.file ? [d.file] : [];
  return list.filter((f): f is StoredFile => !!f && typeof f === 'object' && typeof (f as Raw).key === 'string');
};

/** The car's three papers, read from whatever list is stored (older lists are folded in). Same rules as the server. */
export function documentsOf(extras: FleetExtras, vehicleId: string): VehicleDocument[] {
  const stored = extras.documents[vehicleId] as unknown;
  const rows = (Array.isArray(stored) ? stored : []).filter((d): d is Raw => !!d && typeof d === 'object');
  return DOC_KINDS.map((kind) => {
    const mine = rows.filter((d) => kindOf(d) === kind);
    const files: StoredFile[] = [];
    for (const d of mine) for (const f of filesOf(d)) if (!files.some((x) => x.key === f.key)) files.push(f);
    const statuses = mine.filter((d) => filesOf(d).length).map((d) => String(d.status));
    const status: VerificationStatus = !files.length
      ? 'Not uploaded'
      : statuses.includes('Rejected')
        ? 'Rejected'
        : statuses.length && statuses.every((x) => x === 'Verified')
          ? 'Verified'
          : 'Pending';
    const reference = mine.map((d) => String(d.reference ?? '').trim()).find((r) => r && r !== NOT_RECORDED) ?? NOT_RECORDED;
    const expiry = mine.map((d) => d.expiry).find((e): e is string => typeof e === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e));
    const uploadedAt = mine
      .filter((d) => filesOf(d).length)
      .map((d) => d.uploadedAt)
      .filter((u): u is string => typeof u === 'string')
      .sort()
      .pop();
    return { id: `${vehicleId}-${SUFFIX[kind]}`, kind, name: DOC_NAMES[kind], reference, ...(expiry ? { expiry } : {}), status, ...(uploadedAt ? { uploadedAt } : {}), files };
  });
}

/** Saves the car's three papers (older lists are replaced by the three slots the first time). */
function saveDocs(vehicleId: string, change: (docs: VehicleDocument[]) => VehicleDocument[]) {
  const extras = extrasDoc.get();
  save({ documents: { ...extras.documents, [vehicleId]: change(documentsOf(extras, vehicleId)) } });
}

export const readFleetExtras = (): FleetExtras => ({ ...extrasDoc.get() });
export const loadFleetExtras = async () => readFleetExtras();

export const categoryOf = (extras: FleetExtras, vehicleId: string): VehicleCategory => extras.categories[vehicleId] ?? 'Standard';

export function saveVehicleCategory(vehicleId: string, category: VehicleCategory) {
  save({ categories: { ...extrasDoc.get().categories, [vehicleId]: category } });
}

/** Changes a paper's number, expiry or verification. */
export function saveVehicleDocument(vehicleId: string, kind: DocKind, patch: Partial<Pick<VehicleDocument, 'reference' | 'expiry' | 'status'>>) {
  saveDocs(vehicleId, (docs) => docs.map((d) => (d.kind === kind ? { ...d, ...patch } : d)));
}

/** Adds a file (a page) to a paper; it then waits for verification. */
export function addDocumentFile(vehicleId: string, kind: DocKind, file: StoredFile, today: string) {
  saveDocs(vehicleId, (docs) => docs.map((d) => (d.kind === kind ? { ...d, files: [...d.files, file], status: 'Pending', uploadedAt: today } : d)));
}

/** Removes one file from a paper; with no files left the paper shows as not uploaded. */
export function removeDocumentFile(vehicleId: string, kind: DocKind, key: string) {
  saveDocs(vehicleId, (docs) =>
    docs.map((d) => {
      if (d.kind !== kind) return d;
      const files = d.files.filter((f) => f.key !== key);
      return files.length ? { ...d, files } : { ...d, files, status: 'Not uploaded', uploadedAt: undefined };
    })
  );
}

export function addGpsEvent(vehicleId: string, event: Omit<GpsEvent, 'id'>) {
  const extras = extrasDoc.get();
  save({ gpsEvents: { ...extras.gpsEvents, [vehicleId]: [{ ...event, id: newId('GPS') }, ...(extras.gpsEvents[vehicleId] ?? [])] } });
}
