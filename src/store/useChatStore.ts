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
import { previewText } from './messagePreview';

// pending: saved locally, not yet handed to a transport.
// sent: delivered to the XMTP network.
// mesh: sent (outgoing) or received (incoming) over the Bluetooth mesh.
// failed: could not be sent.
// read: the recipient has read it. Nothing sets this yet: it needs read
// receipts from the peer.
export type MessageStatus = 'pending' | 'sent' | 'mesh' | 'failed' | 'read';

// What an attachment is, which decides how the bubble draws it.
export type MediaKind = 'image' | 'video' | 'audio' | 'file';

export interface Message {
  id: string;
  // The caption for a media message; may be empty.
  text: string;
  senderId: string;
  timestamp: number;
  chatId?: string;
  status?: MessageStatus;
  // Absolute file:// path of the attachment inside the app's own storage.
  mediaUrl?: string;
  mediaKind?: MediaKind;
  mediaName?: string;
  mediaMime?: string;
  // Size in bytes.
  mediaSize?: number;
}

export interface Chat {
  id: string;
  name: string;
  lastMessage: string;
  unreadCount: number;
  // The peer's Ethereum address, used to reach them over XMTP.
  peerAddress?: string;
  // Archived chats leave the main list and show up under "Архив".
  isArchived?: boolean;
}

// How many messages of a chat are kept in memory at first, and how many each
// "scroll up" adds. The rest stays in SQLite until it is asked for.
// 50 — это несколько экранов сообщений: хватает, чтобы открыть чат без
// подгрузки, и мало, чтобы гидратация всех чатов на старте была быстрой.
export const MESSAGE_PAGE_SIZE = 50;

interface ChatState {
  chats: Chat[];
  currentChatId: string | null;
  messages: Record<string, Message[]>;
  // Whether SQLite holds messages older than the ones loaded for a chat.
  hasMoreMessages: Record<string, boolean>;
  // Chats with an older page being fetched right now.
  loadingOlder: Record<string, boolean>;
  // Stealth mode: opening a chat does not clear its unread count. In memory
  // only, so it is off again after a restart.
  hiddenRead: boolean;
  // null when no chat is open.
  setCurrentChat: (chatId: string | null) => void;
  setHiddenRead: (enabled: boolean) => void;
  markChatRead: (chatId: string) => Promise<void>;
  deleteMessage: (chatId: string, messageId: string) => Promise<void>;
  setChatArchived: (chatId: string, archived: boolean) => Promise<void>;
  // `countUnread: false` stores an incoming message without raising the
  // chat's unread count (history restored from the network).
  // `optimistic: true` shows the message first and saves it afterwards; if
  // the save fails it is taken off the screen again and the error rethrown.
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
  // Loads the next page of older messages for a chat from SQLite.
  loadOlderMessages: (chatId: string) => Promise<void>;
  hydrate: () => Promise<void>;
}

export type AddMessageOptions = {
  countUnread?: boolean;
  optimistic?: boolean;
};

// Ids of messages shown optimistically and not yet in SQLite. They don't
// count towards the pagination offset, which is a position in SQLite.
// The value is the save in progress (it never rejects), so a delete can wait
// for it: deleting first and saving afterwards would bring the message back
// after a restart.
const unsaved = new Map<string, Promise<void>>();

/** Messages of a chat that are in memory AND in SQLite. */
const savedCount = (messages: Message[] | undefined): number =>
  (messages ?? []).filter(message => !unsaved.has(message.id)).length;

// Logs carry only the reason, never the raw error object.
const reasonOf = (error: unknown) =>
  error instanceof Error ? error.message : 'unknown error';

