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
