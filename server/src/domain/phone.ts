// Phone numbers with a country code, the same rules in the server, the admin portal and the customer app.
// The country list (name and dialling code) was generated from libphonenumber-js; India is first and the default.
// Keep the three copies identical: server/src/domain/phone.ts, admin/src/lib/phone.ts, customer/src/lib/phone.ts.

export interface Country {
  iso: string;
  name: string;
  dial: string;
}

const RAW: [string, string, string][] = [
  ['IN', "India", '91'],
  ['AF', "Afghanistan", '93'],
  ['AX', "Åland Islands", '358'],
  ['AL', "Albania", '355'],
  ['DZ', "Algeria", '213'],
  ['AS', "American Samoa", '1'],
  ['AD', "Andorra", '376'],
  ['AO', "Angola", '244'],
  ['AI', "Anguilla", '1'],
  ['AG', "Antigua & Barbuda", '1'],
  ['AR', "Argentina", '54'],
  ['AM', "Armenia", '374'],
  ['AW', "Aruba", '297'],
  ['AC', "Ascension Island", '247'],
  ['AU', "Australia", '61'],
  ['AT', "Austria", '43'],
  ['AZ', "Azerbaijan", '994'],
  ['BS', "Bahamas", '1'],
  ['BH', "Bahrain", '973'],
  ['BD', "Bangladesh", '880'],
  ['BB', "Barbados", '1'],
  ['BY', "Belarus", '375'],
  ['BE', "Belgium", '32'],
  ['BZ', "Belize", '501'],
  ['BJ', "Benin", '229'],
  ['BM', "Bermuda", '1'],
  ['BT', "Bhutan", '975'],
  ['BO', "Bolivia", '591'],
  ['BA', "Bosnia & Herzegovina", '387'],
  ['BW', "Botswana", '267'],
  ['BR', "Brazil", '55'],
  ['IO', "British Indian Ocean Territory", '246'],
  ['VG', "British Virgin Islands", '1'],
  ['BN', "Brunei", '673'],
  ['BG', "Bulgaria", '359'],
  ['BF', "Burkina Faso", '226'],
  ['BI', "Burundi", '257'],
  ['KH', "Cambodia", '855'],
  ['CM', "Cameroon", '237'],
  ['CA', "Canada", '1'],
  ['CV', "Cape Verde", '238'],
  ['BQ', "Caribbean Netherlands", '599'],
  ['KY', "Cayman Islands", '1'],
  ['CF', "Central African Republic", '236'],
  ['TD', "Chad", '235'],
  ['CL', "Chile", '56'],
  ['CN', "China", '86'],
  ['CX', "Christmas Island", '61'],
  ['CC', "Cocos (Keeling) Islands", '61'],
  ['CO', "Colombia", '57'],
  ['KM', "Comoros", '269'],
  ['CG', "Congo - Brazzaville", '242'],
  ['CD', "Congo - Kinshasa", '243'],
  ['CK', "Cook Islands", '682'],
  ['CR', "Costa Rica", '506'],
  ['CI', "Côte d’Ivoire", '225'],
  ['HR', "Croatia", '385'],
  ['CU', "Cuba", '53'],
  ['CW', "Curaçao", '599'],
  ['CY', "Cyprus", '357'],
  ['CZ', "Czechia", '420'],
  ['DK', "Denmark", '45'],
  ['DJ', "Djibouti", '253'],
  ['DM', "Dominica", '1'],
  ['DO', "Dominican Republic", '1'],
  ['EC', "Ecuador", '593'],
  ['EG', "Egypt", '20'],
  ['SV', "El Salvador", '503'],
  ['GQ', "Equatorial Guinea", '240'],
  ['ER', "Eritrea", '291'],
  ['EE', "Estonia", '372'],
  ['SZ', "Eswatini", '268'],
  ['ET', "Ethiopia", '251'],
  ['FK', "Falkland Islands", '500'],
  ['FO', "Faroe Islands", '298'],
  ['FJ', "Fiji", '679'],
  ['FI', "Finland", '358'],
  ['FR', "France", '33'],
  ['GF', "French Guiana", '594'],
  ['PF', "French Polynesia", '689'],
  ['GA', "Gabon", '241'],
  ['GM', "Gambia", '220'],
  ['GE', "Georgia", '995'],
  ['DE', "Germany", '49'],
  ['GH', "Ghana", '233'],
  ['GI', "Gibraltar", '350'],
  ['GR', "Greece", '30'],
  ['GL', "Greenland", '299'],
  ['GD', "Grenada", '1'],
  ['GP', "Guadeloupe", '590'],
  ['GU', "Guam", '1'],
  ['GT', "Guatemala", '502'],
  ['GG', "Guernsey", '44'],
  ['GN', "Guinea", '224'],
  ['GW', "Guinea-Bissau", '245'],
  ['GY', "Guyana", '592'],
  ['HT', "Haiti", '509'],
  ['HN', "Honduras", '504'],
  ['HK', "Hong Kong SAR China", '852'],
  ['HU', "Hungary", '36'],
  ['IS', "Iceland", '354'],
  ['ID', "Indonesia", '62'],
  ['IR', "Iran", '98'],
  ['IQ', "Iraq", '964'],
  ['IE', "Ireland", '353'],
  ['IM', "Isle of Man", '44'],
  ['IL', "Israel", '972'],
  ['IT', "Italy", '39'],
  ['JM', "Jamaica", '1'],
  ['JP', "Japan", '81'],
  ['JE', "Jersey", '44'],
  ['JO', "Jordan", '962'],
  ['KZ', "Kazakhstan", '7'],
  ['KE', "Kenya", '254'],
  ['KI', "Kiribati", '686'],
  ['XK', "Kosovo", '383'],
  ['KW', "Kuwait", '965'],
  ['KG', "Kyrgyzstan", '996'],
  ['LA', "Laos", '856'],
  ['LV', "Latvia", '371'],
  ['LB', "Lebanon", '961'],
  ['LS', "Lesotho", '266'],
  ['LR', "Liberia", '231'],
  ['LY', "Libya", '218'],
  ['LI', "Liechtenstein", '423'],
  ['LT', "Lithuania", '370'],
  ['LU', "Luxembourg", '352'],
  ['MO', "Macao SAR China", '853'],
  ['MG', "Madagascar", '261'],
  ['MW', "Malawi", '265'],
  ['MY', "Malaysia", '60'],
  ['MV', "Maldives", '960'],
  ['ML', "Mali", '223'],
  ['MT', "Malta", '356'],
  ['MH', "Marshall Islands", '692'],
  ['MQ', "Martinique", '596'],
  ['MR', "Mauritania", '222'],
  ['MU', "Mauritius", '230'],
  ['YT', "Mayotte", '262'],
  ['MX', "Mexico", '52'],
  ['FM', "Micronesia", '691'],
  ['MD', "Moldova", '373'],
  ['MC', "Monaco", '377'],
  ['MN', "Mongolia", '976'],
  ['ME', "Montenegro", '382'],
  ['MS', "Montserrat", '1'],
  ['MA', "Morocco", '212'],
  ['MZ', "Mozambique", '258'],
  ['MM', "Myanmar (Burma)", '95'],
  ['NA', "Namibia", '264'],
  ['NR', "Nauru", '674'],
  ['NP', "Nepal", '977'],
  ['NL', "Netherlands", '31'],
  ['NC', "New Caledonia", '687'],
  ['NZ', "New Zealand", '64'],
  ['NI', "Nicaragua", '505'],
  ['NE', "Niger", '227'],
  ['NG', "Nigeria", '234'],
  ['NU', "Niue", '683'],
  ['NF', "Norfolk Island", '672'],
  ['KP', "North Korea", '850'],
  ['MK', "North Macedonia", '389'],
  ['MP', "Northern Mariana Islands", '1'],
  ['NO', "Norway", '47'],
  ['OM', "Oman", '968'],
  ['PK', "Pakistan", '92'],
  ['PW', "Palau", '680'],
  ['PS', "Palestinian Territories", '970'],
  ['PA', "Panama", '507'],
  ['PG', "Papua New Guinea", '675'],
  ['PY', "Paraguay", '595'],
  ['PE', "Peru", '51'],
  ['PH', "Philippines", '63'],
  ['PL', "Poland", '48'],
  ['PT', "Portugal", '351'],
  ['PR', "Puerto Rico", '1'],
  ['QA', "Qatar", '974'],
  ['RE', "Réunion", '262'],
  ['RO', "Romania", '40'],
  ['RU', "Russia", '7'],
  ['RW', "Rwanda", '250'],
  ['WS', "Samoa", '685'],
  ['SM', "San Marino", '378'],
  ['ST', "São Tomé & Príncipe", '239'],
  ['SA', "Saudi Arabia", '966'],
  ['SN', "Senegal", '221'],
  ['RS', "Serbia", '381'],
  ['SC', "Seychelles", '248'],
  ['SL', "Sierra Leone", '232'],
  ['SG', "Singapore", '65'],
  ['SX', "Sint Maarten", '1'],
  ['SK', "Slovakia", '421'],
  ['SI', "Slovenia", '386'],
  ['SB', "Solomon Islands", '677'],
  ['SO', "Somalia", '252'],
  ['ZA', "South Africa", '27'],
  ['KR', "South Korea", '82'],
  ['SS', "South Sudan", '211'],
  ['ES', "Spain", '34'],
  ['LK', "Sri Lanka", '94'],
  ['BL', "St. Barthélemy", '590'],
  ['SH', "St. Helena", '290'],
  ['KN', "St. Kitts & Nevis", '1'],
  ['LC', "St. Lucia", '1'],
  ['MF', "St. Martin", '590'],
  ['PM', "St. Pierre & Miquelon", '508'],
  ['VC', "St. Vincent & Grenadines", '1'],
  ['SD', "Sudan", '249'],
  ['SR', "Suriname", '597'],
  ['SJ', "Svalbard & Jan Mayen", '47'],
  ['SE', "Sweden", '46'],
  ['CH', "Switzerland", '41'],
  ['SY', "Syria", '963'],
  ['TW', "Taiwan", '886'],
  ['TJ', "Tajikistan", '992'],
  ['TZ', "Tanzania", '255'],
  ['TH', "Thailand", '66'],
  ['TL', "Timor-Leste", '670'],
  ['TG', "Togo", '228'],
  ['TK', "Tokelau", '690'],
  ['TO', "Tonga", '676'],
  ['TT', "Trinidad & Tobago", '1'],
  ['TA', "Tristan da Cunha", '290'],
  ['TN', "Tunisia", '216'],
  ['TR', "Türkiye", '90'],
  ['TM', "Turkmenistan", '993'],
  ['TC', "Turks & Caicos Islands", '1'],
  ['TV', "Tuvalu", '688'],
  ['VI', "U.S. Virgin Islands", '1'],
  ['UG', "Uganda", '256'],
  ['UA', "Ukraine", '380'],
  ['AE', "United Arab Emirates", '971'],
  ['GB', "United Kingdom", '44'],
  ['US', "United States", '1'],
  ['UY', "Uruguay", '598'],
  ['UZ', "Uzbekistan", '998'],
  ['VU', "Vanuatu", '678'],
  ['VA', "Vatican City", '39'],
  ['VE', "Venezuela", '58'],
  ['VN', "Vietnam", '84'],
  ['WF', "Wallis & Futuna", '681'],
  ['EH', "Western Sahara", '212'],
  ['YE', "Yemen", '967'],
  ['ZM', "Zambia", '260'],
  ['ZW', "Zimbabwe", '263'],
];

