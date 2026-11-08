import { getApps } from '@react-native-firebase/app';
import {
  AuthorizationStatus,
  getMessaging,
  getToken,
  onMessage,
  onTokenRefresh,
  requestPermission,
  setBackgroundMessageHandler,
} from '@react-native-firebase/messaging';
import { showPushSignal } from './NotificationService';

// ─── Пуши FCM/APNs: только «глухой» сигнал ────────────────────────────────
//
// Google и Apple видят всё, что идёт через их серверы, поэтому в пуше не должно
// быть текста, имён и любых данных переписки. Содержимое push-сообщения здесь
// намеренно не читается вообще: обработчики не принимают аргументов, и даже
// ошибочно присланные сервером поля не попадут на экран. Сами сообщения
// приложение забирает через XMTP и Bluetooth, когда его откроют.
//
// Это защищает только от того, что показывает приложение. Пуш с блоком
// `notification` система рисует сама, минуя этот код, поэтому сервер обязан
// слать только data-сообщения без полезных данных.
//
// Без google-services.json / GoogleService-Info.plist Firebase не настроен:
// сервис молча выключается, остальное приложение работает как раньше.

type Unsubscribe = () => void;

let registering: Promise<string | null> | null = null;
let token: string | null = null;
let unsubscribers: Unsubscribe[] = [];

const configuredMessaging = (): ReturnType<typeof getMessaging> | null => {
  try {
    return getApps().length > 0 ? getMessaging() : null;
  } catch {
    return null;
  }
};

const register = async (): Promise<string | null> => {
  const messaging = configuredMessaging();
  if (!messaging) {
    return null;
  }
  const status = await requestPermission(messaging);
  if (status === AuthorizationStatus.DENIED) {
    return null;
  }
  token = await getToken(messaging);
  unsubscribers = [
    onMessage(messaging, () => showPushSignal()),
    onTokenRefresh(messaging, next => {
      token = next;
    }),
  ];
  return token;
};

/**
 * Запрашивает разрешение, получает FCM-токен и подписывается на пуши на
 * переднем плане. Вызывать с открытым приложением и сетью. Повторные вызовы
 * разделяют результат, после сбоя можно пробовать снова. Не бросает.
 */
export const initPush = (): Promise<string | null> => {
  registering ??= register().catch(() => {
    // Причину не пишем: в ней может оказаться токен или идентификатор.
    console.warn('Push registration failed');
    registering = null;
    return null;
  });
  return registering;
};

/** Текущий FCM-токен этого устройства. Не писать в логи. */
export const getPushToken = (): string | null => token;

/**
 * Регистрирует обработчик пушей в фоне и в закрытом приложении. Firebase
 * требует вызывать его при старте JS, до регистрации компонентов (index.js).
 */
export const registerPushBackgroundHandler = (): void => {
  const messaging = configuredMessaging();
  if (messaging) {
    setBackgroundMessageHandler(messaging, () => showPushSignal());
  }
};

/** Снимает подписки и забывает токен (остановка сервисов, выход из аккаунта). */
export const stopPush = (): void => {
  unsubscribers.forEach(unsubscribe => unsubscribe());
  unsubscribers = [];
  registering = null;
  token = null;
};
