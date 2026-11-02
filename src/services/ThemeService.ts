import AsyncStorage from '@react-native-async-storage/async-storage';
import { isThemeMode, type ThemeMode } from '../theme/colors';

// The chosen theme mode. Like the onboarding flag it is not a secret, so it
// lives in AsyncStorage.
const THEME_KEY = 'theme:mode';

/** The saved mode; 'system' when nothing valid is saved or the read fails. */
export const loadThemeMode = async (): Promise<ThemeMode> => {
  try {
    const value = await AsyncStorage.getItem(THEME_KEY);
    return isThemeMode(value) ? value : 'system';
  } catch {
    return 'system';
  }
};

/** Remembers the mode. Never throws: a failed write only loses the choice. */
export const saveThemeMode = async (mode: ThemeMode): Promise<void> => {
  try {
    await AsyncStorage.setItem(THEME_KEY, mode);
  } catch {
    console.warn('Could not save the theme');
  }
};
