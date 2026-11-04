// ─── Реакции на сообщения: чистая логика. Почему так ──────────────────────
//
// Реакции хранятся у сообщения как карта «кто → какой эмодзи» (колонка
// messages.reactions, JSON). Ключ — 'me' для своей реакции (как senderId
// своих сообщений) или адрес собеседника в нижнем регистре. Одна реакция на
// человека, как в Telegram: новая заменяет старую, повторное нажатие той же
// снимает её.
//
// Набор эмодзи закрыт (REACTION_EMOJIS) и проверяется и при отправке, и при
// приёме: реакция — это не канал для произвольного текста от чужого
// человека, и закрытый набор держит JSON маленьким.

/** Реакции в меню долгого нажатия, в этом порядке. */
export const REACTION_EMOJIS = ['❤️', '👍', '🔥', '😂', '😮'] as const;
export type ReactionEmoji = (typeof REACTION_EMOJIS)[number];

/** кто ('me' или адрес в нижнем регистре) -> эмодзи */
export type Reactions = Record<string, string>;

// В большой группе их может набраться много; сверх лимита новые реакции
// игнорируются (уже поставившие могут свою поменять).
export const MAX_REACTORS = 256;

export const isReactionEmoji = (value: unknown): value is ReactionEmoji =>
  typeof value === 'string' &&
  (REACTION_EMOJIS as readonly string[]).includes(value);

const isReactorKey = (key: string) =>
  key === 'me' || /^0x[0-9a-f]{40}$/.test(key);

/**
 * Разбирает реакции из SQLite (JSON-текст) с проверкой. Всё некорректное
 * отбрасывается, чтобы не ломать сообщение.
 */
export const parseReactions = (json: unknown): Reactions | undefined => {
  if (typeof json !== 'string' || !json) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return undefined;
  }
  const result: Reactions = {};
  let count = 0;
  for (const [key, emoji] of Object.entries(parsed)) {
    if (count >= MAX_REACTORS) {
      break;
    }
    if (isReactorKey(key) && isReactionEmoji(emoji)) {
      result[key] = emoji;
      count += 1;
    }
  }
  return count > 0 ? result : undefined;
};

/** JSON для SQLite или null, если реакций нет. */
export const serializeReactions = (reactions?: Reactions): string | null =>
  reactions && Object.keys(reactions).length > 0
    ? JSON.stringify(reactions)
    : null;

/**
 * Новый объект реакций, где у `reactor` стоит `emoji` (или реакция снята при
 * `emoji` = null). undefined, если ничего не осталось. Исходный не меняет.
 */
export const withReaction = (
  reactions: Reactions | undefined,
  reactor: string,
  emoji: string | null,
): Reactions | undefined => {
  const key = reactor === 'me' ? 'me' : reactor.toLowerCase();
  if (!isReactorKey(key)) {
    return reactions;
  }
  const rest = Object.fromEntries(
    Object.entries(reactions ?? {}).filter(
      ([reactorKey]) => reactorKey !== key,
    ),
  );
  if (emoji === null) {
    return Object.keys(rest).length > 0 ? rest : undefined;
  }
  if (!isReactionEmoji(emoji)) {
    return reactions;
  }
  if (!(key in (reactions ?? {})) && Object.keys(rest).length >= MAX_REACTORS) {
    return reactions;
  }
  return { ...rest, [key]: emoji };
};

export type ReactionSummary = { emoji: string; count: number; mine: boolean };

/** По плашке на эмодзи в порядке меню: сколько и есть ли среди них наша. */
export const summarizeReactions = (
  reactions: Reactions | undefined,
): ReactionSummary[] => {
  if (!reactions) {
    return [];
  }
  const values = Object.values(reactions);
  return REACTION_EMOJIS.map(emoji => ({
    emoji,
    count: values.filter(value => value === emoji).length,
    mine: reactions.me === emoji,
  })).filter(summary => summary.count > 0);
};
