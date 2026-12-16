/**
 * A car's papers: three slots, RC, Insurance and PUC, each holding one or more files (e.g. RC front and back).
 * They are kept in the "fleet.extras" setting (documents[vehicleId]). Older lists (RC, fitness, road tax and
 * separate "RC (page 2)", "Insurance policy", "PUC certificate" rows) are read into the three slots.
 * The admin app (services/fleet.ts) reads them the same way.
 */
export type DocKind = 'rc' | 'insurance' | 'puc';
export type DocStatus = 'Verified' | 'Pending' | 'Not uploaded' | 'Rejected';
export interface DocFile {
  key: string;
  name: string;
  type: string;
  size: number;
}
export interface VehicleDoc {
  id: string;
  kind: DocKind;
  name: string;
  reference: string;
  expiry?: string;
  status: DocStatus;
  uploadedAt?: string;
  files: DocFile[];
}

type Json = Record<string, unknown>;

export const DOC_KINDS: DocKind[] = ['rc', 'insurance', 'puc'];
export const DOC_NAMES: Record<DocKind, string> = { rc: 'Registration certificate (RC)', insurance: 'Insurance', puc: 'Pollution under control (PUC)' };
export const DOC_SHORT: Record<DocKind, string> = { rc: 'RC', insurance: 'Insurance', puc: 'PUC' };
const SUFFIX: Record<DocKind, string> = { rc: 'rc', insurance: 'ins', puc: 'puc' };
const NOT_RECORDED = 'Not recorded';

/** Which slot an older document row belongs to, if any. */
function kindOf(d: Json): DocKind | null {
  if (DOC_KINDS.includes(d.kind as DocKind)) return d.kind as DocKind;
  const id = String(d.id ?? '');
  const name = String(d.name ?? '').trim();
  if (/-rc$/.test(id) || /^(RC\b|registration certificate)/i.test(name)) return 'rc';
  if (/-ins$/.test(id) || /^insurance/i.test(name)) return 'insurance';
  if (/-puc$/.test(id) || /^(PUC\b|pollution)/i.test(name)) return 'puc';
  return null;
}

const filesOf = (d: Json): DocFile[] => {
  const list = Array.isArray(d.files) ? d.files : d.file ? [d.file] : [];
  return list.filter((f): f is DocFile => !!f && typeof f === 'object' && typeof (f as Json).key === 'string');
};

/** The three slots of one car, from whatever list is stored for it. */
export function vehicleDocs(vehicleId: string, stored: unknown): VehicleDoc[] {
  const rows = (Array.isArray(stored) ? stored : []).filter((d): d is Json => !!d && typeof d === 'object');
  return DOC_KINDS.map((kind) => {
    const mine = rows.filter((d) => kindOf(d) === kind);
    const files: DocFile[] = [];
    for (const d of mine) for (const f of filesOf(d)) if (!files.some((x) => x.key === f.key)) files.push(f);
    const withFiles = mine.filter((d) => filesOf(d).length);
    const statuses = withFiles.map((d) => String(d.status));
    const status: DocStatus = !files.length
      ? 'Not uploaded'
      : statuses.includes('Rejected')
        ? 'Rejected'
        : statuses.length && statuses.every((s) => s === 'Verified')
          ? 'Verified'
          : 'Pending';
    const reference = mine.map((d) => String(d.reference ?? '').trim()).find((r) => r && r !== NOT_RECORDED) ?? NOT_RECORDED;
    const expiry = mine.map((d) => d.expiry).find((e): e is string => typeof e === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e));
    const uploadedAt = withFiles.map((d) => d.uploadedAt).filter((u): u is string => typeof u === 'string').sort().pop();
    return {
      id: `${vehicleId}-${SUFFIX[kind]}`,
      kind,
      name: DOC_NAMES[kind],
      reference,
      ...(expiry ? { expiry } : {}),
      status,
      ...(uploadedAt ? { uploadedAt } : {}),
      files,
    };
  });
}