export const COUNTRIES: Country[] = RAW.map(([iso, name, dial]) => ({ iso, name, dial }));
export const DEFAULT_COUNTRY: Country = COUNTRIES[0];

/** For a dialling code shared by several countries, the one shown when only the code is known. */
const PREFERRED: Record<string, string> = {"1":"US","7":"RU","39":"IT","44":"GB","47":"NO","61":"AU","212":"MA","262":"RE","290":"SH","358":"FI","590":"GP","599":"CW"};
const BY_DIAL = new Map<string, Country>();
for (const c of COUNTRIES) if (!BY_DIAL.has(c.dial) || PREFERRED[c.dial] === c.iso) BY_DIAL.set(c.dial, c);

export const countryByIso = (iso: string) => COUNTRIES.find((c) => c.iso === iso);

/**
 * Splits a saved or typed number into its country and the number without the code. Numbers saved before country
 * codes were added (no "+") are read as India: "98765 43210", "098765 43210" and "919876543210" all become +91.
 */
export function splitPhone(value: string | null | undefined, fallback: Country = DEFAULT_COUNTRY): { country: Country; national: string } {
  const text = String(value ?? '').trim();
  if (!text) return { country: fallback, national: '' };
  const digits = text.replace(/\D/g, '');
  if (text.startsWith('+')) {
    for (let n = Math.min(4, digits.length - 1); n >= 1; n--) {
      const c = BY_DIAL.get(digits.slice(0, n));
      if (c) return { country: c, national: digits.slice(n) };
    }
    return { country: fallback, national: digits };
  }
  const plain = digits.replace(/^0+/, '');
  if (plain.length === 12 && plain.startsWith('91')) return { country: DEFAULT_COUNTRY, national: plain.slice(2) };
  return { country: DEFAULT_COUNTRY, national: plain };
}

