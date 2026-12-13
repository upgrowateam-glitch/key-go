/**
 * First checks on an Indian driving licence number, done on KeyGo's server without any outside service:
 * the format, a real state code, an RTO number and a sensible year of issue. A pass only means the number could be
 * real: staff still check it on the Parivahan website (or in the customer's mParivahan app).
 */

export const STATE_CODES: Record<string, string> = {
  AN: 'Andaman & Nicobar',
  AP: 'Andhra Pradesh',
  AR: 'Arunachal Pradesh',
  AS: 'Assam',
  BR: 'Bihar',
  CH: 'Chandigarh',
  CG: 'Chhattisgarh',
  CT: 'Chhattisgarh',
  DD: 'Daman & Diu',
  DL: 'Delhi',
  DN: 'Dadra & Nagar Haveli',
  GA: 'Goa',
  GJ: 'Gujarat',
  HP: 'Himachal Pradesh',
  HR: 'Haryana',
  JH: 'Jharkhand',
  JK: 'Jammu & Kashmir',
  KA: 'Karnataka',
  KL: 'Kerala',
  LA: 'Ladakh',
  LD: 'Lakshadweep',
  MH: 'Maharashtra',
  ML: 'Meghalaya',
  MN: 'Manipur',
  MP: 'Madhya Pradesh',
  MZ: 'Mizoram',
  NL: 'Nagaland',
  OD: 'Odisha',
  OR: 'Odisha',
  PB: 'Punjab',
  PY: 'Puducherry',
  RJ: 'Rajasthan',
  SK: 'Sikkim',
  TN: 'Tamil Nadu',
  TG: 'Telangana',
  TS: 'Telangana',
  TR: 'Tripura',
  UA: 'Uttarakhand',
  UK: 'Uttarakhand',
  UP: 'Uttar Pradesh',
  WB: 'West Bengal',
};

export interface LicenceNumberCheck {
  /** Written the usual way: "KL13 20190012345". */
  number: string;
  ok: boolean;
  state?: string;
  rto?: string;
  year?: number;
  problems: string[];
}

/** Checks a licence number (typed or read from the photo). */
export function checkLicenceNumber(raw: string, today = new Date()): LicenceNumberCheck {
  const compact = raw.toUpperCase().replace(/[\s-]/g, '');
  const problems: string[] = [];
  const m = /^([A-Z]{2})(\d{2})(\d{4})(\d{7})$/.exec(compact);
  const old = m ? null : /^([A-Z]{2})(\d{2})(\d{6,11})$/.exec(compact);
  if (!m && !old) {
    return { number: raw.trim(), ok: false, problems: ['The number is not in the licence format (2 letters for the state, then the RTO number and the licence number).'] };
  }
  const code = (m ?? old)![1];
  const rto = (m ?? old)![2];
  const state = STATE_CODES[code];
  if (!state) problems.push(`"${code}" is not an Indian state code.`);
  if (rto === '00') problems.push('The RTO number cannot be 00.');
  let year: number | undefined;
  if (m) {
    year = Number(m[3]);
    if (year < 1950 || year > today.getFullYear()) problems.push(`The year of issue (${year}) is not possible.`);
  }
  const number = m ? `${code}${rto} ${m[3]}${m[4]}` : `${code}${rto} ${old![3]}`;
  return { number, ok: !problems.length, state, rto, year, problems };
}

/**
 * The government Sarathi site, opened on the licence's state, where anyone can look up a licence: menu Others →
 * DL Search, then the licence number and date of birth. (The old parivahan.gov.in/rcdlstatus page was removed, and
 * Sarathi only allows DL Search from its own menu, so the link opens the state's home page.)
 */
export function sarathiUrl(stateCode?: string) {
  const code = (stateCode ?? '').toUpperCase();
  // Sarathi uses the current codes: Telangana TG, Odisha OD, Uttarakhand UK, Chhattisgarh CG
  const current: Record<string, string> = { TS: 'TG', OR: 'OD', UA: 'UK', CT: 'CG' };
  const st = current[code] ?? code;
  return STATE_CODES[code] ? `https://sarathi.parivahan.gov.in/sarathiservice/sarathiHomePublic.do?stCd=${st}` : 'https://sarathi.parivahan.gov.in/sarathiservice/stateSelection.do';
}
