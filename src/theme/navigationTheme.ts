import { DarkTheme, DefaultTheme, type Theme } from '@react-navigation/native';
import type { Palette } from './colors';

/**
 * Тема React Navigation для палитры: фон экранов, цвета шапки и карточек
 * следуют теме приложения (шапки рисуют сами экраны, но собственные
 * поверхности и переходы стека берут цвета отсюда).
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
