import { open } from '@op-engineering/op-sqlite';
import { DatabaseService } from '../src/services/DatabaseService';

const database = (open as jest.Mock)({ name: 'x' });
const execute = database.execute as jest.Mock;
const sql = () => execute.mock.calls.map(call => String(call[0]));

beforeEach(() => execute.mockClear());

// Сервис открывает своё соединение, а мок отдаёт новый объект на каждый вызов
// open(), поэтому берём последний.
const serviceDb = () => {
  const { results } = (open as jest.Mock).mock;
  return results[results.length - 1].value;
};

it('creates the Saved Messages chat on init without a peer address', async () => {
  await DatabaseService.init();

  const insert = execute.mock.calls.find(call =>
    /INSERT OR IGNORE INTO chats/.test(String(call[0])),
  );
  expect(insert?.[1][0]).toBe('saved-messages');
  expect(insert?.[1][1]).toBe('Saved Messages');
});

it('does not let Saved Messages count as history when seeding', async () => {
  await DatabaseService.init();

  const count = execute.mock.calls.find(call =>
    /COUNT\(\*\)/.test(String(call[0])),
  );
  expect(count?.[1]).toEqual(['saved-messages']);
});

it('persists the unread count', async () => {
  await DatabaseService.setUnreadCount('c1', 0);

  expect(sql().some(q => /UPDATE chats SET unreadCount/.test(q))).toBe(true);
  expect(execute).toHaveBeenCalledWith(expect.any(String), [0, 'c1']);
});

describe('media and archive columns', () => {
  it('adds the new columns to older databases', async () => {
    // Делаем вид, что колонок нет: PRAGMA table_info возвращает пустой результат.
    await DatabaseService.init();

    const alters = sql().filter(q => /ALTER TABLE/.test(q));
    expect(alters.join('\n')).toEqual(
      expect.stringContaining('ALTER TABLE chats ADD COLUMN isArchived'),
    );
    for (const column of [
      'mediaUrl',
      'mediaKind',
      'mediaName',
      'mediaMime',
      'mediaSize',
    ]) {
      expect(alters.join('\n')).toContain(
        `ALTER TABLE messages ADD COLUMN ${column}`,
      );
    }
  });

  it('stores the archive flag as 0/1', async () => {
    await DatabaseService.setChatArchived('c1', true);
    expect(execute).toHaveBeenLastCalledWith(
      expect.stringContaining('UPDATE chats SET isArchived'),
      [1, 'c1'],
    );

    await DatabaseService.setChatArchived('c1', false);
    expect(execute).toHaveBeenLastCalledWith(expect.any(String), [0, 'c1']);
  });

  it('reads archived chats and media messages back', async () => {
    execute.mockResolvedValueOnce({
      rows: [
        {
          id: 'c1',
          name: 'A',
          lastMessage: null,
          unreadCount: 0,
          peerAddress: null,
          isArchived: 1,
        },
        {
          id: 'c2',
          name: 'B',
          lastMessage: 'x',
          unreadCount: 1,
          isArchived: 0,
        },
      ],
    });
    const chats = await DatabaseService.getAllChats();
    expect(chats.map(c => c.isArchived)).toEqual([true, false]);

    execute.mockResolvedValueOnce({
      rows: [
        {
          id: 'm1',
          chatId: 'c1',
          text: '',
          senderId: 'me',
          timestamp: 5,
          status: 'sent',
          mediaUrl: 'file:///a.png',
          mediaKind: 'image',
          mediaName: 'a.png',
          mediaMime: 'image/png',
          mediaSize: 42,
        },
        {
          id: 'm2',
          chatId: 'c1',
          text: 'hi',
          senderId: 'x',
          timestamp: 6,
          status: 'mesh',
        },
      ],
    });
    const [media, plain] = await DatabaseService.getMessagesForChat('c1');
    expect(media).toMatchObject({
      mediaUrl: 'file:///a.png',
      mediaKind: 'image',
      mediaName: 'a.png',
      mediaMime: 'image/png',
      mediaSize: 42,
    });
    expect(plain.mediaUrl).toBeUndefined();
    expect(plain.mediaSize).toBeUndefined();
  });
});

