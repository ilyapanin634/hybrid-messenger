import AsyncStorage from '@react-native-async-storage/async-storage';

// Whether the welcome screen has been shown. This is the only thing kept in
// AsyncStorage: it is not a secret. Keys and the seed phrase stay in the
// keychain (see WalletService).
const ONBOARDING_KEY = 'onboarding:done';

/** True once the user has pressed "Начать работу". A read error counts as not done. */
export const isOnboardingDone = async (): Promise<boolean> => {
  try {
    return (await AsyncStorage.getItem(ONBOARDING_KEY)) === '1';
  } catch {
    return false;
  }
};

/** Remembers that the welcome screen was shown. Never throws: it only saves a flag. */
export const markOnboardingDone = async (): Promise<void> => {
  try {
    await AsyncStorage.setItem(ONBOARDING_KEY, '1');
  } catch {
    console.warn('Could not save the onboarding flag');
  }
};

/** Shows the welcome screen again next time (sign-out creates a new identity). */
export const resetOnboarding = async (): Promise<void> => {
  try {
    await AsyncStorage.removeItem(ONBOARDING_KEY);
  } catch {
    console.warn('Could not clear the onboarding flag');
  }
};
