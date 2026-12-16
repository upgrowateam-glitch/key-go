import { contrastRatio, ensureContrast, mix, normalizeHex, readableOn, withAlpha } from './colorUtils';

/** The two colors an admin can change from Theme Settings. */
export interface ThemeSeed {
  primary: string;
  secondary: string;
}

/** Default KeyGo palette (deep green / sage / warm orange / yellow). */
export const DEFAULT_THEME_SEED: ThemeSeed = {
  primary: '#0C3B2E',
  secondary: '#6D9773',
};

/** Fixed brand colors that are not user-configurable. */
export const BRAND = {
  accentWarm: '#B46617', // warm orange — sparing highlights / important info
  highlight: '#FFBA00',  // yellow — badges, active nav, key figures
  charcoal: '#1F2421',   // body text
  white: '#FFFFFF',
} as const;

const status = (text: string, bg: string, border: string) => ({ text, bg, border });

/** Light (default) or dark, chosen with the switch in the top bar. */
export type ThemeMode = 'light' | 'dark';

/**
 * Builds every color token the UI uses from a seed.
 * Screens must read colors from here (via `useThemeColors`) — never hardcode palette values.
 */
export function buildTheme(seed: ThemeSeed, mode: ThemeMode = 'light') {
  return mode === 'dark' ? buildDarkTheme(seed) : buildLightTheme(seed);
}

/** Lightens a dark brand color as far as it can while white text on it still passes WCAG AA (used for chart bars in dark mode). */
function liftForDark(color: string) {
  let best = normalizeHex(color) ?? color;
  for (let t = 0.05; t <= 0.8; t += 0.05) {
    const candidate = mix(color, BRAND.white, t);
    if (contrastRatio(candidate, BRAND.white) < 4.6) break;
    best = candidate;
  }
  return best;
}

/** Dark mode: same tokens as the light theme, so every screen follows without changes. */
function buildDarkTheme(seed: ThemeSeed): ReturnType<typeof buildLightTheme> {
  const white = BRAND.white;
  const base = mix(seed.primary, '#0A0F0D', 0.86);
  const bg = base;
  const bg2 = mix(base, white, 0.035);
  const card = mix(base, white, 0.06);
  const cardElevated = mix(base, white, 0.1);
  const txt = '#E6ECE8';
  const muted = '#9BA8A1';

  // Brand fills (green buttons, highlighted cards, the sidebar) are exactly the light theme's colours
  const fill = (c: string) => {
    const on = readableOn(c);
    return { fill: ensureContrast(c, on, 4.5), on };
  };
  const p = fill(seed.primary);
  const s = fill(seed.secondary);
  const primary = p.fill;
  const onPrimary = p.on;
  const secondary = s.fill;
  const onSecondaryText = s.on;

  const primarySoft = mix(primary, card, 0.72);
  const secondarySoft = mix(secondary, card, 0.72);
  const primaryText = ensureContrast(primary, primarySoft, 4.5);
  const secondaryText = ensureContrast(secondary, secondarySoft, 4.5);
  const warmText = ensureContrast(BRAND.accentWarm, card, 4.5);

  // The sidebar and top bar keep the same deep brand colour as in light mode
  const nav = primary;
  const onNav = readableOn(nav);
  const navActive = contrastRatio(BRAND.highlight, nav) >= 3 ? BRAND.highlight : onNav;

  const soft = (c: string) => mix(c, card, 0.82);
  const edge = (c: string) => mix(c, card, 0.55);
  const success = '#5BC98C';
  const info = '#6AA8F0';
  const warning = '#E3A33A';
  const danger = '#EF6A60';
  const violet = '#B394F0';
  const neutral = '#B5C0BA';
  // A dark yellow tint; text on it uses txt (light here, charcoal in the light theme)
  const highlightSoft = mix(BRAND.highlight, card, 0.8);

  return {
    bg,
    bg2,
    card,
    cardElevated,
    line: withAlpha(white, 0.09),
    lineStrong: withAlpha(white, 0.16),
    txt,
    muted,

    primary,
    onPrimary,
    primaryText,
    primarySoft,
    primaryBorder: mix(primary, card, 0.4),

    secondary,
    onSecondary: onSecondaryText,
    secondaryText,
    secondarySoft,
    secondaryBorder: mix(secondary, card, 0.45),

    nav,
    onNav,
    navActive,
    navInactive: withAlpha(onNav, 0.68),
    navLine: withAlpha(onNav, 0.12),

    photoStage: mix(seed.primary, '#070B09', 0.78),
    photoStageGlow: mix(seed.primary, white, 0.22),

    warm: BRAND.accentWarm,
    warmText,
    warmSoft: soft(BRAND.accentWarm),
    highlight: BRAND.highlight,
    onHighlight: BRAND.charcoal,
    highlightSoft,

    accent: primary,
    accentText: primaryText,
    accentDark: mix(primary, '#000000', 0.2),
    accentGlow: primarySoft,
    accentBorder: mix(primary, card, 0.4),
    onAccent: onPrimary,
    onAccentMuted: withAlpha(onPrimary, 0.8),
    onLight: BRAND.charcoal,
    accent2: secondary,
    accent2Text: secondaryText,
    accent2Glow: secondarySoft,
    accent2Border: mix(secondary, card, 0.45),

    success,
    successGlow: soft(success),
    info,
    infoGlow: soft(info),
    warning,
    warningGlow: soft(warning),
    danger,
    dangerGlow: soft(danger),
    violet,
    violetGlow: soft(violet),

    status: {
      available: status(success, soft(success), edge(success)),
      reserved: status(info, soft(info), edge(info)),
      onRent: status(violet, soft(violet), edge(violet)),
      maintenance: status(warning, soft(warning), edge(warning)),
      sold: status(danger, soft(danger), edge(danger)),
      neutral: status(neutral, soft(neutral), edge(neutral)),
    },

    // Chart bars only: the deep green is lifted so it shows against the dark cards
    chart: [liftForDark(primary), secondary, BRAND.accentWarm, BRAND.highlight, info, violet],

    overlay: withAlpha('#000000', 0.6),
    shadow: '#000000',
  };
}

