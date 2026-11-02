import { open, type DB } from '@op-engineering/op-sqlite';
import { SAVED_CHAT_ID, SAVED_CHAT_NAME } from '../store/savedMessages';
import { previewText } from '../store/messagePreview';
import type {
  Chat,
  MediaKind,
  Message,
  MessageStatus,
} from '../store/useChatStore';

const DATABASE_NAME = 'hybridmessenger.db';

let db: DB | null = null;

const getDatabase = (): DB => {
  if (!db) {
    db = open({ name: DATABASE_NAME });
  }
  return db;
};

const addColumnIfMissing = async (
  database: DB,
  table: string,
  column: string,
  definition: string,
): Promise<void> => {
  const result = await database.execute(`PRAGMA table_info(${table});`);
  if (!result.rows.some(row => row.name === column)) {
    await database.execute(
      `ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`,
    );
  }
};

const MESSAGE_COLUMNS =
  'id, chatId, text, senderId, timestamp, status, mediaUrl, mediaKind, mediaName, mediaMime, mediaSize';

const toMessage = (row: Record<string, unknown>): Message => ({
  id: String(row.id),
  chatId: String(row.chatId),
  text: String(row.text),
  senderId: String(row.senderId),
  timestamp: Number(row.timestamp),
  status: String(row.status ?? 'sent') as MessageStatus,
  mediaUrl: row.mediaUrl ? String(row.mediaUrl) : undefined,
  mediaKind: row.mediaKind ? (String(row.mediaKind) as MediaKind) : undefined,
  mediaName: row.mediaName ? String(row.mediaName) : undefined,
  mediaMime: row.mediaMime ? String(row.mediaMime) : undefined,
  mediaSize: row.mediaSize == null ? undefined : Number(row.mediaSize),
});

const seedDatabase = async (database: DB): Promise<void> => {
  // The Saved Messages chat always exists, so it doesn't count as history.
  const result = await database.execute(
    'SELECT COUNT(*) AS count FROM chats WHERE id != ?;',
    [SAVED_CHAT_ID],
  );
  const chatCount = Number(result.rows[0]?.count ?? 0);

  if (chatCount > 0) {
    return;
  }

  const now = Date.now();
  const minute = 1000 * 60;
  const hour = 60 * minute;

  await database.transaction(async tx => {
    await tx.execute(
      'INSERT INTO chats (id, name, lastMessage, unreadCount, updatedAt) VALUES (?, ?, ?, ?, ?);',
      [
        'chat-1',
        'Alice Johnson',
        'Hey, are we still on for today?',
        2,
        now - hour,
      ],
    );
    await tx.execute(
      'INSERT INTO chats (id, name, lastMessage, unreadCount, updatedAt) VALUES (?, ?, ?, ?, ?);',
      ['chat-2', 'Bob Smith', 'Sounds good!', 0, now - 5 * hour],
    );

    await tx.execute(
      'INSERT INTO messages (id, chatId, text, senderId, timestamp) VALUES (?, ?, ?, ?, ?);',
      [
        'msg-1',
        'chat-1',
        'Hey, are we still on for today?',
        'user-1',
        now - hour,
      ],
    );
    await tx.execute(
      'INSERT INTO messages (id, chatId, text, senderId, timestamp) VALUES (?, ?, ?, ?, ?);',
      ['msg-2', 'chat-1', 'Yes! Lunch at 12?', 'user-2', now - 30 * minute],
    );
    await tx.execute(
      'INSERT INTO messages (id, chatId, text, senderId, timestamp) VALUES (?, ?, ?, ?, ?);',
      ['msg-3', 'chat-2', 'Sounds good!', 'user-2', now - 5 * hour],
    );
  });
};

const ensureSavedChat = (database: DB) =>
  database.execute(
    'INSERT OR IGNORE INTO chats (id, name, lastMessage, unreadCount, updatedAt) VALUES (?, ?, ?, ?, ?);',
    [SAVED_CHAT_ID, SAVED_CHAT_NAME, '', 0, 0],
  );

