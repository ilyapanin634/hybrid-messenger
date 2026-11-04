import AsyncStorage from '@react-native-async-storage/async-storage';

// Показан ли уже экран приветствия. Флаг не секретный, поэтому лежит в
// AsyncStorage; ключи и seed-фраза остаются в keychain (см. WalletService).
const ONBOARDING_KEY = 'onboarding:done';

/** true, после того как пользователь нажал «Начать работу». Ошибка чтения считается как «не показан». */
export const isOnboardingDone = async (): Promise<boolean> => {
  try {
    return (await AsyncStorage.getItem(ONBOARDING_KEY)) === '1';
  } catch {
    return false;
  }
};

/** Никогда не бросает: это всего лишь флаг. */
export const markOnboardingDone = async (): Promise<void> => {
  try {
    await AsyncStorage.setItem(ONBOARDING_KEY, '1');
  } catch {
    console.warn('Could not save the onboarding flag');
  }
};

/** При выходе создаётся новая личность, поэтому приветствие покажется снова. */
export const resetOnboarding = async (): Promise<void> => {
  try {
    await AsyncStorage.removeItem(ONBOARDING_KEY);
  } catch {
    console.warn('Could not clear the onboarding flag');
  }
};