it('writes media fields and a media preview when inserting a message', async () => {
  const tx = {
    execute: jest.fn(async (..._args: unknown[]) => ({ rows: [] })),
  };
  (serviceDb().transaction as jest.Mock).mockImplementationOnce(
    async (run: (tx: unknown) => Promise<void>) => run(tx),
  );

  await DatabaseService.insertMessage({
    id: 'm1',
    chatId: 'c1',
    text: '',
    senderId: 'me',
    timestamp: 9,
    status: 'pending',
    mediaUrl: 'file:///a.pdf',
    mediaKind: 'file',
    mediaName: 'a.pdf',
    mediaMime: 'application/pdf',
    mediaSize: 77,
  });

  const [insert, preview] = tx.execute.mock.calls as unknown as [
    [string, unknown[]],
    [string, unknown[]],
  ];
  expect(insert[0]).toContain('mediaUrl');
  expect(insert[1]).toEqual([
    'm1',
    'c1',
    '',
    'me',
    9,
    'pending',
    'file:///a.pdf',
    'file',
    'a.pdf',
    'application/pdf',
    77,
    // reactions: пока нет.
    null,
  ]);
  expect(preview[1]).toEqual(['a.pdf', 9, 9, 'c1']);
});

it('deletes a message and updates the chat preview in one transaction', async () => {
  const tx = {
    execute: jest.fn(async (..._args: unknown[]) => ({ rows: [] })),
  };
  (serviceDb().transaction as jest.Mock).mockImplementationOnce(
    async (run: (tx: unknown) => Promise<void>) => run(tx),
  );

  await DatabaseService.deleteMessage('c1', 'm1', 'previous');

  expect(tx.execute).toHaveBeenNthCalledWith(
    1,
    expect.stringContaining('DELETE FROM messages'),
    ['m1', 'c1'],
  );
  // Своя копия, ждущая в очереди ретрансляции Bluetooth, тоже удаляется.
  expect(tx.execute).toHaveBeenNthCalledWith(
    2,
    'DELETE FROM relay_queue WHERE id = ?;',
    ['own-m1'],
  );
  expect(tx.execute).toHaveBeenNthCalledWith(
    3,
    expect.stringContaining('UPDATE chats SET lastMessage'),
    ['previous', 'c1'],
  );
});

