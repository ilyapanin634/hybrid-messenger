import { useMemo } from 'react';
import { useColorScheme } from 'react-native';
import { create } from 'zustand';
import { loadThemeMode, saveThemeMode } from '../services/ThemeService';
import { resolvePalette, type Palette, type ThemeMode } from './colors';

type ThemeState = {
  mode: ThemeMode;
  /** Читает сохранённый режим. App.tsx ждёт его до первого рендера. */
  hydrate: () => Promise<void>;
  /** Применяет режим сразу и сохраняет его. */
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

/** Активная палитра плюс выбранный режим и сеттер для него. */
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
 * Стили, зависящие от палитры: `createStyles` — функция уровня модуля, которая
 * вызывает `StyleSheet.create`; результат пересобирается только при смене
 * палитры.
 */
export function useThemedStyles<T>(createStyles: (colors: Palette) => T): T {
  const { colors } = useTheme();
  // `createStyles` — стабильная функция уровня модуля.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => createStyles(colors), [colors]);
}
