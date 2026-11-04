import AsyncStorage from '@react-native-async-storage/async-storage';

// Which wallet's XMTP history has already been pulled into this device's
// database (see MessengerService.syncHistoryIfNeeded). Only the address is
// stored, which is public. Cleared on sign-out, so a wallet restored later
// gets its history again.
const HISTORY_SYNCED_KEY = 'history:synced';

/** True if `address`'s history was synced here. A read error counts as no. */
export const isHistorySynced = async (address: string): Promise<boolean> => {
  try {
    return (
      (await AsyncStorage.getItem(HISTORY_SYNCED_KEY)) === address.toLowerCase()
    );
  } catch {
    return false;
  }
};

/** Never throws: a lost flag only means one more (deduplicated) sync. */
export const markHistorySynced = async (address: string): Promise<void> => {
  try {
    await AsyncStorage.setItem(HISTORY_SYNCED_KEY, address.toLowerCase());
  } catch {
    console.warn('Could not save the history sync flag');
  }
};

export const resetHistorySync = async (): Promise<void> => {
  try {
    await AsyncStorage.removeItem(HISTORY_SYNCED_KEY);
  } catch {
    console.warn('Could not clear the history sync flag');
  }
};