export const useChatStore = create<ChatState>()((set, get) => ({
  chats: [],
  currentChatId: null,
  messages: {},
  hasMoreMessages: {},
  loadingOlder: {},
  hiddenRead: false,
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
    // Switching stealth off while a chat is open reads it right away.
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
    // A message shown optimistically may still be on its way to SQLite.
    await unsaved.get(messageId);
    const deleted = (get().messages[chatId] ?? []).find(
      message => message.id === messageId,
    );
    const remaining = (get().messages[chatId] ?? []).filter(
      message => message.id !== messageId,
    );
    const last = remaining[remaining.length - 1];
    const lastMessage = last ? previewText(last) : '';

    // Persist first, like addMessage: a failed delete leaves the UI as is.
    await DatabaseService.deleteMessage(chatId, messageId, lastMessage);
    if (deleted?.mediaUrl) {
      // Don't keep playing (or holding open) a file that is about to go.
      if (usePlayer.getState().uri === deleted.mediaUrl) {
        await stopPlayback().catch(() => {});
      }
      // Best effort: a leftover file is harmless, a failed delete is not.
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
  addMessage: async (chatId, message, options) => {
    const countUnread = options?.countUnread ?? true;
    const show = () =>
      set(state => ({
        messages: {
          ...state.messages,
          [chatId]: [...(state.messages[chatId] ?? []), message],
        },
        chats: state.chats.map(chat =>
          chat.id === chatId
            ? {
                ...chat,
                lastMessage: previewText(message),
                unreadCount:
                  message.senderId === 'me' || !countUnread
                    ? chat.unreadCount
                    : state.currentChatId === chatId && !state.hiddenRead
                    ? 0
                    : chat.unreadCount + 1,
              }
            : chat,
        ),
      }));

    if (!options?.optimistic) {
      // Persist first so the UI never shows a message that isn't on disk.
      await DatabaseService.insertMessage({ ...message, chatId });
      show();
      return;
    }

    // Optimistic: on screen at once (as `pending`), then saved.
    const previousPreview =
      get().chats.find(chat => chat.id === chatId)?.lastMessage ?? '';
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
      // Never saved, so it must not stay on screen (or be sent).
      set(state => {
        const remaining = (state.messages[chatId] ?? []).filter(
          item => item.id !== message.id,
        );
        const last = remaining[remaining.length - 1];
        return {
          messages: { ...state.messages, [chatId]: remaining },
          chats: state.chats.map(chat =>
            chat.id === chatId
              ? {
                  ...chat,
                  lastMessage: last ? previewText(last) : previousPreview,
                }
              : chat,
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
    const chatId = `chat-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    const chat: Chat = {
      id: chatId,
      name,
      lastMessage: '',
      unreadCount: 0,
      peerAddress,
    };

    await DatabaseService.createChat(chat);

    set(state => ({
      chats: [chat, ...state.chats],
      messages: { ...state.messages, [chatId]: [] },
      hasMoreMessages: { ...state.hasMoreMessages, [chatId]: false },
    }));

    return chat;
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
      // The offset is what is already in memory: it is always the newest
      // messages (new ones are written to SQLite before they are shown).
      // OFFSET в SQLite = «сколько самых новых уже есть в памяти». Сообщение,
      // которое ещё сохраняется (оптимистичное), в памяти есть, а в базе
      // нет; посчитай мы его, страница сдвинулась бы на одно и одно старое
      // сообщение никогда бы не загрузилось.
      // Optimistic messages still being saved are not in SQLite yet.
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

    const chats = await DatabaseService.getAllChats();
    // Only the latest page of each chat; older history is loaded on demand.
    const pages = await Promise.all(
      chats.map(chat =>
        DatabaseService.getMessagesForChatPaginated(
          chat.id,
          MESSAGE_PAGE_SIZE,
          0,
        ),
      ),
    );

    const messages: Record<string, Message[]> = {};
    const hasMoreMessages: Record<string, boolean> = {};
    chats.forEach((chat, index) => {
      messages[chat.id] = pages[index];
      hasMoreMessages[chat.id] = pages[index].length === MESSAGE_PAGE_SIZE;
    });

    set({ chats, messages, hasMoreMessages, loadingOlder: {} });
  },
}));

/**
 * Resolves (never rejects) once the first hydrate() has finished. hydrate()
 * REPLACES the in-memory chats and messages, so anything added to the store
 * before it finishes would vanish from the screen; MessengerService waits for
 * this before storing incoming messages.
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
