import { AppState, Platform } from 'react-native';
import notifee, {
  AndroidImportance,
  AndroidVisibility,
  AuthorizationStatus,
} from '@notifee/react-native';

// Local notifications only: there is no push server. A notification can only
// appear while the app's process is still alive in the background and
// receives a message. In practice MessengerService stops XMTP and Bluetooth
// when the app goes to the background, so this covers what arrives in the
// moment before that (and iOS `inactive`), not a closed app.
//
// The notification never contains the message text, only who it is from.

export const CHANNEL_ID = 'messages';
const MAX_NAME_LENGTH = 64;

let prepared: Promise<boolean> | null = null;

/**
 * Asks for permission (Android 13+, iOS) and creates the Android channel.
 * Call it while the app is in the foreground, so the system dialog can show.
 * Resolves to whether notifications may be shown. Never throws.
 */
export const initNotifications = (): Promise<boolean> => {
  prepared ??= (async () => {
    const settings = await notifee.requestPermission();
    if (settings.authorizationStatus === AuthorizationStatus.DENIED) {
      return false;
    }
    if (Platform.OS === 'android') {
      await notifee.createChannel({
        id: CHANNEL_ID,
        name: 'Сообщения',
        importance: AndroidImportance.HIGH,
        visibility: AndroidVisibility.PRIVATE,
      });
    }
    return true;
  })().catch(() => {
    console.warn('Notifications are unavailable');
    prepared = null;
    return false;
  });
  return prepared;
};

// The name is a local label (a short address or what the user typed), but
// keep it short and printable all the same.
const displayName = (name: string): string => {
  // eslint-disable-next-line no-control-regex
  const clean = name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!clean) {
    return 'контакта';
  }
  return clean.length > MAX_NAME_LENGTH
    ? `${clean.slice(0, MAX_NAME_LENGTH - 1)}…`
    : clean;
};

export const notificationTitle = (senderName: string): string =>
  `Новое сообщение от ${displayName(senderName)}`;

/**
 * Shows "Новое сообщение от <name>" when the app is not on screen. One
 * notification per chat: a new message replaces the previous one. Never
 * throws: a notification is a courtesy, not part of storing the message.
 */
export const notifyNewMessage = async (
  chatId: string,
  senderName: string,
): Promise<void> => {
  if (AppState.currentState === 'active') {
    return;
  }
  try {
    if (!(await initNotifications())) {
      return;
    }
    await notifee.displayNotification({
      id: `chat-${chatId}`,
      title: notificationTitle(senderName),
      // Deliberately no body: message text never leaves the app's storage.
      android: {
        channelId: CHANNEL_ID,
        visibility: AndroidVisibility.PRIVATE,
        pressAction: { id: 'default' },
      },
    });
  } catch {
    console.warn('Could not show a notification');
  }
};

/**
 * Notifee wants a background event handler registered at startup (index.js),
 * or it warns. Tapping a notification just opens the app.
 */
export const registerNotificationBackgroundHandler = (): void => {
  notifee.onBackgroundEvent(async () => {});
};

/** For tests and sign-out: forget the permission state. */
export const resetNotificationsForTests = (): void => {
  prepared = null;
};
