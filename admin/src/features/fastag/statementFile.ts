/**
 * Level 12: reads a bank's FASTag statement (CSV, or Excel .xlsx) in the browser, finds the header row and guesses which
 * column is which. The rows are then checked and saved by KeyGo's server.
 *
 * .xlsx files are zip archives of XML; they are opened with the browser's own unzip (DecompressionStream), so no extra
 * library is needed. Old .xls files are not supported: open them in Excel and save as .xlsx or CSV.
 */

export interface StatementTable {
  headers: string[];
  rows: string[][];
}

export const STATEMENT_FIELDS = ['ref', 'date', 'plaza', 'amount', 'debit', 'credit', 'type', 'tag', 'vehicle'] as const;
export type StatementField = (typeof STATEMENT_FIELDS)[number];
export type ColumnMap = Record<StatementField, number>;

export const FIELD_LABELS: Record<StatementField, string> = {
  ref: 'Transaction / reference no.',
  date: 'Date and time',
  plaza: 'Toll plaza / description',
  amount: 'Amount',
  debit: 'Debit (toll)',
  credit: 'Credit (recharge)',
  type: 'Type (Dr / Cr)',
  tag: 'FASTag ID',
  vehicle: 'Vehicle number',
};

// ---------------------------------------------------------------- CSV

function parseCsv(text: string): string[][] {
  const clean = text.replace(/^﻿/, '');
  // The header row may come after a few lines of account details, so look at the busiest of the first lines
  const sample = clean.split(/\r?\n/).slice(0, 40);
  const delim = ([',', ';', '\t', '|'] as const).map((d) => [d, Math.max(...sample.map((l) => l.split(d).length))] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (quoted) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === delim) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.map((r) => r.map((c) => c.trim()));
}

// ---------------------------------------------------------------- XLSX

async function unzip(buf: ArrayBuffer, wanted: (name: string) => boolean): Promise<Map<string, string>> {
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('This is not an Excel (.xlsx) file. Save it as .xlsx or CSV and try again.');
  const entries = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const out = new Map<string, string>();
  const decoder = new TextDecoder();
  for (let n = 0; n < entries; n++) {
    if (view.getUint32(p, true) !== 0x02014b50) break;
    const method = view.getUint16(p + 10, true);
    const size = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (!wanted(name)) continue;
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + size);
    if (method === 0) out.set(name, decoder.decode(data));
    else if (method === 8) {
      if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot open Excel files. Save the statement as CSV and try again.');
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      out.set(name, await new Response(stream).text());
    }
  }
  return out;
}

const tags = (doc: Document | Element, name: string) => Array.from(doc.getElementsByTagNameNS('*', name));
const colIndex = (ref: string) => {
  const letters = /^[A-Z]+/.exec(ref.toUpperCase())?.[0] ?? '';
  return letters.split('').reduce((t, ch) => t * 26 + ch.charCodeAt(0) - 64, 0) - 1;
};

async function parseXlsx(buf: ArrayBuffer): Promise<string[][]> {
  const files = await unzip(buf, (n) => n === 'xl/workbook.xml' || n === 'xl/_rels/workbook.xml.rels' || n === 'xl/sharedStrings.xml' || n.startsWith('xl/worksheets/sheet'));
  const xml = (s?: string) => (s ? new DOMParser().parseFromString(s, 'application/xml') : null);
  // The first sheet in the workbook (not always sheet1.xml)
  let sheetPath = 'xl/worksheets/sheet1.xml';
  const wb = xml(files.get('xl/workbook.xml'));
  const rels = xml(files.get('xl/_rels/workbook.xml.rels'));
  const first = wb ? tags(wb, 'sheet')[0] : undefined;
  const rid = first?.getAttribute('r:id') ?? first?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
  if (rid && rels) {
    const target = tags(rels, 'Relationship').find((r) => r.getAttribute('Id') === rid)?.getAttribute('Target');
    if (target) sheetPath = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
  }
  const sheet = xml(files.get(sheetPath) ?? [...files.entries()].find(([k]) => k.startsWith('xl/worksheets/sheet'))?.[1]);
  if (!sheet) throw new Error('No sheet found in this Excel file.');
  const ss = xml(files.get('xl/sharedStrings.xml'));
  const shared = ss ? tags(ss, 'si').map((si) => tags(si, 't').map((t) => t.textContent ?? '').join('')) : [];
  const rows: string[][] = [];
  for (const r of tags(sheet, 'row')) {
    const row: string[] = [];
    let next = 0;
    for (const c of tags(r, 'c')) {
      const ref = c.getAttribute('r');
      const at = ref ? colIndex(ref) : next;
      next = at + 1;
      const type = c.getAttribute('t');
      const v = tags(c, 'v')[0]?.textContent ?? '';
      let value = v;
      if (type === 's') value = shared[Number(v)] ?? '';
      else if (type === 'inlineStr') value = tags(c, 't').map((t) => t.textContent ?? '').join('');
      else if (type === 'b') value = v === '1' ? 'TRUE' : 'FALSE';
      while (row.length < at) row.push('');
      row[at] = value.trim();
    }
    rows.push(row);
  }
  return rows;
}

