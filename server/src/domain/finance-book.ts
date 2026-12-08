import type { Json } from './mappers';

/** The finance book (payments, refunds, ledger, fines, loans) is one settings document, written by the admin portal and the server. */
export const FINANCE_BOOK_KEY = 'finance.book';
const LISTS = ['ledgerExtras', 'payments', 'refunds', 'fines', 'loanTerms', 'emiPayments'] as const;

const idOf = (x: unknown) => (x && typeof x === 'object' && typeof (x as Json).id === 'string' ? ((x as Json).id as string) : null);
const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/**
 * Merges a finance book saved by the admin portal into the stored one, so nothing the portal has not seen is lost.
 *
 * The portal saves its whole copy. Entries the server added after the portal loaded (an online payment, its ledger
 * line) are not in that copy. \`known\` lists, per list, the ids the portal had: an entry missing from the save that
 * the portal knew was deleted on purpose; one it never knew is kept. Without \`known\` (an older portal), nothing
 * stored is dropped.
 */
export function mergeFinanceBook(stored: Json, incoming: Json, known?: Record<string, unknown>): Json {
  const out: Json = { ...stored, ...incoming };
  for (const key of LISTS) {
    const inc = key in incoming ? asList(incoming[key]) : asList(stored[key]);
    const incIds = new Set(inc.map(idOf).filter(Boolean) as string[]);
    const knew = known && Array.isArray(known[key]) ? new Set((known[key] as unknown[]).map(String)) : null;
    const kept = asList(stored[key]).filter((x) => {
      const id = idOf(x);
      if (!id || incIds.has(id)) return false;
      return knew ? !knew.has(id) : true;
    });
    out[key] = [...kept, ...inc];
  }
  return out;
}
