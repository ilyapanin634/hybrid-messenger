import AsyncStorage from '@react-native-async-storage/async-storage';
import { DatabaseService } from './DatabaseService';
import { deleteMedia } from './MediaService';

// ─── Автоудаление сообщений. Как устроено и почему так ───────────────────
//
// Пользователь выбирает срок хранения: 7 дней, 30 дней или «Никогда».
// Выбор — не секрет, поэтому лежит в AsyncStorage (как тема), а не в
// keychain.
//
// Когда чистим. При каждом старте приложения (useChatStore.hydrate, до
// загрузки сообщений в память — так удалённое ни на миг не появится на
// экране) и сразу после того, как пользователь выбрал срок в настройках.
// Таймера, который чистил бы в фоне, нет: приложение в фоне не работает.
//
// Что удаляем. Все сообщения старше срока во всех чатах, включая Saved
// Messages, их вложения на диске и свои сообщения, ждущие доставки по
// Bluetooth. Сами чаты остаются, у них лишь обновляется превью.
//
// Почему этого мало и что ещё сделано. XMTP при догоне (после перерыва в
// сети) заново присылает пропущенное, а синхронизация истории — всю историю.
// Без защиты удалённые сообщения возвращались бы при следующем подключении.
// Поэтому MessengerService не сохраняет входящие XMTP-сообщения старше
// retentionCutoff() и начинает догон не раньше этой границы.
//
// Ограничение: удаление только локальное. У собеседника и в сети XMTP
// сообщения остаются — так же, как при ручном удалении сообщения.

const RETENTION_KEY = 'privacy:retentionDays';

export type RetentionDays = 7 | 30 | null;

export const RETENTION_OPTIONS: ReadonlyArray<{
  days: RetentionDays;
  label: string;
}> = [
  { days: 7, label: '7 дней' },
  { days: 30, label: '30 дней' },
  { days: null, label: 'Никогда' },
];

const DAY_MS = 24 * 60 * 60 * 1000;

const isRetentionDays = (value: unknown): value is RetentionDays =>
  value === 7 || value === 30 || value === null;

// Текущая настройка в памяти: retentionCutoff() вызывается на каждое
// входящее сообщение, и читать AsyncStorage каждый раз незачем.
let current: RetentionDays = null;

/** Сохранённый срок; null («Никогда»), если ничего нет или чтение не удалось. */
export const loadRetentionDays = async (): Promise<RetentionDays> => {
  try {
    const raw = await AsyncStorage.getItem(RETENTION_KEY);
    const parsed = raw === null ? null : Number(raw);
    current = isRetentionDays(parsed) ? parsed : null;
  } catch {
    current = null;
  }
  return current;
};

/**
 * Сохраняет срок. В памяти он меняется сразу, даже если запись на диск не
 * удалась (тогда после перезапуска будет прежний выбор) — ошибку получит
 * вызывающий, чтобы сказать об этом пользователю.
 */
export const saveRetentionDays = async (days: RetentionDays): Promise<void> => {
  if (!isRetentionDays(days)) {
    throw new Error('Unknown retention period');
  }
  current = days;
  if (days === null) {
    await AsyncStorage.removeItem(RETENTION_KEY);
  } else {
    await AsyncStorage.setItem(RETENTION_KEY, String(days));
  }
};

export const getRetentionDays = (): RetentionDays => current;

/**
 * Граница хранения в мс: всё, что старше, удаляется и не принимается.
 * 0, если автоудаление выключено.
 */
export const retentionCutoff = (now: number = Date.now()): number =>
  current === null ? 0 : now - current * DAY_MS;

/**
 * Читает настройку и удаляет из SQLite сообщения старше срока, затем их
 * файлы. Ничего не делает при «Никогда». Возвращает число удалённых
 * сообщений. Ошибки базы пробрасывает: вызывающий решает, что с ними делать.
 */
export const runRetentionCleanup = async (
  now: number = Date.now(),
): Promise<number> => {
  await loadRetentionDays();
  const cutoff = retentionCutoff(now);
  if (cutoff <= 0) {
    return 0;
  }
  const { deleted, mediaUrls } = await DatabaseService.deleteMessagesOlderThan(
    cutoff,
  );
  // Файлы — после коммита транзакции и по возможности: оставшийся файл без
  // сообщения безвреден, а сообщение без файла показало бы битое вложение.
  for (const uri of mediaUrls) {
    await deleteMedia(uri).catch(() => {});
  }
  return deleted;
};
