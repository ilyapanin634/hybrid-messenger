// ─── useChatStore: единое состояние UI. Как устроено и почему так ────────
//
// Zustand, а не Redux/Context: экраны подписываются СЕЛЕКТОРАМИ на узкие
// куски (ChatScreen — только на свой чат и его сообщения, список чатов —
// только на chats), и изменение одного сообщения не перерисовывает
// остальное. Для этого все обновления иммутабельны: меняется только объект
// изменённого чата/сообщения, остальные сохраняют ссылку (и React.memo
// строк их пропускает).
//
// Порядок «база ↔ память» — главное правило файла:
//   • входящие и создание чата: СНАЧАЛА SQLite, потом стор. Экран никогда не
//     показывает то, чего нет на диске (иначе после перезапуска оно исчезнет);
//   • свои исходящие (optimistic): СНАЧАЛА стор, потом SQLite, с откатом при
//     ошибке. Пузырь появляется мгновенно, но если запись не удалась — он
//     убирается и сообщение не отправляется.
//
// В памяти — только последние MESSAGE_PAGE_SIZE сообщений чата: с тысячами
// сообщений в сторе каждое обновление копировало бы большие массивы.
// Старые страницы подгружаются из SQLite при прокрутке вверх.
import { create } from 'zustand';
import { DatabaseService } from '../services/DatabaseService';
import { deleteMedia } from '../services/MediaService';
import { stopPlayback, usePlayer } from '../services/VoicePlayer';
import { sortChats, timeAfterMessage } from './chatOrder';
import { previewText } from './messagePreview';
import { shortAddress } from './shortAddress';
import { withReaction, type Reactions } from './reactions';
import {
  runMediaRetentionCleanup,
  runRetentionCleanup,
} from '../services/RetentionService';

// pending — сохранено локально, транспорту ещё не передано.
// sent — доставлено в сеть XMTP.
// mesh — отправлено (исходящее) или получено (входящее) через Bluetooth-mesh.
// failed — отправить не удалось.
// read — получатель прочитал. Пока этот статус никто не ставит: нужны
// уведомления о прочтении от собеседника.
// searching: получателя нет рядом, сообщение ждёт в relay_queue курьера или
// встречи с адресатом («Вышка»).
export type MessageStatus =
  | 'pending'
  | 'sent'
  | 'mesh'
  | 'searching'
  | 'failed'
  | 'read';

// Тип вложения: от него зависит, как пузырь его рисует.
export type MediaKind = 'image' | 'video' | 'audio' | 'file';

export interface Message {
  id: string;
  // Для медиа это подпись; может быть пустой.
  text: string;
  senderId: string;
  timestamp: number;
  chatId?: string;
  status?: MessageStatus;
  // Абсолютный путь file:// к вложению в хранилище приложения.
  mediaUrl?: string;
  mediaKind?: MediaKind;
  mediaName?: string;
  mediaMime?: string;
  // Байты.
  mediaSize?: number;
  // Кто какую реакцию поставил ('me' или адрес в нижнем регистре -> эмодзи).
  reactions?: Reactions;
}

export interface Chat {
  id: string;
  name: string;
  lastMessage: string;
  unreadCount: number;
  // Время последнего сообщения (мс), у чата без сообщений — время создания.
  // По нему сортируется список. В SQLite это колонка chats.updatedAt.
  lastMessageAt?: number;
  // Ethereum-адрес собеседника, по нему пишем через XMTP.
  peerAddress?: string;
  isArchived?: boolean;
  // Закреплён в верхней части списка (см. store/chatOrder.ts).
  isPinned?: boolean;
  // Только у группы: id XMTP-группы. peerAddress у группы нет.
  groupId?: string;
  // Участники группы, кроме нашего кошелька (адреса в checksum-формате).
  participants?: string[];
}

export const isGroupChat = (chat: Pick<Chat, 'groupId'> | undefined) =>
  Boolean(chat?.groupId);

// Сколько сообщений чата держим в памяти сразу и сколько добавляет каждая
// прокрутка вверх; остальное лежит в SQLite, пока не понадобится.
// 50 — это несколько экранов сообщений: хватает, чтобы открыть чат без
// подгрузки, и мало, чтобы гидратация всех чатов на старте была быстрой.
export const MESSAGE_PAGE_SIZE = 50;

