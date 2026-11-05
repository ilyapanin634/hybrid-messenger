import { DatabaseService } from './DatabaseService';
import { clearAllMedia } from './MediaService';
import { clearXMTPKey, resetXMTP } from './XMTPService';
import { deleteWallet, getSeedPhrase, loadWallet } from './WalletService';
import { startServices, stopServices } from '../MessengerService';
import { resetOnboarding } from './OnboardingService';
import { resetHistorySync } from './HistorySyncState';
import { useChatStore } from '../store/useChatStore';

/** Публичный адрес кошелька (при первом вызове кошелёк создаётся). */
export const getWalletAddress = async (): Promise<string> =>
  (await loadWallet()).address;

/** Seed-фраза из 12 слов или null, если у этого кошелька её нет. */
export { getSeedPhrase };

/**
 * Полностью стирает устройство: останавливает фоновые сервисы, удаляет ключ
 * кошелька и ключ базы XMTP (вместе с локальной базой), все чаты, сообщения
 * и вложения, очищает стор. Потом запускает сервисы заново, и при первом
 * обращении создаётся новая личность.
 *
 * Каждый шаг выполняется, даже если предыдущий упал: частичный сбой не должен
 * оставить ключи на устройстве. В конце бросается общая ошибка.
 */
export const signOut = async (): Promise<void> => {
  const failures: unknown[] = [];
  const step = async (run: () => Promise<unknown>) => {
    try {
      await run();
    } catch (error) {
      failures.push(error);
    }
  };

  await step(stopServices);
  await step(resetXMTP);
  await step(clearXMTPKey);
  await step(deleteWallet);
  await step(DatabaseService.reset);
  await step(clearAllMedia);
  // У новой личности будет свой экран приветствия.
  await step(resetOnboarding);
  // Если кошелёк потом восстановят, история подтянется заново.
  await step(resetHistorySync);

  useChatStore.setState({
    chats: [],
    contacts: {},
    messages: {},
    currentChatId: null,
    hiddenRead: false,
  });
  await step(() => useChatStore.getState().hydrate());

  startServices();

  if (failures.length > 0) {
    // Без подробностей: в них могут оказаться ключи или пути.
    throw new Error('Sign-out did not finish cleanly');
  }
};
