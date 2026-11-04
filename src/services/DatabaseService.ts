import { open, type DB } from '@op-engineering/op-sqlite';
import { SAVED_CHAT_ID, SAVED_CHAT_NAME } from '../store/savedMessages';
import { previewText } from '../store/messagePreview';
import type {
  Chat,
  MediaKind,
  Message,
  MessageStatus,
} from '../store/useChatStore';

// ─── SQLite: локальная база. Как устроено и почему так ────────────────────
//
// Источник истины для UI — эта база, а Zustand-стор держит в памяти только
// последние 50 сообщений каждого чата (см. пагинацию в useChatStore).
// op-sqlite выбран за синхронный нативный (JSI) доступ без моста: заметно
// быстрее старых sqlite-библиотек RN на тысячах сообщений.
//
// Правила, на которые опирается остальной код:
//   • Все SQL — только с параметрами (?), никогда не склеиваем строки:
//     текст сообщения, имя файла, адрес приходят от чужих людей.
//     Единственное место с подстановкой — addColumnIfMissing, где имена
//     таблиц и колонок — константы из этого файла.
//   • Записи из нескольких шагов (сообщение + превью чата, удаление,
//     сброс) — в транзакции: ошибка посередине не оставит «сообщение без
//     чата» или превью от удалённого сообщения.
//   • Миграции — «добавить колонку, если её нет», а не версии схемы: так
//     база любого старого билда доводится до текущей без отдельного
//     механизма версий.
//
// Индексы (почему именно такие):
//   • messages.id — PRIMARY KEY: поиск по id (проверка дублей при приёме,
//     обновление статуса, удаление).
//   • messages (chatId, timestamp): страница истории
//     «WHERE chatId = ? ORDER BY timestamp DESC, rowid DESC LIMIT/OFFSET».
//     rowid неявно входит в каждый индекс SQLite, поэтому сортировка идёт
//     прямо по индексу, без временной таблицы.
//   • chats (updatedAt): список чатов «новые сверху».
//   • relay_queue (createdAt): выборка живых записей и удаление
//     просроченных по TTL.
//   • mesh_peers.address — PRIMARY KEY: поиск ключа по адресу.
// Другие поиски (по статусу, по peerAddress) идут по данным в памяти
// стора, поэтому отдельные индексы им не нужны.

const DATABASE_NAME = 'hybridmessenger.db';

export type RelayKind = 'own' | 'carried';