interface ChatState {
  chats: Chat[];
  // Адресная книга: адрес в нижнем регистре → ник.
  contacts: Record<string, string>;
  currentChatId: string | null;
  messages: Record<string, Message[]>;
  // Есть ли в SQLite сообщения старше уже загруженных.
  hasMoreMessages: Record<string, boolean>;
  loadingOlder: Record<string, boolean>;
  // Скрытый режим: открытие чата не сбрасывает счётчик непрочитанных. Только
  // в памяти, поэтому после перезапуска снова выключен.
  hiddenRead: boolean;
  setCurrentChat: (chatId: string | null) => void;
  setHiddenRead: (enabled: boolean) => void;
  markChatRead: (chatId: string) => Promise<void>;
  deleteMessage: (chatId: string, messageId: string) => Promise<void>;
  // Файлы этих сообщений удалены с диска: убирает ссылку только в памяти
  // (в SQLite её уже стёр detachMediaOlderThan), пузырь покажет заглушку.
  forgetMediaFiles: (messageIds: string[]) => void;
  setChatArchived: (chatId: string, archived: boolean) => Promise<void>;
  setChatPinned: (chatId: string, pinned: boolean) => Promise<void>;
  // Сохраняет ник адреса и переименовывает личный чат с этим адресом.
  saveContact: (address: string, nickname: string) => Promise<void>;
  // Удаляет ник; чат остаётся, его имя снова становится коротким адресом.
  deleteContact: (address: string) => Promise<void>;
  // `countUnread: false` сохраняет входящее, не увеличивая счётчик
  // непрочитанных (история, восстановленная из сети).
  // `optimistic: true` сначала показывает сообщение, потом сохраняет; если
  // запись не удалась, оно убирается с экрана и ошибка пробрасывается дальше.
  addMessage: (
    chatId: string,
    message: Message,
    options?: AddMessageOptions,
  ) => Promise<void>;
  updateMessageStatus: (
    chatId: string,
    messageId: string,
    status: MessageStatus,
  ) => Promise<void>;
  createChat: (name: string, peerAddress?: string) => Promise<Chat>;
  // Чат XMTP-группы (сначала пишется в SQLite вместе с участниками).
  createGroupChat: (
    name: string,
    groupId: string,
    participants: string[],
  ) => Promise<Chat>;
  updateGroupChat: (
    chatId: string,
    name: string,
    participants: string[],
  ) => Promise<void>;
  // Ставит (`emoji`) или снимает (null) реакцию `reactor` на сообщение чата
  // `chatId`, даже если сообщение не загружено в память. false, если такого
  // сообщения в чате нет.
  applyReaction: (
    chatId: string,
    messageId: string,
    reactor: string,
    emoji: string | null,
  ) => Promise<boolean>;
  loadOlderMessages: (chatId: string) => Promise<void>;
  hydrate: () => Promise<void>;
}

export type AddMessageOptions = {
  countUnread?: boolean;
  optimistic?: boolean;
};

// Id сообщений, показанных оптимистично и ещё не записанных в SQLite. В
// offset пагинации они не входят: это позиция в SQLite. Значение — идущая
// запись (никогда не отклоняется), чтобы удаление могло её дождаться: если
// сначала удалить, а потом записать, сообщение вернётся после перезапуска.
const unsaved = new Map<string, Promise<void>>();

/** Сообщения чата, которые есть и в памяти, И в SQLite. */
const savedCount = (messages: Message[] | undefined): number =>
  (messages ?? []).filter(message => !unsaved.has(message.id)).length;

// В лог идёт только причина, а не сам объект ошибки.
const reasonOf = (error: unknown) =>
  error instanceof Error ? error.message : 'unknown error';