export const DatabaseService = {
  init: async (): Promise<void> => {
    const database = getDatabase();

    // Demo chats are for a brand-new database only. After sign-out the
    // tables are empty but exist, and must stay empty.
    const existing = await database.execute(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'chats';",
    );
    const isNewDatabase = existing.rows.length === 0;

    await database.execute(`
      CREATE TABLE IF NOT EXISTS chats (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        lastMessage TEXT,
        unreadCount INTEGER NOT NULL DEFAULT 0,
        updatedAt INTEGER NOT NULL DEFAULT 0,
        peerAddress TEXT,
        isArchived INTEGER NOT NULL DEFAULT 0
      );
    `);

    await database.execute(`
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        chatId TEXT NOT NULL,
        text TEXT NOT NULL,
        senderId TEXT NOT NULL,
        timestamp INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'sent',
        mediaUrl TEXT,
        mediaKind TEXT,
        mediaName TEXT,
        mediaMime TEXT,
        mediaSize INTEGER
      );
    `);

    // Databases created before these columns existed.
    await addColumnIfMissing(database, 'chats', 'peerAddress', 'TEXT');
    await addColumnIfMissing(
      database,
      'messages',
      'status',
      "TEXT NOT NULL DEFAULT 'sent'",
    );

    await addColumnIfMissing(
      database,
      'chats',
      'isArchived',
      'INTEGER NOT NULL DEFAULT 0',
    );
    for (const [column, definition] of [
      ['mediaUrl', 'TEXT'],
      ['mediaKind', 'TEXT'],
      ['mediaName', 'TEXT'],
      ['mediaMime', 'TEXT'],
      ['mediaSize', 'INTEGER'],
    ]) {
      await addColumnIfMissing(database, 'messages', column, definition);
    }

    // Message ids are the primary key (indexed); this serves the per-chat
    // history query. chats are listed newest first.
    await database.execute(
      'CREATE INDEX IF NOT EXISTS messages_chatId_timestamp_idx ON messages (chatId, timestamp);',
    );
    await database.execute(
      'CREATE INDEX IF NOT EXISTS chats_updatedAt_idx ON chats (updatedAt);',
    );

    await ensureSavedChat(database);

    if (isNewDatabase) {
      await seedDatabase(database);
    }
  },

  /** Deletes every chat and message (sign-out). Keeps Saved Messages, empty. */
  reset: async (): Promise<void> => {
    const database = getDatabase();
    // All or nothing: never a state with messages but no chats.
    await database.transaction(async tx => {
      await tx.execute('DELETE FROM messages;');
      await tx.execute('DELETE FROM chats;');
      await tx.execute(
        'INSERT OR IGNORE INTO chats (id, name, lastMessage, unreadCount, updatedAt) VALUES (?, ?, ?, ?, ?);',
        [SAVED_CHAT_ID, SAVED_CHAT_NAME, '', 0, 0],
      );
    });
  },

  createChat: async (chat: Chat): Promise<void> => {
    const database = getDatabase();

    await database.execute(
      'INSERT INTO chats (id, name, lastMessage, unreadCount, updatedAt, peerAddress) VALUES (?, ?, ?, ?, ?, ?);',
      [
        chat.id,
        chat.name,
        chat.lastMessage,
        chat.unreadCount,
        Date.now(),
        chat.peerAddress ?? null,
      ],
    );
  },

  insertMessage: async (message: Message): Promise<void> => {
    const database = getDatabase();

    const chatId = message.chatId;
    if (!chatId) {
      throw new Error('Cannot persist a message without a chatId');
    }

    await database.transaction(async tx => {
      await tx.execute(
        'INSERT INTO messages (id, chatId, text, senderId, timestamp, status, mediaUrl, mediaKind, mediaName, mediaMime, mediaSize) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);',
        [
          message.id,
          chatId,
          message.text,
          message.senderId,
          message.timestamp,
          message.status ?? 'sent',
          message.mediaUrl ?? null,
          message.mediaKind ?? null,
          message.mediaName ?? null,
          message.mediaMime ?? null,
          message.mediaSize ?? null,
        ],
      );

      await tx.execute(
        'UPDATE chats SET lastMessage = ?, updatedAt = ? WHERE id = ?;',
        [previewText(message), message.timestamp, chatId],
      );
    });
  },

  updateMessageStatus: async (
    messageId: string,
    status: MessageStatus,
  ): Promise<void> => {
    const database = getDatabase();
    await database.execute('UPDATE messages SET status = ? WHERE id = ?;', [
      status,
      messageId,
    ]);
  },

  deleteMessage: async (
    chatId: string,
    messageId: string,
    lastMessage: string,
  ): Promise<void> => {
    const database = getDatabase();

    await database.transaction(async tx => {
      await tx.execute('DELETE FROM messages WHERE id = ? AND chatId = ?;', [
        messageId,
        chatId,
      ]);
      // The chat preview shows whatever message is now the latest.
      await tx.execute('UPDATE chats SET lastMessage = ? WHERE id = ?;', [
        lastMessage,
        chatId,
      ]);
    });
  },

  setChatArchived: async (chatId: string, archived: boolean): Promise<void> => {
    const database = getDatabase();
    await database.execute('UPDATE chats SET isArchived = ? WHERE id = ?;', [
      archived ? 1 : 0,
      chatId,
    ]);
  },

  setUnreadCount: async (
    chatId: string,
    unreadCount: number,
  ): Promise<void> => {
    const database = getDatabase();
    await database.execute('UPDATE chats SET unreadCount = ? WHERE id = ?;', [
      unreadCount,
      chatId,
    ]);
  },

  messageExists: async (messageId: string): Promise<boolean> => {
    const database = getDatabase();
    const result = await database.execute(
      'SELECT 1 AS found FROM messages WHERE id = ? LIMIT 1;',
      [messageId],
    );
    return result.rows.length > 0;
  },

  /** The whole history of a chat, oldest first. Prefer the paginated one. */
  getMessagesForChat: async (chatId: string): Promise<Message[]> => {
    const database = getDatabase();
    const result = await database.execute(
      `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE chatId = ? ORDER BY timestamp ASC, rowid ASC;`,
      [chatId],
    );
    return result.rows.map(toMessage);
  },

  /**
   * One page of a chat's history. `offset` counts messages from the newest
   * one (0 = the latest `limit` messages, `limit` = the page before that).
   * The page is returned oldest first, ready to be put in front of what is
   * already loaded. A page shorter than `limit` means the history ended.
   */
  getMessagesForChatPaginated: async (
    chatId: string,
    limit: number,
    offset: number,
  ): Promise<Message[]> => {
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new Error('limit must be a positive integer');
    }
    if (!Number.isInteger(offset) || offset < 0) {
      throw new Error('offset must be a non-negative integer');
    }
    const database = getDatabase();
    // rowid breaks ties between messages with the same timestamp, so pages
    // never overlap or skip a message.
    const result = await database.execute(
      `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE chatId = ? ORDER BY timestamp DESC, rowid DESC LIMIT ? OFFSET ?;`,
      [chatId, limit, offset],
    );
    return result.rows.map(toMessage).reverse();
  },

  getAllChats: async (): Promise<Chat[]> => {
    const database = getDatabase();
    const result = await database.execute(
      'SELECT id, name, lastMessage, unreadCount, peerAddress, isArchived FROM chats ORDER BY updatedAt DESC;',
    );

    return result.rows.map(row => ({
      id: String(row.id),
      name: String(row.name),
      lastMessage: row.lastMessage === null ? '' : String(row.lastMessage),
      unreadCount: Number(row.unreadCount ?? 0),
      peerAddress: row.peerAddress ? String(row.peerAddress) : undefined,
      isArchived: Number(row.isArchived ?? 0) === 1,
    }));
  },
};