describe('relay queue (mesh store-and-forward)', () => {
  const entry = {
    id: 'own-m1',
    kind: 'own' as const,
    tag: '0011223344556677',
    recipient: '0xabc',
    payload: '{"id":"m1"}',
    envelope: null,
    hopCount: 0,
    createdAt: 1000,
  };

  it('lists our own messages still waiting in the relay queue', async () => {
    execute.mockClear();
    execute.mockResolvedValueOnce({
      rows: [{ id: 'own-m1' }, { id: 'own-m2' }],
    });
    await expect(DatabaseService.getOwnRelayMessageIds()).resolves.toEqual([
      'm1',
      'm2',
    ]);
  });

  it('remembers relayed envelopes it has already seen', async () => {
    execute.mockClear();
    execute.mockResolvedValueOnce({ rows: [{ id: 'env-1' }] });
    await expect(DatabaseService.hasSeenRelay('env-1')).resolves.toBe(true);
    execute.mockResolvedValueOnce({ rows: [] });
    await expect(DatabaseService.hasSeenRelay('env-2')).resolves.toBe(false);

    await DatabaseService.markRelaySeen('env-2', 500);
    await DatabaseService.purgeRelaySeen(400);

    const calls = execute.mock.calls;
    expect(calls[2]).toEqual([
      'INSERT OR IGNORE INTO relay_seen (envelopeId, seenAt) VALUES (?, ?);',
      ['env-2', 500],
    ]);
    expect(calls[3]).toEqual([
      'DELETE FROM relay_seen WHERE seenAt < ?;',
      [400],
    ]);
    // Потолок: враждебный телефон рядом не должен раздувать журнал.
    expect(String(calls[4][0])).toContain('ORDER BY seenAt DESC LIMIT ?');
  });

  it('caps stored peer keys but never evicts people we have a chat with', async () => {
    execute.mockClear();

    await DatabaseService.savePeerKey('0xABC', '02ff');

    const [statement, params] = execute.mock.calls[1];
    expect(String(statement)).toContain('DELETE FROM mesh_peers');
    expect(String(statement)).toContain('SELECT lower(peerAddress) FROM chats');
    expect(String(statement)).toContain('ORDER BY seenAt DESC LIMIT ?');
    expect(params).toEqual([5000]);
  });

  it('counts carried envelopes per writing device', async () => {
    execute.mockClear();
    execute.mockResolvedValueOnce({ rows: [{ count: 7 }] });

    await expect(DatabaseService.countRelayFromSource('AA:BB')).resolves.toBe(
      7,
    );

    expect(execute).toHaveBeenCalledWith(
      "SELECT COUNT(*) AS count FROM relay_queue WHERE kind = 'carried' AND source = ?;",
      ['AA:BB'],
    );
  });

  it('adds the source column to older databases', async () => {
    execute.mockClear();
    await DatabaseService.init();
    const statements = execute.mock.calls.map(call => String(call[0]));
    expect(statements.join('\n')).toContain('ADD COLUMN source');
  });

  it('remembers when our key was announced to an address', async () => {
    execute.mockClear();
    execute.mockResolvedValueOnce({ rows: [{ announcedAt: 900 }] });
    await expect(DatabaseService.getKeyAnnouncedAt('0xABC')).resolves.toBe(900);
    execute.mockResolvedValueOnce({ rows: [] });
    await expect(
      DatabaseService.getKeyAnnouncedAt('0xdef'),
    ).resolves.toBeNull();

    await DatabaseService.setKeyAnnouncedAt('0xABC', 1000);

    expect(execute.mock.calls[0][1]).toEqual(['0xabc']);
    expect(execute.mock.calls[2]).toEqual([
      'INSERT OR REPLACE INTO key_announcements (address, announcedAt) VALUES (?, ?);',
      ['0xabc', 1000],
    ]);
  });

  it('switches the database to WAL on init', async () => {
    execute.mockClear();
    await DatabaseService.init();
    const statements = execute.mock.calls.map(call => String(call[0]));
    expect(statements).toContain('PRAGMA journal_mode = WAL;');
    expect(statements).toContain('PRAGMA synchronous = NORMAL;');
  });

  it('creates the tables on init', async () => {
    execute.mockClear();
    await DatabaseService.init();
    const statements = execute.mock.calls
      .map(call => String(call[0]))
      .join('\n');
    expect(statements).toContain('CREATE TABLE IF NOT EXISTS relay_queue');
    expect(statements).toContain('CREATE TABLE IF NOT EXISTS mesh_peers');
    expect(statements).toContain('CREATE TABLE IF NOT EXISTS relay_seen');
    expect(statements).toContain(
      'CREATE TABLE IF NOT EXISTS key_announcements',
    );
    expect(statements).toContain('CREATE TABLE IF NOT EXISTS contacts');
    // Старые базы получают колонку миграцией, а не вместе с CREATE TABLE.
    expect(statements).toContain('ADD COLUMN isPinned');
  });

  it('enqueues with bound parameters and keeps an existing entry', async () => {
    execute.mockClear();
    await DatabaseService.enqueueRelay(entry);
    expect(execute).toHaveBeenCalledWith(
      expect.stringContaining('INSERT OR IGNORE INTO relay_queue'),
      [
        'own-m1',
        'own',
        '0011223344556677',
        '0xabc',
        '{"id":"m1"}',
        null,
        0,
        1000,
        null,
      ],
    );
  });

  it('reads live entries oldest first and maps rows', async () => {
    execute.mockClear();
    execute.mockResolvedValueOnce({
      rows: [{ ...entry, envelope: 'QUJD', recipient: null, kind: 'carried' }],
    });
    const rows = await DatabaseService.getRelayEntries(500, 10);
    expect(execute.mock.calls[0][0]).toContain('ORDER BY createdAt ASC');
    expect(execute.mock.calls[0][1]).toEqual([500, 10]);
    expect(rows).toEqual([
      { ...entry, kind: 'carried', recipient: null, envelope: 'QUJD' },
    ]);
  });

  it('counts, purges, deletes, and stores peer keys by lower-case address', async () => {
    execute.mockClear();
    execute.mockResolvedValueOnce({ rows: [{ count: 3 }] });
    expect(await DatabaseService.countRelay('carried')).toBe(3);
    await DatabaseService.purgeRelay(42);
    await DatabaseService.deleteRelayEntry('x');
    await DatabaseService.savePeerKey('0xABC', '02ff');
    execute.mockResolvedValueOnce({ rows: [{ publicKey: '02ff' }] });
    expect(await DatabaseService.getPeerKey('0xAbC')).toBe('02ff');

    const calls = execute.mock.calls.map(call => call[1]);
    expect(calls[0]).toEqual(['carried']);
    expect(calls[1]).toEqual([42]);
    expect(calls[2]).toEqual(['x']);
    expect(calls[3]).toEqual(['0xabc', '02ff', expect.any(Number)]);
    expect(calls[4]).toEqual([5000]);
    expect(calls[5]).toEqual(['0xabc']);
  });
});

