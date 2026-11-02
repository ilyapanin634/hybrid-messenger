import { useMemo } from 'react';
import { useColorScheme } from 'react-native';
import { create } from 'zustand';
import { loadThemeMode, saveThemeMode } from '../services/ThemeService';
import { resolvePalette, type Palette, type ThemeMode } from './colors';

type ThemeState = {
  mode: ThemeMode;
  /** Reads the saved mode. App.tsx awaits it before the first render. */
  hydrate: () => Promise<void>;
  /** Applies the mode at once and saves it. */
  setMode: (mode: ThemeMode) => Promise<void>;
};

export const useThemeStore = create<ThemeState>(set => ({
  mode: 'system',
  hydrate: async () => {
    set({ mode: await loadThemeMode() });
  },
  setMode: async mode => {
    set({ mode });
    await saveThemeMode(mode);
  },
}));

/** The active palette plus the user's mode and a setter for it. */
export function useTheme(): {
  colors: Palette;
  isDark: boolean;
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => Promise<void>;
} {
  const mode = useThemeStore(state => state.mode);
  const setMode = useThemeStore(state => state.setMode);
  const systemScheme = useColorScheme();
  const colors = resolvePalette(mode, systemScheme);
  return { colors, isDark: colors.isDark, mode, setMode };
}

/**
 * Styles that depend on the palette: `createStyles` is a module-level function
 * that calls `StyleSheet.create`, and the result is rebuilt only when the palette
 * changes.
 */
export function useThemedStyles<T>(createStyles: (colors: Palette) => T): T {
  const { colors } = useTheme();
  // `createStyles` is a stable module-level function.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => createStyles(colors), [colors]);
}
