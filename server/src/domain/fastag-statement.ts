/**
 * Level 12: reading rows of a bank's FASTag statement (CSV or Excel downloaded from the bank's fleet portal).
 * Banks use different column names and date styles, so the admin portal sends each row with the columns the user
 * matched (reference, date/time, plaza, amount or debit/credit, type, tag ID, vehicle number) and this turns it into
 * a toll or a recharge, or says plainly what is wrong with it.
 */

export interface StatementRowIn {
  ref?: unknown;
  date?: unknown;
  plaza?: unknown;
  amount?: unknown;
  debit?: unknown;
  credit?: unknown;
  type?: unknown;
  tag?: unknown;
  vehicle?: unknown;
  /** Every cell of the row joined, to find a car number written inside a description. */
  text?: unknown;
}

export interface StatementRow {
  kind: 'toll' | 'recharge';
  ref: string;
  /** India wall-clock time, as booking times are stored. */
  at: Date;
  /** "2026-12-08 08:30 AM" (the toll entry format). */
  dateTime: string;
  date: string;
  plaza: string;
  amount: number;
  tag: string;
  vehicle: string;
  text: string;
  /** A refund or reversal from the bank (money back, not a recharge). */
  reversal: boolean;
}

const s = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
/** Car numbers and tag IDs compared without spaces, dashes or case. */
export const plain = (v: unknown) => s(v).toUpperCase().replace(/[^A-Z0-9]/g, '');

const MONTHS: Record<string, number> = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, SEPT: 9, OCT: 10, NOV: 11, DEC: 12 };

/** A money cell: "₹1,234.50", "1234", "-85", "85.00 Dr" → number (or NaN). */
export function money(v: unknown) {
  const t = s(v).replace(/[₹,\s]|INR|Rs\.?/gi, '').replace(/(Dr|Cr)$/i, '');
  if (!t) return NaN;
  const n = Number(t.replace(/^\((.*)\)$/, '-$1'));
  return Number.isFinite(n) ? n : NaN;
}

/**
 * A statement date/time → India wall-clock Date. Accepts Excel serial numbers, 2026-12-08 08:30[:15], 08/12/2026
 * 08:30 PM, 08-12-2026, 08-Dec-2026 08:30, 8 Dec 2026. Day comes before month (Indian banks).
 */
export function statementTime(v: unknown): Date | null {
  const raw = s(v);
  if (!raw) return null;
  // Excel keeps dates as days since 30 Dec 1899 (the fraction is the time of day)
  if (/^\d{5}(\.\d+)?$/.test(raw)) {
    const serial = Number(raw);
    if (serial < 30000 || serial > 80000) return null;
    // To the minute, as toll entries are kept
    return new Date(Math.round((serial - 25569) * 1440) * 60_000);
  }
  const t = raw.replace(/\s+/g, ' ').replace(/,/g, ' ').replace(/ +/g, ' ').trim();
  let y = 0;
  let mo = 0;
  let d = 0;
  let rest = '';
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})[T ]?(.*)$/.exec(t);
  if (m) {
    [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    rest = m[4];
  } else if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4}) ?(.*)$/.exec(t))) {
    [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
    rest = m[4];
  } else if ((m = /^(\d{1,2})[- ]([A-Za-z]{3,4})[A-Za-z]*[- ](\d{2,4}) ?(.*)$/.exec(t))) {
    [d, mo, y] = [Number(m[1]), MONTHS[m[2].toUpperCase()] ?? 0, Number(m[3])];
    rest = m[4];
  } else return null;
  if (y < 100) y += 2000;
  let h = 0;
  let mi = 0;
  let sec = 0;
  const tm = /^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)? ?(AM|PM)?/i.exec(rest.replace(/^T/, '').trim());
  if (tm) {
    h = Number(tm[1]);
    mi = Number(tm[2]);
    sec = Number(tm[3] ?? 0);
    if (tm[4]) {
      h = h % 12;
      if (tm[4].toUpperCase() === 'PM') h += 12;
    }
  }
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || sec > 59) return null;
  // Seconds are checked but dropped: toll entries are kept to the minute (so a preview and the import agree)
  const at = new Date(Date.UTC(y, mo - 1, d, h, mi));
  return at.getUTCDate() === d ? at : null;
}

export const tollFormat = (at: Date) => {
  const h = at.getUTCHours();
  return `${at.toISOString().slice(0, 10)} ${String(h % 12 || 12).padStart(2, '0')}:${String(at.getUTCMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

/** One statement row → a toll or a recharge, or the reason it cannot be read. */
export function readRow(r: StatementRowIn): StatementRow | { error: string } {
  const at = statementTime(r.date);
  if (!at) return { error: s(r.date) ? `Date not understood: "${s(r.date).slice(0, 30)}"` : 'No date' };
  const debit = Math.abs(money(r.debit));
  const credit = Math.abs(money(r.credit));
  const amountCell = money(r.amount);
  const type = `${s(r.type)} ${s(r.plaza)}`.toUpperCase();
  let kind: 'toll' | 'recharge';
  let amount: number;
  if (debit > 0) {
    kind = 'toll';
    amount = debit;
  } else if (credit > 0) {
    kind = 'recharge';
    amount = credit;
  } else if (Number.isFinite(amountCell) && amountCell !== 0) {
    amount = Math.abs(amountCell);
    const isCredit = /\b(CR|CREDIT|RECHARGE|TOP ?UP|LOAD|REFUND|REVERSAL)\b/.test(type) || /CR$/i.test(s(r.amount));
    kind = isCredit ? 'recharge' : 'toll';
  } else return { error: 'No amount' };
  amount = Math.round(amount * 100) / 100;
  return {
    kind,
    ref: s(r.ref).slice(0, 60),
    at,
    dateTime: tollFormat(at),
    date: at.toISOString().slice(0, 10),
    plaza: s(r.plaza).replace(/\s+/g, ' ').slice(0, 120),
    amount,
    tag: plain(r.tag),
    vehicle: plain(r.vehicle),
    text: plain(r.text),
    reversal: kind === 'recharge' && /\b(REFUND|REVERSAL|REVERSED|CHARGEBACK)\b/.test(type),
  };
}