const newChatId = () =>
  `chat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

// Реакции читаются, меняются и записываются обратно: две одновременно (своё
// нажатие и входящая) начали бы с одного старого значения, и одна потерялась
// бы. Поэтому они идут строго по очереди.
let reactionQueue: Promise<unknown> = Promise.resolve();

export const useChatStore = create<ChatState>()((set, get) => ({
  chats: [],
  contacts: {},
  currentChatId: null,
  messages: {},
  hasMoreMessages: {},
  loadingOlder: {},
  hiddenRead: false,
  forgetMediaFiles: messageIds => {
    const gone = new Set(messageIds);
    set(state => {
      const messages = { ...state.messages };
      for (const [chatId, list] of Object.entries(state.messages)) {
        // Чужие чаты сохраняют ссылку на массив — их строки не перерисуются.
        if (list.some(message => gone.has(message.id))) {
          messages[chatId] = list.map(message =>
            gone.has(message.id)
              ? { ...message, mediaUrl: undefined }
              : message,
          );
        }
      }
      return { messages };
    });
  },
  setCurrentChat: chatId => {
    set({ currentChatId: chatId });
    if (chatId && !get().hiddenRead) {
      get()
        .markChatRead(chatId)
        .catch(error => {
          console.warn('Failed to mark chat as read:', reasonOf(error));
        });
    }
  },
  setHiddenRead: enabled => {
    set({ hiddenRead: enabled });
    // Если выключить скрытый режим при открытом чате, он сразу прочитывается.
    const { currentChatId } = get();
    if (!enabled && currentChatId) {
      get()
        .markChatRead(currentChatId)
        .catch(error => {
          console.warn('Failed to mark chat as read:', reasonOf(error));
        });
    }
  },
  markChatRead: async chatId => {
    const chat = get().chats.find(item => item.id === chatId);
    if (!chat || chat.unreadCount === 0) {
      return;
    }
    set(state => ({
      chats: state.chats.map(item =>
        item.id === chatId ? { ...item, unreadCount: 0 } : item,
      ),
    }));
    await DatabaseService.setUnreadCount(chatId, 0);
  },
  deleteMessage: async (chatId, messageId) => {
    // Оптимистичное сообщение может ещё записываться в SQLite.
    await unsaved.get(messageId);
    const deleted = (get().messages[chatId] ?? []).find(
      message => message.id === messageId,
    );
    const remaining = (get().messages[chatId] ?? []).filter(
      message => message.id !== messageId,
    );
    const last = remaining[remaining.length - 1];
    const lastMessage = last ? previewText(last) : '';

    // Сначала база, как в addMessage: если удалить не вышло, экран не меняется.
    await DatabaseService.deleteMessage(chatId, messageId, lastMessage);
    if (deleted?.mediaUrl) {
      // Не играем (и не держим открытым) файл, который сейчас удалим.
      if (usePlayer.getState().uri === deleted.mediaUrl) {
        await stopPlayback().catch(() => {});
      }
      // По возможности: лишний файл безвреден, в отличие от сорванного удаления.
      deleteMedia(deleted.mediaUrl).catch(() => {});
    }

    set(state => ({
      messages: {
        ...state.messages,
        [chatId]: (state.messages[chatId] ?? []).filter(
          message => message.id !== messageId,
        ),
      },
      chats: state.chats.map(chat =>
        chat.id === chatId ? { ...chat, lastMessage } : chat,
      ),
    }));
  },
  setChatArchived: async (chatId, archived) => {
    await DatabaseService.setChatArchived(chatId, archived);
    set(state => ({
      chats: state.chats.map(chat =>
        chat.id === chatId ? { ...chat, isArchived: archived } : chat,
      ),
    }));
  },
  setChatPinned: async (chatId, pinned) => {
    await DatabaseService.setChatPinned(chatId, pinned);
    set(state => ({
      chats: sortChats(
        state.chats.map(chat =>
          chat.id === chatId ? { ...chat, isPinned: pinned } : chat,
        ),
      ),
    }));
  },
  saveContact: async (address, nickname) => {
    const name = nickname.trim();
    if (!name) {
      throw new Error('Nickname must not be empty');
    }
    const key = address.toLowerCase();
    await DatabaseService.saveContact(key, name);
    set(state => ({
      contacts: { ...state.contacts, [key]: name },
      chats: state.chats.map(chat =>
        !chat.groupId && chat.peerAddress?.toLowerCase() === key
          ? { ...chat, name }
          : chat,
      ),
    }));
  },
  deleteContact: async address => {
    const key = address.toLowerCase();
    const isPeerChat = (chat: Chat) =>
      !chat.groupId && chat.peerAddress?.toLowerCase() === key;
    // Адрес чата, а не ключ: так имя станет таким же, каким было при создании.
    const name = shortAddress(get().chats.find(isPeerChat)?.peerAddress ?? key);
    await DatabaseService.deleteContact(key, name);
    set(state => ({
      contacts: Object.fromEntries(
        Object.entries(state.contacts).filter(([saved]) => saved !== key),
      ),
      chats: state.chats.map(chat =>
        isPeerChat(chat) ? { ...chat, name } : chat,
      ),
    }));
  },
  addMessage: async (chatId, message, options) => {
    const countUnread = options?.countUnread ?? true;
    const show = () =>
      set(state => ({
        messages: {
          ...state.messages,
          [chatId]: [...(state.messages[chatId] ?? []), message],
        },
        // Пересортировка при каждом сообщении: иначе порядок в памяти отставал
        // бы от lastMessageAt и чаты «прыгали» при следующей сортировке.
        chats: sortChats(
          state.chats.map(chat =>
            chat.id === chatId
              ? {
                  ...chat,
                  lastMessage: previewText(message),
                  lastMessageAt: timeAfterMessage(chat, message.timestamp),
                  unreadCount:
                    message.senderId === 'me' || !countUnread
                      ? chat.unreadCount
                      : state.currentChatId === chatId && !state.hiddenRead
                      ? 0
                      : chat.unreadCount + 1,
                }
              : chat,
          ),
        ),
      }));

    if (!options?.optimistic) {
      // Сначала база, чтобы экран не показывал того, чего нет на диске.
      await DatabaseService.insertMessage({ ...message, chatId });
      show();
      return;
    }

    const previous = get().chats.find(chat => chat.id === chatId);
    const previousPreview = previous?.lastMessage ?? '';
    const previousTime = previous?.lastMessageAt;
    show();
    const save = DatabaseService.insertMessage({ ...message, chatId });
    unsaved.set(
      message.id,
      save.then(
        () => {},
        () => {},
      ),
    );
    try {
      await save;
    } catch (error) {
      // Не сохранилось — значит, не должно оставаться на экране (и уходить в сеть).
      set(state => {
        const remaining = (state.messages[chatId] ?? []).filter(
          item => item.id !== message.id,
        );
        const last = remaining[remaining.length - 1];
        return {
          messages: { ...state.messages, [chatId]: remaining },
          // Несохранённого сообщения не было: чат возвращается на прежнее место.
          chats: sortChats(
            state.chats.map(chat =>
              chat.id === chatId
                ? {
                    ...chat,
                    lastMessage: last ? previewText(last) : previousPreview,
                    lastMessageAt: Math.max(
                      previousTime ?? 0,
                      ...remaining.map(item => item.timestamp),
                    ),
                  }
                : chat,
            ),
          ),
        };
      });
      throw error;
    } finally {
      unsaved.delete(message.id);
    }
  },
  updateMessageStatus: async (chatId, messageId, status) => {
    set(state => ({
      messages: {
        ...state.messages,
        [chatId]: (state.messages[chatId] ?? []).map(message =>
          message.id === messageId ? { ...message, status } : message,
        ),
      },
    }));

    await DatabaseService.updateMessageStatus(messageId, status);
  },
  createChat: async (name, peerAddress) => {
    const chatId = newChatId();
    // Чат от входящего сообщения создаётся с коротким адресом; если этот
    // человек уже есть в адресной книге, сразу показываем его ник.
    const nicknameOf = () =>
      peerAddress ? get().contacts[peerAddress.toLowerCase()] : undefined;
    const draft: Chat = {
      id: chatId,
      name: nicknameOf() ?? name,
      lastMessage: '',
      unreadCount: 0,
      lastMessageAt: Date.now(),
      peerAddress,
    };

    await DatabaseService.createChat(draft);

    // Ник могли сохранить, пока шла запись: SQLite его уже получил через
    // UPDATE в saveContact, а чата в памяти тогда ещё не было.
    const chat = { ...draft, name: nicknameOf() ?? draft.name };
    set(state => ({
      chats: sortChats([chat, ...state.chats]),
      messages: { ...state.messages, [chatId]: [] },
      hasMoreMessages: { ...state.hasMoreMessages, [chatId]: false },
    }));

    return chat;
  },
  createGroupChat: async (name, groupId, participants) => {
    const chat: Chat = {
      id: newChatId(),
      name,
      lastMessage: '',
      unreadCount: 0,
      lastMessageAt: Date.now(),
      groupId,
      participants,
    };
    await DatabaseService.createChat(chat);
    set(state => ({
      chats: sortChats([chat, ...state.chats]),
      messages: { ...state.messages, [chat.id]: [] },
      hasMoreMessages: { ...state.hasMoreMessages, [chat.id]: false },
    }));
    return chat;
  },
  updateGroupChat: async (chatId, name, participants) => {
    await DatabaseService.updateGroupChat(chatId, name, participants);
    set(state => ({
      chats: state.chats.map(chat =>
        chat.id === chatId ? { ...chat, name, participants } : chat,
      ),
    }));
  },
  applyReaction: (chatId, messageId, reactor, emoji) => {
    const run = async (): Promise<boolean> => {
      // Своё оптимистичное сообщение может ещё записываться на диск.
      await unsaved.get(messageId);
      const loaded = (get().messages[chatId] ?? []).find(
        message => message.id === messageId,
      );
      let current: Reactions | undefined;
      if (loaded) {
        current = loaded.reactions;
      } else {
        // Старше того, что в памяти, — ищем в SQLite. Подходит только
        // сообщение ЭТОГО чата, чтобы собеседник не мог трогать чужие чаты.
        const stored = await DatabaseService.getMessageReactions(messageId);
        if (!stored || stored.chatId !== chatId) {
          return false;
        }
        current = stored.reactions;
      }
      const next = withReaction(current, reactor, emoji);
      if (next === current) {
        return true;
      }
      // Сначала база, как и для всех входящих изменений.
      await DatabaseService.setMessageReactions(messageId, next);
      set(state => ({
        messages: {
          ...state.messages,
          [chatId]: (state.messages[chatId] ?? []).map(message =>
            message.id === messageId
              ? { ...message, reactions: next }
              : message,
          ),
        },
      }));
      return true;
    };
    const result = reactionQueue.then(run, run);
    reactionQueue = result.catch(() => {});
    return result;
  },
  loadOlderMessages: async chatId => {
    const state = get();
    if (state.loadingOlder[chatId] || state.hasMoreMessages[chatId] === false) {
      return;
    }
    set(current => ({
      loadingOlder: { ...current.loadingOlder, [chatId]: true },
    }));
    try {
      // OFFSET в SQLite = «сколько самых новых уже есть в памяти» (в памяти
      // всегда самые новые: новые пишутся в SQLite до показа). Сообщение,
      // которое ещё сохраняется (оптимистичное), в памяти есть, а в базе
      // нет; посчитай мы его, страница сдвинулась бы на одно и одно старое
      // сообщение никогда бы не загрузилось.
      const offset = savedCount(get().messages[chatId]);
      const page = await DatabaseService.getMessagesForChatPaginated(
        chatId,
        MESSAGE_PAGE_SIZE,
        offset,
      );
      set(current => {
        const loaded = current.messages[chatId] ?? [];
        const known = new Set(loaded.map(message => message.id));
        return {
          messages: {
            ...current.messages,
            [chatId]: [
              ...page.filter(message => !known.has(message.id)),
              ...loaded,
            ],
          },
          hasMoreMessages: {
            ...current.hasMoreMessages,
            [chatId]: page.length === MESSAGE_PAGE_SIZE,
          },
        };
      });
    } finally {
      set(current => ({
        loadingOlder: { ...current.loadingOlder, [chatId]: false },
      }));
    }
  },
  hydrate: async () => {
    await DatabaseService.init();
    // Автоудаление — до загрузки в память: удалённые сообщения не должны
    // мелькнуть на экране. Ошибка очистки не мешает открыть приложение:
    // сообщения просто удалятся при следующем запуске.
    try {
      await runRetentionCleanup();
    } catch (error) {
      console.warn('Retention cleanup failed:', reasonOf(error));
    }
    // Отдельно: сбой очистки сообщений не должен оставлять файлы на диске.
    try {
      await runMediaRetentionCleanup();
    } catch (error) {
      console.warn('Media retention cleanup failed:', reasonOf(error));
    }

    const chats = sortChats(await DatabaseService.getAllChats());
    // Только последняя страница каждого чата; старое подгружается по запросу.
    const [contacts, pages] = await Promise.all([
      DatabaseService.getContacts(),
      Promise.all(
        chats.map(chat =>
          DatabaseService.getMessagesForChatPaginated(
            chat.id,
            MESSAGE_PAGE_SIZE,
            0,
          ),
        ),
      ),
    ]);

    const messages: Record<string, Message[]> = {};
    const hasMoreMessages: Record<string, boolean> = {};
    chats.forEach((chat, index) => {
      messages[chat.id] = pages[index];
      hasMoreMessages[chat.id] = pages[index].length === MESSAGE_PAGE_SIZE;
    });

    set({ chats, contacts, messages, hasMoreMessages, loadingOlder: {} });
  },
}));

/**
 * Завершается (никогда не отклоняется), когда отработал первый hydrate().
 * hydrate() ЗАМЕНЯЕТ чаты и сообщения в памяти, так что добавленное в стор до
 * его окончания пропало бы с экрана; MessengerService ждёт этого промиса,
 * прежде чем сохранять входящие.
 */
export const storeReady: Promise<void> = useChatStore
  .getState()
  .hydrate()
  .catch(error => {
    console.error(
      'Failed to hydrate chat history from the database:',
      reasonOf(error),
    );
  });