/** "+91 9847527321" (what the phone fields hand to the forms); empty when no number was typed. */
export function joinPhone(country: Country, national: string) {
  const digits = national.replace(/\D/g, '');
  return digits ? `+${country.dial} ${digits}` : '';
}

/** The number as saved: "+919847527321". Null when empty. */
export function storedPhone(value: string | null | undefined): string | null {
  const { country, national } = splitPhone(value);
  return national ? `+${country.dial}${national}` : null;
}

/**
 * Why a number is not valid, or undefined when it is. India: a 10-digit mobile number starting with 6, 7, 8 or 9
 * (with landline: also an STD code + number, 10 digits without the leading 0). Other countries: 6 to 14 digits after
 * the code.
 */
export function phoneProblem(value: string | null | undefined, required = false, landline = false): string | undefined {
  const { country, national } = splitPhone(value);
  if (!national) return required ? 'Enter a phone number.' : undefined;
  if (country.iso === 'IN') {
    if (landline) return /^[2-9]\d{9}$/.test(national) ? undefined : 'Enter a 10-digit Indian number (mobile, or STD code + landline without the 0).';
    return /^[6-9]\d{9}$/.test(national) ? undefined : 'Enter a 10-digit Indian mobile number (starts with 6, 7, 8 or 9).';
  }
  if (!/^\d{6,14}$/.test(national) || country.dial.length + national.length > 15) return `Enter a valid ${country.name} phone number (without the +${country.dial}).`;
  return undefined;
}
