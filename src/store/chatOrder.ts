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
 * Порядок списка чатов. Сортировка устойчивая: внутри каждой группы чаты
 * сохраняют прежний порядок (по времени из SQLite). Возвращает новый массив,
 * потому что стор обновляется иммутабельно.
 */
export const sortChats = (chats: Chat[]): Chat[] =>
  [...chats].sort((a, b) => rank(a) - rank(b));
