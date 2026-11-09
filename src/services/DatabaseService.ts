import { open, type DB } from '@op-engineering/op-sqlite';
import { SAVED_CHAT_ID, SAVED_CHAT_NAME } from '../store/savedMessages';
import { previewText } from '../store/messagePreview';
import {
  parseReactions,
  serializeReactions,
  type Reactions,
} from '../store/reactions';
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
//   • chats (updatedAt): список чатов «новые сверху». Это Chat.lastMessageAt:
//     время последнего сообщения, а у чата без сообщений — время создания.
//   • chat_participants (chatId, address) — PRIMARY KEY: участники группы
//     читаются по chatId (префикс ключа), повторная запись того же
//     участника ничего не дублирует.
//   • chats.groupId — без индекса: группу по id ищем в памяти стора.
//   • relay_queue (createdAt): выборка живых записей и удаление
//     просроченных по TTL.
//   • mesh_peers.address — PRIMARY KEY: поиск ключа по адресу.
//   • contacts.walletAddress — PRIMARY KEY: адрес в нижнем регистре, чтобы
//     один кошелёк в разной записи (mesh и checksum) не дал двух контактов.
// Другие поиски (по статусу, по peerAddress) идут по данным в памяти
// стора, поэтому отдельные индексы им не нужны.

const DATABASE_NAME = 'hybridmessenger.db';

// Занятое место: вложения по типам и файл базы.
export type StorageUsage = {
  media: Record<MediaKind, { count: number; bytes: number }>;
  databaseBytes: number;
};

const MAX_RELAY_SEEN_ROWS = 5000;
const MAX_PEER_KEYS = 5000;

export type RelayKind = 'own' | 'carried';

/** Строка relay_queue (см. init()). */
export type RelayEntry = {
  id: string;
  kind: RelayKind;
  // routingTagHex() получателя.
  tag: string;
  // Адрес получателя в нижнем регистре; только для own-записей.
  recipient: string | null;
  // own: JSON { id, text, timestamp }. carried: ''.
  payload: string;
  // Запечатанный конверт в base64, когда он уже есть.
  envelope: string | null;
  // Сколько прыжков уже сделано. В таблице — колонка `hops`.
  hopCount: number;
  // carried: BLE-адрес устройства, передавшего конверт (на iOS неизвестен).
  source?: string | null;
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
  'id, chatId, text, senderId, timestamp, status, mediaUrl, mediaKind, mediaName, mediaMime, mediaSize, reactions';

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
  reactions: parseReactions(row.reactions),
});

