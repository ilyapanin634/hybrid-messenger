import { DarkTheme, DefaultTheme, type Theme } from '@react-navigation/native';
import type { Palette } from './colors';

/**
 * The React Navigation theme for a palette: screen background, header and
 * card colors follow the app theme (the headers are drawn by the screens,
 * but the stack's own surfaces and transitions use these).
 */
export const buildNavigationTheme = (colors: Palette): Theme => {
  const base = colors.isDark ? DarkTheme : DefaultTheme;
  return {
    ...base,
    dark: colors.isDark,
    colors: {
      ...base.colors,
      primary: colors.primary,
      background: colors.background,
      card: colors.background,
      text: colors.text,
      border: colors.border,
      notification: colors.error,
    },
  };
};