describe('first launch and sign-out', () => {
  const seeded = () =>
    execute.mock.calls.some(call => /COUNT\(\*\)/.test(String(call[0])));

  it('seeds demo data only into a brand-new database', async () => {
    execute.mockClear();
    await DatabaseService.init();
    expect(seeded()).toBe(true);

    execute.mockClear();
    execute.mockResolvedValueOnce({ rows: [{ name: 'chats' }] });
    await DatabaseService.init();
    expect(seeded()).toBe(false);
  });

  it('reset empties every table and keeps an empty Saved Messages, atomically', async () => {
    const tx = {
      execute: jest.fn(async (..._args: unknown[]) => ({ rows: [] })),
    };
    (serviceDb().transaction as jest.Mock).mockImplementationOnce(
      async (run: (tx: unknown) => Promise<void>) => run(tx),
    );

    await DatabaseService.reset();

    expect(tx.execute.mock.calls.map(call => String(call[0]))).toEqual([
      'DELETE FROM messages;',
      'DELETE FROM chats;',
      'DELETE FROM chat_participants;',
      'DELETE FROM contacts;',
      'DELETE FROM relay_queue;',
      'DELETE FROM relay_seen;',
      'DELETE FROM mesh_peers;',
      'DELETE FROM key_announcements;',
      expect.stringContaining('INSERT OR IGNORE INTO chats'),
    ]);
    expect(tx.execute).toHaveBeenLastCalledWith(expect.any(String), [
      'saved-messages',
      'Saved Messages',
      '',
      0,
      0,
    ]);
  });

  it('keeps a failed reset from leaving a half-empty database', async () => {
    (serviceDb().transaction as jest.Mock).mockRejectedValueOnce(
      new Error('disk full'),
    );

    await expect(DatabaseService.reset()).rejects.toThrow('disk full');
    // Вне (откатившейся) транзакции ничего не выполнялось.
    expect(sql().filter(q => /DELETE FROM/.test(q))).toEqual([]);
  });

  it('seeds demo messages with real hour offsets', async () => {
    const tx = {
      execute: jest.fn(async (..._args: unknown[]) => ({ rows: [] })),
    };
    (serviceDb().transaction as jest.Mock).mockImplementationOnce(
      async (run: (tx: unknown) => Promise<void>) => run(tx),
    );
    execute.mockResolvedValueOnce({ rows: [] }); // таблицы chats нет
    execute.mockResolvedValueOnce({ rows: [] }); // (CREATE chats)
    const before = Date.now();

    await DatabaseService.init();

    const chat1 = tx.execute.mock.calls.find(
      call => (call[1] as unknown[])?.[0] === 'chat-1',
    );
    const updatedAt = (chat1?.[1] as number[])[4];
    // «час назад», а не 16 часов назад.
    expect(before - updatedAt).toBeLessThan(61 * 60 * 1000);
    expect(before - updatedAt).toBeGreaterThanOrEqual(59 * 60 * 1000);
  });
});