function buildLightTheme(seed: ThemeSeed) {
  const white = BRAND.white;

  // Fills: if neither white nor charcoal text reads well on the chosen color (e.g. mid-grey),
  // nudge the fill just far enough that its text passes WCAG AA.
  const onPrimary = readableOn(seed.primary);
  const primary = ensureContrast(seed.primary, onPrimary, 4.5);
  const onSecondaryText = readableOn(seed.secondary);
  const secondary = ensureContrast(seed.secondary, onSecondaryText, 4.5);

  // Surfaces: clean, airy off-white canvas with soft hairline borders so white cards stand out cleanly
  const bg = mix(secondary, '#F8FAF8', 0.96);
  const bg2 = mix(secondary, white, 0.92);
  const primarySoft = mix(primary, white, 0.91);
  const secondarySoft = mix(secondary, white, 0.89);

  // Text-safe variants guarantee ≥ 4.5:1 on the tinted backgrounds they sit on (and therefore on white)
  const primaryText = ensureContrast(primary, primarySoft, 4.5);
  const secondaryText = ensureContrast(secondary, secondarySoft, 4.5);
  const warmText = ensureContrast(BRAND.accentWarm, white, 4.5);

  // Navigation uses the primary color; the active item uses yellow only if it stays readable
  const navActive = contrastRatio(BRAND.highlight, primary) >= 3 ? BRAND.highlight : onPrimary;

  return {
    // --- surfaces & text ---
    bg,
    bg2,
    card: white as string,
    cardElevated: white as string,
    line: withAlpha(BRAND.charcoal, 0.08),
    lineStrong: withAlpha(BRAND.charcoal, 0.14),
    txt: BRAND.charcoal as string,
    muted: '#647069',

    // --- primary (main actions & navigation) ---
    primary,
    onPrimary,
    primaryText,
    primarySoft,
    primaryBorder: mix(primary, white, 0.65),

    // --- secondary (supporting elements) ---
    secondary,
    onSecondary: onSecondaryText,
    secondaryText,
    secondarySoft,
    secondaryBorder: mix(secondary, white, 0.55),

    // --- navigation chrome ---
    nav: primary,
    onNav: onPrimary,
    navActive,
    navInactive: withAlpha(onPrimary, 0.68),
    navLine: withAlpha(onPrimary, 0.12),

    // --- vehicle photography: studio cut-outs are shown on a dark stage ---
    photoStage: mix(primary, '#070B09', 0.78),
    photoStageGlow: mix(primary, white, 0.22),

    // --- sparing highlights ---
    warm: BRAND.accentWarm,
    warmText,
    warmSoft: mix(BRAND.accentWarm, white, 0.88),
    highlight: BRAND.highlight,
    onHighlight: BRAND.charcoal,
    highlightSoft: mix(BRAND.highlight, white, 0.82),

    // --- legacy aliases (kept so existing screens keep working) ---
    accent: primary,
    accentText: primaryText,
    accentDark: mix(primary, '#000000', 0.2),
    accentGlow: mix(primary, white, 0.9),
    accentBorder: mix(primary, white, 0.65),
    onAccent: onPrimary,
    onAccentMuted: withAlpha(onPrimary, 0.8),
    onLight: BRAND.charcoal,
    accent2: secondary,
    accent2Text: secondaryText,
    accent2Glow: mix(secondary, white, 0.85),
    accent2Border: mix(secondary, white, 0.55),

    // --- semantic colors (fixed, accessible on white) ---
    success: '#1B7A43',
    successGlow: '#E3F4EA',
    info: '#1D5FA8',
    infoGlow: '#E3EEFB',
    warning: '#9A5B00',
    warningGlow: '#FFF3D6',
    danger: '#B42318',
    dangerGlow: '#FDE7E5',
    violet: '#6B3FB0',
    violetGlow: '#EFE8FB',

    status: {
      available: status('#1B7A43', '#E3F4EA', '#A8DDBF'),
      reserved: status('#1D5FA8', '#E3EEFB', '#AFCBEF'),
      onRent: status('#6B3FB0', '#EFE8FB', '#CDB8F0'),
      maintenance: status('#9A5B00', '#FFF3D6', '#F3D48A'),
      sold: status('#B42318', '#FDE7E5', '#F4B4AE'),
      neutral: status('#4F5A55', '#EEF1EF', '#CDD5D1'),
    },

    // Chart series: brand colors first, then accessible extras
    chart: [primary, secondary, BRAND.accentWarm, BRAND.highlight, '#1D5FA8', '#6B3FB0'],

    overlay: withAlpha(BRAND.charcoal, 0.45),
    shadow: '#0F1A15',
  };
}

export type ThemeColors = ReturnType<typeof buildLightTheme>;

export const KeyGoRadius = {
  sm: 10,
  md: 14,
  lg: 18,
  xl: 24,
  pill: 999,
} as const;
