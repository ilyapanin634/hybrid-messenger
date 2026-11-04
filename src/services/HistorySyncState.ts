import AsyncStorage from '@react-native-async-storage/async-storage';

// Адрес кошелька, чья история XMTP уже загружена в базу этого устройства
// (см. MessengerService.syncHistoryIfNeeded). Храним только адрес, он
// публичный. При выходе из аккаунта ключ стирается, чтобы восстановленный
// позже кошелёк снова получил свою историю.
const HISTORY_SYNCED_KEY = 'history:synced';

/** Синхронизирована ли тут история `address`. Ошибка чтения — «нет». */
export const isHistorySynced = async (address: string): Promise<boolean> => {
  try {
    return (
      (await AsyncStorage.getItem(HISTORY_SYNCED_KEY)) === address.toLowerCase()
    );
  } catch {
    return false;
  }
};

/** Не бросает: без флага будет лишь ещё одна синхронизация (дубли отсеются). */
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
