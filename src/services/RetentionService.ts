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
// Что удаляем. Все сообщения старше срока, их вложения на диске и свои
// сообщения, ждущие доставки по Bluetooth. Сами чаты остаются, у них лишь
// обновляется превью. Saved Messages не трогаем никогда: это заметки
// пользователя, они хранятся вечно.
//
// Медиа — отдельная настройка: файлы занимают место, а текст почти нет,
// поэтому человек может хранить переписку вечно, а видео — неделю. Удаляется
// только файл: сообщение с текстом остаётся, а чат показывает «Файл удален».
// Неотправленные сообщения тоже пропускаем, им файл ещё нужен для повтора.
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
const MEDIA_RETENTION_KEY = 'privacy:mediaRetentionDays';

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
let currentMedia: RetentionDays = null;

// null («Никогда»), если ничего нет или чтение не удалось.
const readDays = async (key: string): Promise<RetentionDays> => {
  try {
    const raw = await AsyncStorage.getItem(key);
    const parsed = raw === null ? null : Number(raw);
    return isRetentionDays(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

const writeDays = async (key: string, days: RetentionDays): Promise<void> => {
  if (days === null) {
    await AsyncStorage.removeItem(key);
  } else {
    await AsyncStorage.setItem(key, String(days));
  }
};

/** Сохранённый срок для сообщений. */
export const loadRetentionDays = async (): Promise<RetentionDays> => {
  current = await readDays(RETENTION_KEY);
  return current;
};

/** Сохранённый срок для файлов вложений. */
export const loadMediaRetentionDays = async (): Promise<RetentionDays> => {
  currentMedia = await readDays(MEDIA_RETENTION_KEY);
  return currentMedia;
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
  await writeDays(RETENTION_KEY, days);
};

/** Сохраняет срок для файлов; ведёт себя как saveRetentionDays. */
export const saveMediaRetentionDays = async (
  days: RetentionDays,
): Promise<void> => {
  if (!isRetentionDays(days)) {
    throw new Error('Unknown retention period');
  }
  currentMedia = days;
  await writeDays(MEDIA_RETENTION_KEY, days);
};

export const getRetentionDays = (): RetentionDays => current;

/**
 * Граница хранения в мс: всё, что старше, удаляется и не принимается.
 * 0, если автоудаление выключено.
 */
export const retentionCutoff = (now: number = Date.now()): number =>
  current === null ? 0 : now - current * DAY_MS;

/** Граница для файлов вложений; 0, если срок не задан. */
export const mediaRetentionCutoff = (now: number = Date.now()): number =>
  currentMedia === null ? 0 : now - currentMedia * DAY_MS;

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

// Сначала база, потом файлы: упавшая на середине очистка оставит лишний файл
// (безвредно), а не сообщение со ссылкой на пустоту. Файлы — по возможности,
// по той же причине.
const removeMediaOlderThan = async (cutoff: number): Promise<string[]> => {
  const { ids, mediaUrls } = await DatabaseService.detachMediaOlderThan(cutoff);
  for (const uri of mediaUrls) {
    await deleteMedia(uri).catch(() => {});
  }
  return ids;
};

/**
 * Удаляет файлы старше срока, тексты остаются. Возвращает id затронутых
 * сообщений, чтобы экран мог обновить их в памяти. Ошибки базы пробрасывает.
 */
export const runMediaRetentionCleanup = async (
  now: number = Date.now(),
): Promise<string[]> => {
  await loadMediaRetentionDays();
  const cutoff = mediaRetentionCutoff(now);
  return cutoff > 0 ? removeMediaOlderThan(cutoff) : [];
};

/**
 * Кнопка «Очистить кэш медиа»: то же самое, но без срока. Границы те же:
 * Saved Messages и неотправленные сообщения остаются.
 */
export const clearMediaCache = (): Promise<string[]> =>
  removeMediaOlderThan(Number.MAX_SAFE_INTEGER);