// ---------------------------------------------------------------- header row and columns

const GUESS: [StatementField, RegExp][] = [
  ['ref', /(trans(action)?|txn|seq(uence)?)\s*(id|ref|no|number|#)|reference|ref\.?\s*no|\brrn\b|\butr\b/i],
  ['date', /date|time/i],
  ['plaza', /plaza|toll\s*name|lane|description|narration|particular|remark|location/i],
  // Before debit/credit, so a "Dr/Cr" column is taken as the type, not as the debit amount
  ['type', /\btype\b|dr\s*\/\s*cr|cr\s*\/\s*dr|activity|nature/i],
  ['debit', /debit|\bdr\b|withdraw/i],
  ['credit', /credit|\bcr\b|recharge\s*amount|deposit/i],
  ['amount', /amount|amt|value/i],
  ['tag', /tag\s*(id|no|number)|fastag|\btid\b|\btag\b/i],
  ['vehicle', /vehicle|\bveh\b|\bvrn\b|registration|plate|reg\.?\s*no/i],
];

function findHeader(rows: string[][]) {
  let best = -1;
  let bestScore = 1;
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    const score = new Set(rows[i].flatMap((h) => GUESS.filter(([, re]) => h && h.length < 60 && re.test(h)).map(([f]) => f))).size;
    if (score > bestScore) {
      best = i;
      bestScore = score;
    }
  }
  return best;
}

/** Best guess of which column holds each field (-1 = none). */
export function guessColumns(headers: string[]): ColumnMap {
  const map = Object.fromEntries(STATEMENT_FIELDS.map((f) => [f, -1])) as ColumnMap;
  const used = new Set<number>();
  const pick = (f: StatementField, test: (h: string) => boolean) => {
    if (map[f] >= 0) return;
    const i = headers.findIndex((h, idx) => !used.has(idx) && !/balance|opening|closing/i.test(h) && test(h));
    if (i >= 0) {
      map[f] = i;
      used.add(i);
    }
  };
  // Date and time in one column first, then any date column
  pick('date', (h) => /date/i.test(h) && /time/i.test(h));
  pick('date', (h) => /(trans(action)?|txn|travel|reader|toll)\s*date/i.test(h));
  for (const [f, re] of GUESS) pick(f, (h) => re.test(h));
  return map;
}

export async function readStatementFile(file: File): Promise<StatementTable> {
  const name = file.name.toLowerCase();
  if (file.size > 15 * 1024 * 1024) throw new Error('The file is larger than 15 MB. Download one month at a time.');
  if (name.endsWith('.xls')) throw new Error('Old Excel files (.xls) cannot be read. Open it in Excel and save as .xlsx or CSV.');
  const all = name.endsWith('.xlsx') ? await parseXlsx(await file.arrayBuffer()) : parseCsv(await file.text());
  const h = findHeader(all);
  if (h < 0) throw new Error('Could not find the column headings (date, amount…) in this file.');
  const headers = all[h].map((x, i) => x || `Column ${i + 1}`);
  const headerKey = all[h].join('|');
  const rows = all
    .slice(h + 1)
    .filter((r) => r.some((c) => c !== '') && r.join('|') !== headerKey)
    .map((r) => headers.map((_, i) => r[i] ?? ''));
  if (!rows.length) throw new Error('The statement has no rows under the headings.');
  return { headers, rows };
}

/** The rows to send to KeyGo's server, using the chosen columns. */
export function statementRows(table: StatementTable, map: ColumnMap) {
  return table.rows.map((r) => {
    const out: Record<string, string> = { text: r.join(' ') };
    for (const f of STATEMENT_FIELDS) if (map[f] >= 0) out[f] = r[map[f]] ?? '';
    return out;
  });
}