/** One row of relay_queue (see init()). */
export type RelayEntry = {
  id: string;
  kind: RelayKind;
  // routingTagHex() of the recipient.
  tag: string;
  // Lower-case recipient address; own entries only.
  recipient: string | null;
  // Own entries: JSON of { id, text, timestamp }. Carried: ''.
  payload: string;
  // Base64 sealed envelope, once there is one.
  envelope: string | null;
  hops: number;
  createdAt: number;
};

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

    // Демо-чаты — только для совсем новой базы. Признак «новая» — нет
    // таблицы chats, а НЕ «нет чатов»: после выхода из аккаунта таблицы пусты,
    // но демо возвращаться не должны.
    // Demo chats are for a brand-new database only. After sign-out the
    // tables are empty but exist, and must stay empty.
    const existing = await database.execute(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'chats';",
    );
    const isNewDatabase = existing.rows.length === 0;

    // WAL: a write (an incoming message) no longer blocks reads (the chat
    // list, a page of history) and each commit is one append instead of a
    // rewrite of the rollback journal. With WAL, synchronous=NORMAL is still
    // crash-safe for the database; only the last commits before a power loss
    // can be lost, which the network re-delivers anyway.
    await database.execute('PRAGMA journal_mode = WAL;');
    await database.execute('PRAGMA synchronous = NORMAL;');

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

    // Mesh store-and-forward (MeshService). `own` rows are this phone's
    // messages waiting for their recipient (payload = the plain message,
    // which is in `messages` anyway); `carried` rows are other people's
    // sealed envelopes this phone carries (payload empty, envelope only).
    await database.execute(`
      CREATE TABLE IF NOT EXISTS relay_queue (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        tag TEXT NOT NULL,
        recipient TEXT,
        payload TEXT NOT NULL DEFAULT '',
        envelope TEXT,
        hops INTEGER NOT NULL DEFAULT 0,
        createdAt INTEGER NOT NULL
      );
    `);
    await database.execute(
      'CREATE INDEX IF NOT EXISTS relay_queue_createdAt_idx ON relay_queue (createdAt);',
    );
    // Wallet public keys of peers met over Bluetooth (from their signed
    // hello). Public data; needed to seal relayed messages for them.
    await database.execute(`
      CREATE TABLE IF NOT EXISTS mesh_peers (
        address TEXT PRIMARY KEY,
        publicKey TEXT NOT NULL,
        seenAt INTEGER NOT NULL
      );
    `);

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
      await tx.execute('DELETE FROM relay_queue;');
      await tx.execute('DELETE FROM mesh_peers;');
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

    // Сообщение и превью чата — одной транзакцией: иначе при сбое между
    // ними список чатов показывал бы текст, которого нет в переписке.
    // INSERT (а не INSERT OR REPLACE): повторная вставка того же id — это
    // ошибка логики дедупликации, и её лучше увидеть, чем молча затереть.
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
      // A deleted message of ours must not stay in the Bluetooth relay
      // queue either (MeshService stores it as `own-<id>`).
      await tx.execute('DELETE FROM relay_queue WHERE id = ?;', [
        `own-${messageId}`,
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
    // OFFSET считается от самого нового сообщения. rowid как второй ключ
    // сортировки: у сообщений с одинаковым timestamp (пачка из истории)
    // иначе порядок не определён, и страницы могли бы перекрываться или
    // терять сообщение на границе.
    // rowid breaks ties between messages with the same timestamp, so pages
    // never overlap or skip a message.
    const result = await database.execute(
      `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE chatId = ? ORDER BY timestamp DESC, rowid DESC LIMIT ? OFFSET ?;`,
      [chatId, limit, offset],
    );
    return result.rows.map(toMessage).reverse();
  },

  // --- Mesh store-and-forward -------------------------------------------

  /** Adds an entry; an entry with the same id is kept as it is. */
  enqueueRelay: async (entry: RelayEntry): Promise<void> => {
    await getDatabase().execute(
      'INSERT OR IGNORE INTO relay_queue (id, kind, tag, recipient, payload, envelope, hops, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?);',
      [
        entry.id,
        entry.kind,
        entry.tag,
        entry.recipient,
        entry.payload,
        entry.envelope,
        entry.hops,
        entry.createdAt,
      ],
    );
  },

  /** Entries created at or after `notBefore`, oldest first. */
  getRelayEntries: async (
    notBefore: number,
    limit: number,
  ): Promise<RelayEntry[]> => {
    const result = await getDatabase().execute(
      'SELECT id, kind, tag, recipient, payload, envelope, hops, createdAt FROM relay_queue WHERE createdAt >= ? ORDER BY createdAt ASC LIMIT ?;',
      [notBefore, limit],
    );
    return result.rows.map(row => ({
      id: String(row.id),
      kind: row.kind === 'own' ? 'own' : 'carried',
      tag: String(row.tag),
      recipient: row.recipient ? String(row.recipient) : null,
      payload: String(row.payload ?? ''),
      envelope: row.envelope ? String(row.envelope) : null,
      hops: Number(row.hops ?? 0),
      createdAt: Number(row.createdAt),
    }));
  },

  setRelayEnvelope: async (id: string, envelope: string): Promise<void> => {
    await getDatabase().execute(
      'UPDATE relay_queue SET envelope = ? WHERE id = ?;',
      [envelope, id],
    );
  },

  deleteRelayEntry: async (id: string): Promise<void> => {
    await getDatabase().execute('DELETE FROM relay_queue WHERE id = ?;', [id]);
  },

  /** Drops entries older than `before` (they have expired). */
  purgeRelay: async (before: number): Promise<void> => {
    await getDatabase().execute(
      'DELETE FROM relay_queue WHERE createdAt < ?;',
      [before],
    );
  },

  countRelay: async (kind?: RelayKind): Promise<number> => {
    const result = kind
      ? await getDatabase().execute(
          'SELECT COUNT(*) AS count FROM relay_queue WHERE kind = ?;',
          [kind],
        )
      : await getDatabase().execute(
          'SELECT COUNT(*) AS count FROM relay_queue;',
        );
    return Number(result.rows[0]?.count ?? 0);
  },

  savePeerKey: async (address: string, publicKey: string): Promise<void> => {
    await getDatabase().execute(
      'INSERT OR REPLACE INTO mesh_peers (address, publicKey, seenAt) VALUES (?, ?, ?);',
      [address.toLowerCase(), publicKey, Date.now()],
    );
  },

  getPeerKey: async (address: string): Promise<string | null> => {
    const result = await getDatabase().execute(
      'SELECT publicKey FROM mesh_peers WHERE address = ? LIMIT 1;',
      [address.toLowerCase()],
    );
    const key = result.rows[0]?.publicKey;
    return key ? String(key) : null;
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
