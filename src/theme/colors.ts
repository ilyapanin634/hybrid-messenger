// The two palettes. Every color the UI draws comes from here (through
// `useTheme()`), so a screen never hardcodes '#FFFFFF' and the whole app
// follows the chosen theme.

export type Palette = {
  /** True for the dark palette (status bar, navigation theme). */
  isDark: boolean;
  background: string;
  /** Inputs, cards, modals: one step above the background. */
  surface: string;
  /** The message composer strip and other quiet panels. */
  surfaceMuted: string;
  text: string;
  textSecondary: string;
  /** The accent: buttons, links, own-message elements. */
  primary: string;
  /** Accent used as text on a `primarySoft` chip. */
  primaryStrong: string;
  /** A tinted accent background (date chips, badges, dividers). */
  primarySoft: string;
  /** Text and icons on top of `primary` (and on the swipe action). */
  onPrimary: string;
  /** A disabled `primary` button. */
  primaryDisabled: string;
  error: string;
  errorSoft: string;
  success: string;
  border: string;
  shadow: string;
  /** Tint over the blurred (glass) chat header, so its text stays legible. */
  glass: string;
  /** The dim layer behind modals. */
  overlay: string;
  /** Secondary row action (archive) behind a swiped chat row. */
  swipeAction: string;
  /** Placeholder behind a file icon or a loading thumbnail. */
  mediaPlaceholder: string;
  /** Full-screen image viewer. */
  viewerBackground: string;
  /** A spoiler before it is tapped: unreadable on any bubble. */
  spoiler: string;

  bubbleMine: string;
  bubbleMineText: string;
  /** Time, file size and other quiet text inside an own bubble. */
  bubbleMineMuted: string;
  /** Inline code and revealed spoilers in an own bubble. */
  bubbleMineInset: string;
  /** The unfilled part of a voice message's progress bar. */
  bubbleMineTrack: string;
  bubbleTheirs: string;
  bubbleTheirsText: string;
  bubbleTheirsAccent: string;
  bubbleTheirsInset: string;
  bubbleTheirsTrack: string;
};

// Light is the look the app always had.
export const lightColors: Palette = {
  isDark: false,
  background: '#FFFFFF',
  surface: '#FFFFFF',
  surfaceMuted: '#F7FBFF',
  text: '#1C1C1E',
  textSecondary: '#8E8E93',
  primary: '#2196F3',
  primaryStrong: '#1565C0',
  primarySoft: '#E3F2FD',
  onPrimary: '#FFFFFF',
  primaryDisabled: '#90CAF9',
  error: '#D32F2F',
  errorSoft: '#FFEBEE',
  success: '#2E7D32',
  border: '#E3F2FD',
  shadow: '#0D47A1',
  glass: 'rgba(255,255,255,0.72)',
  overlay: 'rgba(0,0,0,0.5)',
  swipeAction: '#78909C',
  mediaPlaceholder: '#CFD8DC',
  viewerBackground: '#000000',
  spoiler: '#000000',

  bubbleMine: '#2196F3',
  bubbleMineText: '#FFFFFF',
  bubbleMineMuted: '#E3F2FD',
  bubbleMineInset: '#1976D2',
  bubbleMineTrack: 'rgba(255,255,255,0.35)',
  bubbleTheirs: '#E3F2FD',
  bubbleTheirsText: '#1C1C1E',
  bubbleTheirsAccent: '#1565C0',
  bubbleTheirsInset: '#BBDEFB',
  bubbleTheirsTrack: 'rgba(21,101,192,0.25)',
};

// Deep near-black surfaces, a muted blue accent, own bubbles dark navy and
// the peer's dark gray.
export const darkColors: Palette = {
  isDark: true,
  background: '#121212',
  surface: '#1E1E1E',
  surfaceMuted: '#181818',
  text: '#E4E6EB',
  textSecondary: '#9A9AA2',
  primary: '#3B82F6',
  primaryStrong: '#93C5FD',
  primarySoft: '#1F2A3D',
  onPrimary: '#FFFFFF',
  primaryDisabled: '#1E3A5F',
  error: '#EF5350',
  errorSoft: '#3A1D1F',
  success: '#66BB6A',
  border: '#2A2A2E',
  shadow: '#000000',
  glass: 'rgba(18,18,18,0.72)',
  overlay: 'rgba(0,0,0,0.7)',
  swipeAction: '#455A64',
  mediaPlaceholder: '#2A2A2E',
  viewerBackground: '#000000',
  spoiler: '#000000',

  bubbleMine: '#1E3A8A',
  bubbleMineText: '#F1F5FF',
  bubbleMineMuted: '#B6C8F5',
  bubbleMineInset: '#2B4FA8',
  bubbleMineTrack: 'rgba(255,255,255,0.3)',
  bubbleTheirs: '#2A2A2E',
  bubbleTheirsText: '#E4E6EB',
  bubbleTheirsAccent: '#93C5FD',
  bubbleTheirsInset: '#3A3A40',
  bubbleTheirsTrack: 'rgba(147,197,253,0.3)',
};

/** What the user picks: follow the phone, or force one palette. */
export type ThemeMode = 'system' | 'light' | 'dark';

export const THEME_MODES: readonly ThemeMode[] = ['system', 'light', 'dark'];

export const isThemeMode = (value: unknown): value is ThemeMode =>
  typeof value === 'string' &&
  (THEME_MODES as readonly string[]).includes(value);

/** The palette for a mode, given the phone's own setting for 'system'. */
export const resolvePalette = (
  mode: ThemeMode,
  systemScheme: 'light' | 'dark' | null | undefined,
): Palette => {
  if (mode === 'light') {
    return lightColors;
  }
  if (mode === 'dark') {
    return darkColors;
  }
  return systemScheme === 'dark' ? darkColors : lightColors;
};
