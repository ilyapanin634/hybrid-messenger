import { DatabaseService } from './DatabaseService';
import { clearAllMedia } from './MediaService';
import { clearXMTPKey, resetXMTP } from './XMTPService';
import { deleteWallet, getSeedPhrase, loadWallet } from './WalletService';
import { startServices, stopServices } from '../MessengerService';
import { resetOnboarding } from './OnboardingService';
import { resetHistorySync } from './HistorySyncState';
import { useChatStore } from '../store/useChatStore';

/** The wallet's public address (creates the wallet on first use). */
export const getWalletAddress = async (): Promise<string> =>
  (await loadWallet()).address;

/** The 12-word recovery phrase, or null when this wallet has none. */
export { getSeedPhrase };

/**
 * Wipes this device: stops the background services, deletes the wallet key
 * and the XMTP database key (and its local database), removes every chat,
 * message and attachment, and empties the store. Then it starts the services
 * again, which creates a brand-new identity on first use.
 *
 * Every step runs even if an earlier one fails, so a partial failure never
 * leaves the keys behind; the first error is rethrown at the end.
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
  // The new identity gets its own welcome screen.
  await step(resetOnboarding);
  // If this wallet is restored later, its history is pulled again.
  await step(resetHistorySync);

  useChatStore.setState({
    chats: [],
    messages: {},
    currentChatId: null,
    hiddenRead: false,
  });
  await step(() => useChatStore.getState().hydrate());

  startServices();

  if (failures.length > 0) {
    // Never include details: they could mention keys or paths.
    throw new Error('Sign-out did not finish cleanly');
  }
};
