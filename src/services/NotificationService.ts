import { AppState, Platform } from 'react-native';
import notifee, {
  AndroidImportance,
  AndroidVisibility,
  AuthorizationStatus,
} from '@notifee/react-native';

// Только локальные уведомления: push-сервера нет. Уведомление появится, лишь
// пока процесс приложения ещё жив в фоне и получает сообщение. На деле
// MessengerService при уходе в фон останавливает XMTP и Bluetooth, так что
// сюда попадает только то, что пришло за мгновение до этого (и в iOS
// `inactive`), но не в закрытое приложение.
//
// Текста сообщения в уведомлении нет никогда, только от кого оно.

export const CHANNEL_ID = 'messages';
const MAX_NAME_LENGTH = 64;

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
