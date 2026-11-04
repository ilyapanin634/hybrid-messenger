import AsyncStorage from '@react-native-async-storage/async-storage';
import { isThemeMode, type ThemeMode } from '../theme/colors';

// Выбранная тема, как и флаг онбординга, не секрет — поэтому в AsyncStorage.
const THEME_KEY = 'theme:mode';

/** 'system', если ничего корректного не сохранено или чтение не удалось. */
export const loadThemeMode = async (): Promise<ThemeMode> => {
  try {
    const value = await AsyncStorage.getItem(THEME_KEY);
    return isThemeMode(value) ? value : 'system';
  } catch {
    return 'system';
  }
};

/** Никогда не бросает: неудачная запись теряет только выбор темы. */
export const saveThemeMode = async (mode: ThemeMode): Promise<void> => {
  try {
    await AsyncStorage.setItem(THEME_KEY, mode);
  } catch {
    console.warn('Could not save the theme');
  }
};