const seedDatabase = async (database: DB): Promise<void> => {
  // «Избранное» есть всегда, поэтому за историю его не считаем.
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
    const existing = await database.execute(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'chats';",
    );
    const isNewDatabase = existing.rows.length === 0;

    // WAL: запись (входящее сообщение) не блокирует чтение (список чатов,
    // страницу истории), а каждый коммит — одно дописывание в конец вместо
    // перезаписи rollback-журнала. С WAL режим synchronous=NORMAL всё ещё
    // не портит базу при падении; при отключении питания могут пропасть лишь
    // последние коммиты, а их сеть всё равно доставит заново.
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

    // Для баз, созданных до появления этих колонок.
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
      // JSON { reactor: emoji } (см. store/reactions.ts) или NULL.
      ['reactions', 'TEXT'],
    ]) {
      await addColumnIfMissing(database, 'messages', column, definition);
    }
    // id группы в XMTP; NULL для личного чата.
    await addColumnIfMissing(database, 'chats', 'groupId', 'TEXT');
    // Участники группы, кроме этого кошелька (адреса с контрольной суммой).
    await database.execute(`
      CREATE TABLE IF NOT EXISTS chat_participants (
        chatId TEXT NOT NULL,
        walletAddress TEXT NOT NULL,
        PRIMARY KEY (chatId, walletAddress)
      );
    `);

    // Закреплён ли чат; порядок считает стор (store/chatOrder.ts).
    await addColumnIfMissing(
      database,
      'chats',
      'isPinned',
      'INTEGER NOT NULL DEFAULT 0',
    );
    // Локальная адресная книга: ник знает только этот телефон.
    await database.execute(`
      CREATE TABLE IF NOT EXISTS contacts (
        walletAddress TEXT PRIMARY KEY,
        nickname TEXT NOT NULL
      );
    `);

    await database.execute(
      'CREATE INDEX IF NOT EXISTS messages_chatId_timestamp_idx ON messages (chatId, timestamp);',
    );
    await database.execute(
      'CREATE INDEX IF NOT EXISTS chats_updatedAt_idx ON chats (updatedAt);',
    );

    // Store-and-forward для mesh (MeshService). Строки `own` — сообщения
    // этого телефона, ждущие получателя (payload — открытое сообщение, оно и
    // так лежит в `messages`); строки `carried` — чужие запечатанные
    // конверты, которые несёт этот телефон (payload пуст, только envelope).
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
    // BLE-адрес устройства, передавшего чужой конверт: квота на одно устройство.
    await addColumnIfMissing(database, 'relay_queue', 'source', 'TEXT');
    // Публичные ключи кошельков: из подписанного hello при встрече по
    // Bluetooth или из обмена через XMTP. Данные публичные; нужны, чтобы
    // запечатывать для них ретранслируемые сообщения.
    await database.execute(`
      CREATE TABLE IF NOT EXISTS mesh_peers (
        address TEXT PRIMARY KEY,
        publicKey TEXT NOT NULL,
        seenAt INTEGER NOT NULL
      );
    `);

    // Какие конверты этот телефон уже принимал («Вышка»). Без журнала сообщение
    // ходило бы по кругу: доставленная и удалённая запись принималась бы снова.
    await database.execute(`
      CREATE TABLE IF NOT EXISTS relay_seen (
        envelopeId TEXT PRIMARY KEY,
        seenAt INTEGER NOT NULL
      );
    `);
    await database.execute(
      'CREATE INDEX IF NOT EXISTS relay_seen_seenAt_idx ON relay_seen (seenAt);',
    );

    // Кому и когда мы передали ключ кошелька через XMTP (MessengerKeyExchange).
    await database.execute(`
      CREATE TABLE IF NOT EXISTS key_announcements (
        address TEXT PRIMARY KEY,
        announcedAt INTEGER NOT NULL
      );
    `);

    await ensureSavedChat(database);

    if (isNewDatabase) {
      await seedDatabase(database);
    }
  },

  /** Стирает все чаты и сообщения при выходе; «Избранное» остаётся пустым. */
  reset: async (): Promise<void> => {
    const database = getDatabase();
    // Всё или ничего: не бывает состояния «сообщения есть, чатов нет».
    await database.transaction(async tx => {
      await tx.execute('DELETE FROM messages;');
      await tx.execute('DELETE FROM chats;');
      await tx.execute('DELETE FROM chat_participants;');
      // Ники — данные прежней личности, новая не должна их наследовать.
      await tx.execute('DELETE FROM contacts;');
      await tx.execute('DELETE FROM relay_queue;');
      await tx.execute('DELETE FROM relay_seen;');
      await tx.execute('DELETE FROM mesh_peers;');
      await tx.execute('DELETE FROM key_announcements;');
      await tx.execute(
        'INSERT OR IGNORE INTO chats (id, name, lastMessage, unreadCount, updatedAt) VALUES (?, ?, ?, ?, ?);',
        [SAVED_CHAT_ID, SAVED_CHAT_NAME, '', 0, 0],
      );
    });
  },

  createChat: async (chat: Chat): Promise<void> => {
    const database = getDatabase();

    if (!chat.groupId) {
      await database.execute(
        'INSERT INTO chats (id, name, lastMessage, unreadCount, updatedAt, peerAddress) VALUES (?, ?, ?, ?, ?, ?);',
        [
          chat.id,
          chat.name,
          chat.lastMessage,
          chat.unreadCount,
          chat.lastMessageAt ?? Date.now(),
          chat.peerAddress ?? null,
        ],
      );
      return;
    }
    // Группа и её участники вместе: группы без людей не бывает.
    await database.transaction(async tx => {
      await tx.execute(
        'INSERT INTO chats (id, name, lastMessage, unreadCount, updatedAt, groupId) VALUES (?, ?, ?, ?, ?, ?);',
        [
          chat.id,
          chat.name,
          chat.lastMessage,
          chat.unreadCount,
          chat.lastMessageAt ?? Date.now(),
          chat.groupId ?? null,
        ],
      );
      for (const address of chat.participants ?? []) {
        await tx.execute(
          'INSERT OR IGNORE INTO chat_participants (chatId, walletAddress) VALUES (?, ?);',
          [chat.id, address],
        );
      }
    });
  },

  /** Заменяет имя и состав группы (они поменялись в сети). */
  updateGroupChat: async (
    chatId: string,
    name: string,
    participants: string[],
  ): Promise<void> => {
    await getDatabase().transaction(async tx => {
      await tx.execute('UPDATE chats SET name = ? WHERE id = ?;', [
        name,
        chatId,
      ]);
      await tx.execute('DELETE FROM chat_participants WHERE chatId = ?;', [
        chatId,
      ]);
      for (const address of participants) {
        await tx.execute(
          'INSERT OR IGNORE INTO chat_participants (chatId, walletAddress) VALUES (?, ?);',
          [chatId, address],
        );
      }
    });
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
        'INSERT INTO messages (id, chatId, text, senderId, timestamp, status, mediaUrl, mediaKind, mediaName, mediaMime, mediaSize, reactions) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);',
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
          serializeReactions(message.reactions),
        ],
      );

      // Правило то же, что в timeAfterMessage (стор): первое сообщение задаёт
      // время чата, а более раннее, чем уже есть, не опускает его в списке.
      // Правые части SET видят старые значения, поэтому порядок здесь не важен.
      await tx.execute(
        "UPDATE chats SET lastMessage = ?, updatedAt = CASE WHEN COALESCE(lastMessage, '') = '' THEN ? ELSE MAX(updatedAt, ?) END WHERE id = ?;",
        [previewText(message), message.timestamp, message.timestamp, chatId],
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
      // Удалённое своё сообщение не должно оставаться и в очереди
      // ретрансляции по Bluetooth (MeshService хранит его как `own-<id>`).
      await tx.execute('DELETE FROM relay_queue WHERE id = ?;', [
        `own-${messageId}`,
      ]);
      // Превью чата — то сообщение, что теперь стало последним.
      await tx.execute('UPDATE chats SET lastMessage = ? WHERE id = ?;', [
        lastMessage,
        chatId,
      ]);
    });
  },

  /**
   * Автоудаление: стирает все сообщения старше `cutoff` (мс) во всех чатах,
   * включая Saved Messages. Возвращает число удалённых сообщений и пути их
   * вложений — файлы удаляет вызывающий (RetentionService): файловая система
   * не участвует в транзакции SQLite.
   */
  /**
   * Отвязывает от сообщений файлы старше `cutoff`: стирает `mediaUrl`, а тип,
   * имя и размер оставляет, чтобы чат показал заглушку «Файл удален». Текст и
   * само сообщение не трогает. Возвращает id сообщений и пути файлов, которые
   * вызывающий должен удалить после этого.
   *
   * Сообщение остаётся в базе под своим id, поэтому догон XMTP считает его
   * дубликатом и файл не вернётся. Не затрагиваются Saved Messages (хранится
   * вечно) и неотправленные сообщения: очередь повторов читает файл с диска.
   */
  detachMediaOlderThan: async (
    cutoff: number,
  ): Promise<{ ids: string[]; mediaUrls: string[] }> => {
    if (!Number.isFinite(cutoff) || cutoff <= 0) {
      throw new Error('cutoff must be a positive timestamp');
    }
    const where = `mediaUrl IS NOT NULL AND timestamp < ? AND chatId != ? AND status NOT IN ('pending', 'failed', 'mesh', 'searching')`;
    const params = [cutoff, SAVED_CHAT_ID];
    let ids: string[] = [];
    let mediaUrls: string[] = [];
    await getDatabase().transaction(async tx => {
      const found = await tx.execute(
        `SELECT id, mediaUrl FROM messages WHERE ${where};`,
        params,
      );
      if (found.rows.length === 0) {
        return;
      }
      ids = found.rows.map(row => String(row.id));
      mediaUrls = found.rows.map(row => String(row.mediaUrl));
      await tx.execute(
        `UPDATE messages SET mediaUrl = NULL WHERE ${where};`,
        params,
      );
    });
    return { ids, mediaUrls };
  },

  /**
   * Сколько места занимают вложения (по типам) и файл базы. Размеры берутся
   * из `mediaSize`, а не обходом папки: на диск не ходим ради каждого файла.
   * Размер базы — из PRAGMA: путь к файлу на платформах разный.
   */
  getStorageUsage: async (): Promise<StorageUsage> => {
    const database = getDatabase();
    const media: StorageUsage['media'] = {
      image: { count: 0, bytes: 0 },
      video: { count: 0, bytes: 0 },
      audio: { count: 0, bytes: 0 },
      file: { count: 0, bytes: 0 },
    };
    const kinds = await database.execute(
      'SELECT mediaKind, COUNT(*) AS count, COALESCE(SUM(mediaSize), 0) AS bytes FROM messages WHERE mediaUrl IS NOT NULL GROUP BY mediaKind;',
    );
    for (const row of kinds.rows) {
      const kind = String(row.mediaKind);
      const entry = kind in media ? media[kind as MediaKind] : media.file;
      entry.count += Number(row.count ?? 0);
      entry.bytes += Number(row.bytes ?? 0);
    }
    const size = await database.execute(
      'SELECT page_count * page_size AS size FROM pragma_page_count(), pragma_page_size();',
    );
    return { media, databaseBytes: Number(size.rows[0]?.size ?? 0) };
  },

  deleteMessagesOlderThan: async (
    cutoff: number,
  ): Promise<{ deleted: number; mediaUrls: string[] }> => {
    if (!Number.isFinite(cutoff) || cutoff <= 0) {
      throw new Error('cutoff must be a positive timestamp');
    }
    const database = getDatabase();
    let deleted = 0;
    let mediaUrls: string[] = [];

    // Одна транзакция: либо удалено всё старое вместе с превью чатов и
    // записями очереди ретрансляции, либо (при сбое посередине) ничего.
    // Иначе список чатов мог бы показывать превью уже удалённого сообщения.
    //
    // Saved Messages хранится вечно и в этих запросах не участвует.
    //
    // Запрос «timestamp < ?» идёт полным проходом по messages: индекс
    // (chatId, timestamp) начинается с chatId и тут не помогает. Отдельный
    // индекс по timestamp замедлял бы каждую запись сообщения ради одного
    // прохода при старте, поэтому его нет.
    await database.transaction(async tx => {
      const chats = await tx.execute(
        'SELECT DISTINCT chatId FROM messages WHERE timestamp < ? AND chatId != ?;',
        [cutoff, SAVED_CHAT_ID],
      );
      if (chats.rows.length === 0) {
        return;
      }
      const media = await tx.execute(
        'SELECT mediaUrl FROM messages WHERE timestamp < ? AND chatId != ? AND mediaUrl IS NOT NULL;',
        [cutoff, SAVED_CHAT_ID],
      );
      mediaUrls = media.rows.map(row => String(row.mediaUrl));

      // Свои сообщения, которые ещё ждут курьера по Bluetooth (`own-<id>`),
      // тоже уходят: иначе удалённый текст доставили бы позже.
      await tx.execute(
        "DELETE FROM relay_queue WHERE id IN (SELECT 'own-' || id FROM messages WHERE timestamp < ? AND chatId != ?);",
        [cutoff, SAVED_CHAT_ID],
      );
      const result = await tx.execute(
        'DELETE FROM messages WHERE timestamp < ? AND chatId != ?;',
        [cutoff, SAVED_CHAT_ID],
      );
      deleted = Number(result.rowsAffected ?? 0);

      // Превью каждого затронутого чата — его новое последнее сообщение
      // (или пусто, если в чате ничего не осталось).
      for (const row of chats.rows) {
        const chatId = String(row.chatId);
        const latest = await tx.execute(
          'SELECT text, mediaKind, mediaName FROM messages WHERE chatId = ? ORDER BY timestamp DESC, rowid DESC LIMIT 1;',
          [chatId],
        );
        const last = latest.rows[0];
        await tx.execute('UPDATE chats SET lastMessage = ? WHERE id = ?;', [
          last
            ? previewText({
                text: String(last.text ?? ''),
                mediaKind: last.mediaKind
                  ? (String(last.mediaKind) as MediaKind)
                  : undefined,
                mediaName: last.mediaName ? String(last.mediaName) : undefined,
              })
            : '',
          chatId,
        ]);
      }
    });
    return { deleted, mediaUrls };
  },

  setChatArchived: async (chatId: string, archived: boolean): Promise<void> => {
    const database = getDatabase();
    await database.execute('UPDATE chats SET isArchived = ? WHERE id = ?;', [
      archived ? 1 : 0,
      chatId,
    ]);
  },

  setChatPinned: async (chatId: string, pinned: boolean): Promise<void> => {
    await getDatabase().execute('UPDATE chats SET isPinned = ? WHERE id = ?;', [
      pinned ? 1 : 0,
      chatId,
    ]);
  },

  /**
   * Сохраняет ник и сразу переименовывает личный чат с этим адресом. Ник
   * пишется прямо в chats.name: это имя читают поиск, уведомления, экран
   * создания группы и аватары, и каждому из них не нужен отдельный поиск в
   * contacts. Одна транзакция: контакт и имя чата не разойдутся при сбое.
   */
  saveContact: async (address: string, nickname: string): Promise<void> => {
    const walletAddress = address.toLowerCase();
    await getDatabase().transaction(async tx => {
      await tx.execute(
        'INSERT OR REPLACE INTO contacts (walletAddress, nickname) VALUES (?, ?);',
        [walletAddress, nickname],
      );
      // lower(): у чатов из mesh и из AddContact адрес в разном регистре.
      await tx.execute(
        'UPDATE chats SET name = ? WHERE lower(peerAddress) = ? AND groupId IS NULL;',
        [nickname, walletAddress],
      );
    });
  },

  /**
   * Удаляет ник и возвращает личному чату с этим адресом имя `fallbackName`.
   * Сам чат и сообщения не трогает. Одна транзакция, как в saveContact: чат не
   * останется с ником, которого больше нет в адресной книге.
   */
  deleteContact: async (
    address: string,
    fallbackName: string,
  ): Promise<void> => {
    const walletAddress = address.toLowerCase();
    await getDatabase().transaction(async tx => {
      await tx.execute('DELETE FROM contacts WHERE walletAddress = ?;', [
        walletAddress,
      ]);
      await tx.execute(
        'UPDATE chats SET name = ? WHERE lower(peerAddress) = ? AND groupId IS NULL;',
        [fallbackName, walletAddress],
      );
    });
  },

  /** Все ники: адрес в нижнем регистре → ник. */
  getContacts: async (): Promise<Record<string, string>> => {
    const result = await getDatabase().execute(
      'SELECT walletAddress, nickname FROM contacts;',
    );
    return Object.fromEntries(
      result.rows.map(row => [String(row.walletAddress), String(row.nickname)]),
    );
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

  /** Сохраняет реакции сообщения (undefined — реакций нет). */
  setMessageReactions: async (
    messageId: string,
    reactions: Reactions | undefined,
  ): Promise<void> => {
    await getDatabase().execute(
      'UPDATE messages SET reactions = ? WHERE id = ?;',
      [serializeReactions(reactions), messageId],
    );
  },

  /**
   * Чат и реакции сохранённого сообщения (оно может быть не загружено в
   * память) или null, если такого сообщения нет.
   */
  getMessageReactions: async (
    messageId: string,
  ): Promise<{ chatId: string; reactions?: Reactions } | null> => {
    const result = await getDatabase().execute(
      'SELECT chatId, reactions FROM messages WHERE id = ? LIMIT 1;',
      [messageId],
    );
    const row = result.rows[0];
    return row
      ? { chatId: String(row.chatId), reactions: parseReactions(row.reactions) }
      : null;
  },

  messageExists: async (messageId: string): Promise<boolean> => {
    const database = getDatabase();
    const result = await database.execute(
      'SELECT 1 AS found FROM messages WHERE id = ? LIMIT 1;',
      [messageId],
    );
    return result.rows.length > 0;
  },

  /** Вся история чата, старые сначала. Лучше брать постраничную версию. */
  getMessagesForChat: async (chatId: string): Promise<Message[]> => {
    const database = getDatabase();
    const result = await database.execute(
      `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE chatId = ? ORDER BY timestamp ASC, rowid ASC;`,
      [chatId],
    );
    return result.rows.map(toMessage);
  },

  /**
   * Одна страница истории чата. `offset` отсчитывается от самого нового
   * сообщения (0 — последние `limit` сообщений, `limit` — страница перед
   * ними). Страница возвращается старыми вперёд, чтобы её можно было сразу
   * поставить перед уже загруженным. Страница короче `limit` — история
   * закончилась.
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
    const result = await database.execute(
      `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE chatId = ? ORDER BY timestamp DESC, rowid DESC LIMIT ? OFFSET ?;`,
      [chatId, limit, offset],
    );
    return result.rows.map(toMessage).reverse();
  },

  // --- Store-and-forward для mesh ----------------------------------------

  /** Добавляет запись; если запись с таким id уже есть, она не меняется. */
  enqueueRelay: async (entry: RelayEntry): Promise<void> => {
    await getDatabase().execute(
      'INSERT OR IGNORE INTO relay_queue (id, kind, tag, recipient, payload, envelope, hops, createdAt, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);',
      [
        entry.id,
        entry.kind,
        entry.tag,
        entry.recipient,
        entry.payload,
        entry.envelope,
        entry.hopCount,
        entry.createdAt,
        entry.source ?? null,
      ],
    );
  },

  /** Записи, созданные не раньше `notBefore`, старые сначала. */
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
      hopCount: Number(row.hops ?? 0),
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

  /** Удаляет записи старше `before` (они просрочены). */
  purgeRelay: async (before: number): Promise<void> => {
    await getDatabase().execute(
      'DELETE FROM relay_queue WHERE createdAt < ?;',
      [before],
    );
  },

  /** id наших сообщений, которые ещё ждут в relay_queue. */
  getOwnRelayMessageIds: async (): Promise<string[]> => {
    const result = await getDatabase().execute(
      "SELECT id FROM relay_queue WHERE kind = 'own';",
    );
    return result.rows.map(row => String(row.id).slice('own-'.length));
  },

  hasSeenRelay: async (envelopeId: string): Promise<boolean> => {
    const result = await getDatabase().execute(
      'SELECT envelopeId FROM relay_seen WHERE envelopeId = ? LIMIT 1;',
      [envelopeId],
    );
    return result.rows.length > 0;
  },

  markRelaySeen: async (envelopeId: string, seenAt: number): Promise<void> => {
    await getDatabase().execute(
      'INSERT OR IGNORE INTO relay_seen (envelopeId, seenAt) VALUES (?, ?);',
      [envelopeId, seenAt],
    );
  },

  purgeRelaySeen: async (before: number): Promise<void> => {
    const database = getDatabase();
    await database.execute('DELETE FROM relay_seen WHERE seenAt < ?;', [
      before,
    ]);
    // Потолок: потерять старую отметку безопаснее, чем дать телефону рядом
    // раздувать таблицу. Лишняя копия отсеется по id сообщения.
    await database.execute(
      'DELETE FROM relay_seen WHERE envelopeId NOT IN (SELECT envelopeId FROM relay_seen ORDER BY seenAt DESC LIMIT ?);',
      [MAX_RELAY_SEEN_ROWS],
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

  /** Сколько чужих конвертов сейчас занято от этого BLE-устройства. */
  countRelayFromSource: async (source: string): Promise<number> => {
    const result = await getDatabase().execute(
      "SELECT COUNT(*) AS count FROM relay_queue WHERE kind = 'carried' AND source = ?;",
      [source],
    );
    return Number(result.rows[0]?.count ?? 0);
  },

  getKeyAnnouncedAt: async (address: string): Promise<number | null> => {
    const result = await getDatabase().execute(
      'SELECT announcedAt FROM key_announcements WHERE address = ? LIMIT 1;',
      [address.toLowerCase()],
    );
    const announcedAt = result.rows[0]?.announcedAt;
    return announcedAt === undefined ? null : Number(announcedAt);
  },

  setKeyAnnouncedAt: async (
    address: string,
    announcedAt: number,
  ): Promise<void> => {
    await getDatabase().execute(
      'INSERT OR REPLACE INTO key_announcements (address, announcedAt) VALUES (?, ?);',
      [address.toLowerCase(), announcedAt],
    );
  },

  savePeerKey: async (address: string, publicKey: string): Promise<void> => {
    const database = getDatabase();
    await database.execute(
      'INSERT OR REPLACE INTO mesh_peers (address, publicKey, seenAt) VALUES (?, ?, ?);',
      [address.toLowerCase(), publicKey, Date.now()],
    );
    // Новый XMTP-адрес ничего не стоит, поэтому таблице нужен потолок. Ключи
    // тех, с кем есть чат, не вытесняются: иначе поток мусора лишил бы их
    // доставки через курьеров.
    await database.execute(
      'DELETE FROM mesh_peers WHERE address NOT IN (SELECT lower(peerAddress) FROM chats WHERE peerAddress IS NOT NULL) AND address NOT IN (SELECT address FROM mesh_peers ORDER BY seenAt DESC LIMIT ?);',
      [MAX_PEER_KEYS],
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
      'SELECT id, name, lastMessage, unreadCount, updatedAt, peerAddress, isArchived, isPinned, groupId FROM chats ORDER BY updatedAt DESC;',
    );
    // Все участники одним запросом, а не по запросу на каждую группу.
    const members = await database.execute(
      'SELECT chatId, walletAddress FROM chat_participants ORDER BY rowid ASC;',
    );
    const byChat = new Map<string, string[]>();
    for (const row of members.rows) {
      const chatId = String(row.chatId);
      byChat.set(chatId, [
        ...(byChat.get(chatId) ?? []),
        String(row.walletAddress),
      ]);
    }

    return result.rows.map(row => {
      const chat: Chat = {
        id: String(row.id),
        name: String(row.name),
        lastMessage: row.lastMessage === null ? '' : String(row.lastMessage),
        unreadCount: Number(row.unreadCount ?? 0),
        lastMessageAt: Number(row.updatedAt ?? 0),
        peerAddress: row.peerAddress ? String(row.peerAddress) : undefined,
        isArchived: Number(row.isArchived ?? 0) === 1,
        isPinned: Number(row.isPinned ?? 0) === 1,
      };
      if (row.groupId) {
        chat.groupId = String(row.groupId);
        chat.participants = byChat.get(chat.id) ?? [];
      }
      return chat;
    });
  },
};
