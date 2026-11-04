import type { Chat } from '../../store/useChatStore';

/** Запрос в том виде, в котором с ним сравниваем: без пробелов по краям, в нижнем регистре. */
export const normalizeQuery = (query: string): string =>
  query.trim().toLocaleLowerCase();

/**
 * Чаты, у которых имя или превью последнего сообщения содержит запрос, без
 * учёта регистра. Порядок сохраняется. Пустой запрос — все чаты как есть
 * (тот же массив, чтобы мемоизация списка не сбрасывалась).
 *
 * Ищем только по тому, что уже в памяти (имя и `lastMessage` из таблицы
 * chats): поиск мгновенный и не трогает SQLite на каждую букву. Полнотекстового
 * поиска по истории сообщений здесь нет.
 */
export const filterChats = (chats: Chat[], query: string): Chat[] => {
  const needle = normalizeQuery(query);
  if (!needle) {
    return chats;
  }
  return chats.filter(
    chat =>
      chat.name.toLocaleLowerCase().includes(needle) ||
      chat.lastMessage.toLocaleLowerCase().includes(needle),
  );
};
