import type { Chat } from './useChatStore';
import { SAVED_CHAT_ID } from './savedMessages';

// 0 — Saved Messages, 1 — закреплённые, 2 — остальные. Saved Messages выше
// закреплённых: это служебный чат, он всегда первый и сам закрепляться не может.
const rank = (chat: Pick<Chat, 'id' | 'isPinned'>): number => {
  if (chat.id === SAVED_CHAT_ID) {
    return 0;
  }
  return chat.isPinned ? 1 : 2;
};

/**
 * Время чата после нового сообщения. Первое сообщение задаёт его напрямую:
 * время создания чата здесь ничего не значит, а иначе чаты, восстановленные
 * из старой истории, все получили бы момент восстановления. Дальше время только
 * растёт, чтобы сообщение с более ранним временем отправителя (курьер, догон)
 * не опускало чат. DatabaseService.insertMessage считает так же.
 */
export const timeAfterMessage = (
  chat: Pick<Chat, 'lastMessage' | 'lastMessageAt'>,
  timestamp: number,
): number =>
  chat.lastMessage ? Math.max(chat.lastMessageAt ?? 0, timestamp) : timestamp;

/**
 * Порядок списка чатов: сначала группа (см. rank), внутри неё новые сверху.
 * Положение чата выводится только из его данных, а не из прежнего порядка,
 * поэтому откреплённый чат сам возвращается на своё место по времени.
 * Сортировка устойчивая: чаты с одинаковым временем не меняются местами.
 * Возвращает новый массив, потому что стор обновляется иммутабельно.
 */
export const sortChats = (chats: Chat[]): Chat[] =>
  [...chats].sort(
    (a, b) =>
      rank(a) - rank(b) || (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0),
  );
