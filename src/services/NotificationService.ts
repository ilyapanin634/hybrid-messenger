import { AppState, Platform } from 'react-native';
import notifee, {
  AndroidImportance,
  AndroidVisibility,
  AuthorizationStatus,
} from '@notifee/react-native';

// Локальные уведомления. notifyNewMessage показывает сообщение, принятое самим
// приложением: на Android это Bluetooth Mesh в фоне (foreground service), а XMTP
// при уходе в фон останавливается. showPushSignal показывает пришедший пуш и не
// знает о нём ничего (см. PushService).
//
// Текста сообщения в уведомлении нет никогда.

export const CHANNEL_ID = 'messages';
export const PUSH_NOTIFICATION_ID = 'push-signal';
export const PUSH_TITLE = 'Новое сообщение';
const MAX_NAME_LENGTH = 64;

const createMessagesChannel = async (): Promise<void> => {
  if (Platform.OS === 'android') {
    await notifee.createChannel({
      id: CHANNEL_ID,
      name: 'Сообщения',
      importance: AndroidImportance.HIGH,
      visibility: AndroidVisibility.PRIVATE,
    });
  }
};

let prepared: Promise<boolean> | null = null;

/**
 * Запрашивает разрешение (Android 13+, iOS) и создаёт канал на Android.
 * Вызывать, пока приложение на экране, иначе системный диалог не покажется.
 * Возвращает, можно ли показывать уведомления. Не бросает.
 */
export const initNotifications = (): Promise<boolean> => {
  prepared ??= (async () => {
    const settings = await notifee.requestPermission();
    if (settings.authorizationStatus === AuthorizationStatus.DENIED) {
      return false;
    }
    await createMessagesChannel();
    return true;
  })().catch(() => {
    console.warn('Notifications are unavailable');
    prepared = null;
    return false;
  });
  return prepared;
};

// Имя — локальная подпись (короткий адрес или то, что ввёл пользователь), но
// всё равно держим его коротким и без управляющих символов.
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
 * Показывает «Новое сообщение от <name>», когда приложение не на экране. Одно
 * уведомление на чат: новое заменяет предыдущее. Не бросает: уведомление —
 * любезность, а не часть сохранения сообщения.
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
      // Тела нет намеренно: текст сообщения не покидает хранилище приложения.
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
 * «Новое сообщение» в ответ на пуш: без тела, отправителя и данных. Разрешение
 * не запрашивает: обработчик пуша работает без экрана, диалогу негде появиться.
 * Новое уведомление заменяет предыдущее. Не бросает.
 */
export const showPushSignal = async (): Promise<void> => {
  try {
    await createMessagesChannel();
    await notifee.displayNotification({
      id: PUSH_NOTIFICATION_ID,
      title: PUSH_TITLE,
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
 * Notifee требует зарегистрировать фоновый обработчик при старте (index.js),
 * иначе ругается в лог. Нажатие на уведомление просто открывает приложение.
 */
export const registerNotificationBackgroundHandler = (): void => {
  notifee.onBackgroundEvent(async () => {});
};

/** Для тестов и выхода из аккаунта: забыть состояние разрешения. */
export const resetNotificationsForTests = (): void => {
  prepared = null;
};