describe('indexes', () => {
  it('indexes messages by chat and time, and chats by recency', async () => {
    await DatabaseService.init();

    const indexes = sql().filter(q => /CREATE INDEX/.test(q));
    expect(indexes.join('\n')).toContain('ON messages (chatId, timestamp)');
    expect(indexes.join('\n')).toContain('ON chats (updatedAt)');
  });
});

describe('messageExists', () => {
  it('looks a message up by id', async () => {
    execute.mockResolvedValueOnce({ rows: [{ found: 1 }] });
    expect(await DatabaseService.messageExists('m1')).toBe(true);
    expect(execute).toHaveBeenLastCalledWith(
      expect.stringContaining('FROM messages WHERE id = ?'),
      ['m1'],
    );

    execute.mockResolvedValueOnce({ rows: [] });
    expect(await DatabaseService.messageExists('m2')).toBe(false);
  });
});

describe('getMessagesForChatPaginated', () => {
  const row = (id: string, timestamp: number) => ({
    id,
    chatId: 'c1',
    text: id,
    senderId: 'x',
    timestamp,
    status: 'sent',
  });

  it('queries with the chat id, the limit and the offset, newest first', async () => {
    await DatabaseService.getMessagesForChatPaginated('c1', 50, 100);

    const call = execute.mock.calls.find(c =>
      /LIMIT \? OFFSET \?/.test(String(c[0])),
    );
    expect(call?.[0]).toMatch(/ORDER BY timestamp DESC, rowid DESC/);
    expect(call?.[1]).toEqual(['c1', 50, 100]);
  });

  it('returns the page oldest first', async () => {
    // SQLite отдаёт строки от новых к старым.
    execute.mockResolvedValueOnce({
      rows: [row('m3', 3), row('m2', 2), row('m1', 1)],
    });

    const page = await DatabaseService.getMessagesForChatPaginated('c1', 3, 0);

    expect(page.map(message => message.id)).toEqual(['m1', 'm2', 'm3']);
  });

  it.each([
    [0, 0],
    [-5, 0],
    [1.5, 0],
    [50, -1],
    [50, 2.5],
  ])('rejects limit %p / offset %p', async (limit, offset) => {
    await expect(
      DatabaseService.getMessagesForChatPaginated('c1', limit, offset),
    ).rejects.toThrow();
  });
});

