import { MAX_RELAY_HOPS } from './MeshRelayCrypto';

// Правила «Вышки» (многоскачковой ретрансляции) без побочных эффектов.

// Столько запись живёт на каждом телефоне: достаточно, чтобы курьер встретил
// адресата в обычной жизни, но телефоны не таскают чужой мусор неделями.
export const RELAY_TTL_MS = 48 * 60 * 60 * 1000;
// Часы телефонов расходятся; настолько мы их прощаем.
export const MAX_CLOCK_SKEW_MS = 10 * 60 * 1000;
// Журнал виденных конвертов живёт дольше самих записей: копия у курьера
// отсчитывает TTL заново от момента получения.
export const RELAY_SEEN_TTL_MS = 2 * RELAY_TTL_MS;

// Подключение к соседу дороже скана. Есть что передать — спрашиваем чаще,
// очередь пуста — только чтобы заметить нового соседа и узнать его ключ.
export const ACTIVE_PROBE_COOLDOWN_MS = 60 * 1000;
export const IDLE_PROBE_COOLDOWN_MS = 10 * 60 * 1000;

// Сколько чужих конвертов телефон принимает от одного устройства. Автор
// спрятан в конверте, поэтому считаем того, кто записал кадр. Совпадает с
// порцией за подключение: честный курьер укладывается в одну встречу.
export const MAX_CARRIED_PER_DEVICE = 20;

// Собеседник может сидеть в другом XMTP-приложении и не ответить никогда,
// поэтому просим его ключ не чаще раза в сутки.
export const KEY_ANNOUNCE_RETRY_MS = 24 * 60 * 60 * 1000;
// Не даёт собеседнику заставлять нас отвечать на каждый его запрос.
export const KEY_REPLY_COOLDOWN_MS = 5 * 60 * 1000;

/** Ключ передаём один раз; повторяем, только пока не получили ответный. */
export const shouldAnnounceKey = (
  announcedAt: number | null,
  now: number,
  hasPeerKey: boolean,
): boolean =>
  announcedAt === null ||
  (!hasPeerKey && now - announcedAt >= KEY_ANNOUNCE_RETRY_MS);

/**
 * Отвечать ли своим ключом на запрос собеседника. Сообщения с ключом не
 * сохраняются, и догон XMTP приносит старый запрос снова; без проверки времени
 * запроса каждый ответ показывал бы собеседнику, что приложение запущено.
 */
export const shouldReplyWithKey = (
  announcedAt: number | null,
  now: number,
  requestSentAt: number,
): boolean =>
  announcedAt === null ||
  (requestSentAt > announcedAt && now - announcedAt >= KEY_REPLY_COOLDOWN_MS);

/**
 * Проверяет подписанное отправителем время у получателя. Подпись курьер не
 * подделает, так что срок общий на весь путь, сколько бы прыжков ни было.
 */
export const isFreshSignedTime = (timestamp: number, now: number): boolean =>
  timestamp >= now - RELAY_TTL_MS - MAX_CLOCK_SKEW_MS &&
  timestamp <= now + MAX_CLOCK_SKEW_MS;

/** Можно ли передать запись ещё одному курьеру. */
export const canForward = (hopCount: number): boolean =>
  hopCount < MAX_RELAY_HOPS;

/** Кадр с большим числом прыжков отбрасывается, а не сохраняется. */
export const acceptsHopCount = (hopCount: number): boolean =>
  hopCount <= MAX_RELAY_HOPS;

export const shouldProbePeer = (
  lastProbedAt: number | undefined,
  now: number,
  hasQueuedEntries: boolean,
): boolean => {
  if (lastProbedAt === undefined) {
    return true;
  }
  const cooldown = hasQueuedEntries
    ? ACTIVE_PROBE_COOLDOWN_MS
    : IDLE_PROBE_COOLDOWN_MS;
  return now - lastProbedAt >= cooldown;
};