describe('reactions and group chats', () => {
  const ALICE = '0x1111111111111111111111111111111111111111';
  const BOB = '0x2222222222222222222222222222222222222222';

  const runTransactions = () => {
    const tx = {
      execute: jest.fn(async (..._args: unknown[]) => ({ rows: [] })),
    };
    (serviceDb().transaction as jest.Mock).mockImplementation(
      async (run: (t: unknown) => Promise<void>) => run(tx),
    );
    return tx;
  };

  afterEach(() => {
    (serviceDb().transaction as jest.Mock).mockReset();
  });

  it('adds reactions, groupId and the chat_participants table on init', async () => {
    await DatabaseService.init();

    const all = sql().join('\n');
    expect(all).toContain('ALTER TABLE messages ADD COLUMN reactions TEXT');
    expect(all).toContain('ALTER TABLE chats ADD COLUMN groupId TEXT');
    expect(all).toMatch(
      /CREATE TABLE IF NOT EXISTS chat_participants \(\s*chatId TEXT NOT NULL,\s*walletAddress TEXT NOT NULL,\s*PRIMARY KEY \(chatId, walletAddress\)/,
    );
  });

  it('stores reactions as JSON, and NULL when there are none', async () => {
    await DatabaseService.setMessageReactions('m1', { me: '❤️' });
    await DatabaseService.setMessageReactions('m2', undefined);

    expect(execute).toHaveBeenCalledWith(
      'UPDATE messages SET reactions = ? WHERE id = ?;',
      ['{"me":"❤️"}', 'm1'],
    );
    expect(execute).toHaveBeenCalledWith(
      'UPDATE messages SET reactions = ? WHERE id = ?;',
      [null, 'm2'],
    );
  });

  it('reads reactions back with the message, validated', async () => {
    execute.mockResolvedValueOnce({
      rows: [
        {
          id: 'm1',
          chatId: 'c1',
          text: 'hi',
          senderId: 'me',
          timestamp: 1,
          status: 'sent',
          reactions: JSON.stringify({ me: '🔥', bogus: '🔥', [ALICE]: 'x' }),
        },
      ],
    });

    const [message] = await DatabaseService.getMessagesForChatPaginated(
      'c1',
      50,
      0,
    );

    expect(message.reactions).toEqual({ me: '🔥' });
    expect(String(execute.mock.calls[0][0])).toContain('reactions');
  });

  it('finds the chat and reactions of a message not in memory', async () => {
    execute.mockResolvedValueOnce({
      rows: [{ chatId: 'c1', reactions: '{"me":"👍"}' }],
    });
    expect(await DatabaseService.getMessageReactions('old')).toEqual({
      chatId: 'c1',
      reactions: { me: '👍' },
    });

    execute.mockResolvedValueOnce({ rows: [] });
    expect(await DatabaseService.getMessageReactions('missing')).toBeNull();
  });

  it('creates a group chat and its members in one transaction', async () => {
    const tx = runTransactions();

    await DatabaseService.createChat({
      id: 'g1',
      name: 'Поход',
      lastMessage: '',
      unreadCount: 0,
      groupId: 'group-xyz',
      participants: [ALICE, BOB],
    });

    const calls = tx.execute.mock.calls as unknown as [string, unknown[]][];
    expect(calls[0][0]).toContain('groupId');
    expect(calls[0][1]).toEqual(
      expect.arrayContaining(['g1', 'Поход', 'group-xyz']),
    );
    expect(calls.slice(1).map(call => call[1])).toEqual([
      ['g1', ALICE],
      ['g1', BOB],
    ]);
    expect(String(calls[1][0])).toContain(
      'INSERT OR IGNORE INTO chat_participants (chatId, walletAddress)',
    );
  });

  it('replaces a group name and its members together', async () => {
    const tx = runTransactions();

    await DatabaseService.updateGroupChat('g1', 'Новое', [BOB]);

    expect(tx.execute.mock.calls.map(call => call[1])).toEqual([
      ['Новое', 'g1'],
      ['g1'],
      ['g1', BOB],
    ]);
  });

  it('loads groups with their members in one extra query', async () => {
    execute
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'g1',
            name: 'Поход',
            lastMessage: '',
            unreadCount: 0,
            groupId: 'group-xyz',
          },
          { id: 'c1', name: 'Alice', lastMessage: '', peerAddress: ALICE },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          { chatId: 'g1', walletAddress: ALICE },
          { chatId: 'g1', walletAddress: BOB },
        ],
      });

    const chats = await DatabaseService.getAllChats();

    expect(chats[0]).toMatchObject({
      id: 'g1',
      groupId: 'group-xyz',
      participants: [ALICE, BOB],
    });
    expect(chats[1].groupId).toBeUndefined();
    expect(chats[1].participants).toBeUndefined();
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('reads the pinned flag of a chat as a boolean', async () => {
    execute
      .mockResolvedValueOnce({
        rows: [
          { id: 'c1', name: 'A', lastMessage: '', isPinned: 1 },
          { id: 'c2', name: 'B', lastMessage: '', isPinned: 0 },
        ],
      })
      .mockResolvedValueOnce({ rows: [] });

    const chats = await DatabaseService.getAllChats();

    expect(chats.map(chat => chat.isPinned)).toEqual([true, false]);
  });

  it('stores the pinned flag as 0/1', async () => {
    await DatabaseService.setChatPinned('c1', true);
    await DatabaseService.setChatPinned('c1', false);

    expect(execute.mock.calls[0][0]).toContain('SET isPinned = ?');
    expect(execute.mock.calls[0][1]).toEqual([1, 'c1']);
    expect(execute.mock.calls[1][1]).toEqual([0, 'c1']);
  });

  it('saves a contact and renames its direct chat in one transaction', async () => {
    const tx = { execute: jest.fn(async () => ({ rows: [] })) };
    serviceDb().transaction.mockImplementation(
      async (work: (tx: unknown) => Promise<void>) => work(tx),
    );

    await DatabaseService.saveContact(BOB, 'Боб');

    const key = BOB.toLowerCase();
    const calls = tx.execute.mock.calls as unknown as [string, unknown[]][];
    expect(calls[0][0]).toContain('INSERT OR REPLACE INTO contacts');
    expect(calls[0][1]).toEqual([key, 'Боб']);
    // Группа с таким же именем не должна переименоваться.
    expect(calls[1][0]).toContain('groupId IS NULL');
    expect(calls[1][1]).toEqual(['Боб', key]);
  });

  it('deletes a contact and restores the chat name in one transaction', async () => {
    const tx = { execute: jest.fn(async () => ({ rows: [] })) };
    serviceDb().transaction.mockImplementation(
      async (work: (tx: unknown) => Promise<void>) => work(tx),
    );

    await DatabaseService.deleteContact(BOB, '0x2222…2222');

    const key = BOB.toLowerCase();
    const calls = tx.execute.mock.calls as unknown as [string, unknown[]][];
    expect(calls[0][0]).toContain('DELETE FROM contacts');
    expect(calls[0][1]).toEqual([key]);
    expect(calls[1][0]).toContain('groupId IS NULL');
    expect(calls[1][1]).toEqual(['0x2222…2222', key]);
    // Чат и сообщения остаются.
    expect(calls).toHaveLength(2);
  });

  it('reads the time of the last message from updatedAt', async () => {
    execute
      .mockResolvedValueOnce({
        rows: [{ id: 'c1', name: 'A', lastMessage: '', updatedAt: 1234 }],
      })
      .mockResolvedValueOnce({ rows: [] });

    const [chat] = await DatabaseService.getAllChats();

    expect(chat.lastMessageAt).toBe(1234);
  });

  it('stores the given time of a new chat', async () => {
    await DatabaseService.createChat({
      id: 'c9',
      name: 'Bob',
      lastMessage: '',
      unreadCount: 0,
      lastMessageAt: 777,
      peerAddress: BOB,
    });

    expect(execute.mock.calls[0][1]).toContain(777);
  });

  it('lets the first message set the chat time, later ones only raise it', async () => {
    const tx = { execute: jest.fn(async () => ({ rows: [] })) };
    serviceDb().transaction.mockImplementation(
      async (work: (tx: unknown) => Promise<void>) => work(tx),
    );

    await DatabaseService.insertMessage({
      id: 'm1',
      chatId: 'c1',
      text: 'hi',
      senderId: 'me',
      timestamp: 5,
    });

    const calls = tx.execute.mock.calls as unknown as [string, unknown[]][];
    expect(calls[1][0]).toContain(
      "CASE WHEN COALESCE(lastMessage, '') = '' THEN ? ELSE MAX(updatedAt, ?) END",
    );
    expect(calls[1][1]).toEqual(['hi', 5, 5, 'c1']);
  });

  it('reads the address book as address -> nickname', async () => {
    execute.mockResolvedValueOnce({
      rows: [{ walletAddress: '0xabc', nickname: 'Боб' }],
    });

    await expect(DatabaseService.getContacts()).resolves.toEqual({
      '0xabc': 'Боб',
    });
  });

  it('a 1:1 chat is still a single INSERT without a transaction', async () => {
    await DatabaseService.createChat({
      id: 'c9',
      name: 'Bob',
      lastMessage: '',
      unreadCount: 0,
      peerAddress: BOB,
    });

    expect(serviceDb().transaction).not.toHaveBeenCalled();
    expect(execute.mock.calls[0][1]).toEqual(
      expect.arrayContaining(['c9', BOB]),
    );
  });
});
