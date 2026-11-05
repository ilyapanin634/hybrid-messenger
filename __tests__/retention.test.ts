// Автоудаление сообщений: настройка, очистка SQLite, запуск при старте и
// защита от возврата удалённого через догон XMTP.
import { open } from '@op-engineering/op-sqlite';
import NetInfo from '@react-native-community/netinfo';
import * as AsyncStorageMock from '@react-native-async-storage/async-storage';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { DatabaseService } from '../src/services/DatabaseService';
import * as MediaService from '../src/services/MediaService';
import * as XMTPService from '../src/services/XMTPService';
import {
  RETENTION_OPTIONS,
  getRetentionDays,
  loadRetentionDays,
  retentionCutoff,
  runRetentionCleanup,
  saveMediaRetentionDays,
  saveRetentionDays,
} from '../src/services/RetentionService';
import { useChatStore } from '../src/store/useChatStore';
import {
  receiveXMTPMessage,
  startReceivingXMTP,
  stopReceivingXMTP,
} from '../src/MessengerService';

jest.mock('../src/services/XMTPService', () => ({
  initializeXMTP: jest.fn(async () => ({ client: {}, address: '0x9' })),
  listenForMessages: jest.fn(async () => () => {}),
  sendMessage: jest.fn(),
  syncHistory: jest.fn(),
  MAX_INLINE_ATTACHMENT_BYTES: 700 * 1024,
}));

jest.mock('../src/services/MeshService', () => ({
  start: jest.fn(),
  stop: jest.fn(async () => {}),
  sendMessage: jest.fn(),
  forgetQueuedMessage: jest.fn(async () => {}),
}));

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;
const PEER = '0x1111111111111111111111111111111111111111';

// Соединение, которое открыл сервис (мок выдаёт новое на каждый open()).
// Запоминаем до тестов: clearAllMocks стирает историю вызовов open().
let db: { transaction: jest.Mock };
const serviceDb = () => db;

beforeAll(async () => {
  await new Promise(resolve => setImmediate(resolve));
  const { results } = (open as jest.Mock).mock;
  db = results[results.length - 1].value;
});

beforeEach(async () => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
  (AsyncStorageMock as unknown as { __resetStore: () => void }).__resetStore();
  await saveRetentionDays(null);
});

describe('the setting', () => {
  it('offers 7 days, 30 days and never', () => {
    expect(RETENTION_OPTIONS.map(option => option.label)).toEqual([
      '7 дней',
      '30 дней',
      'Никогда',
    ]);
  });

  it('is saved in AsyncStorage and read back', async () => {
    await saveRetentionDays(30);
    expect(AsyncStorage.setItem).toHaveBeenCalledWith(
      'privacy:retentionDays',
      '30',
    );
    expect(await loadRetentionDays()).toBe(30);

    await saveRetentionDays(null);
    expect(AsyncStorage.removeItem).toHaveBeenCalledWith(
      'privacy:retentionDays',
    );
    expect(await loadRetentionDays()).toBeNull();
  });

  it('anything odd in storage, or a read error, means "never"', async () => {
    await AsyncStorage.setItem('privacy:retentionDays', '9999');
    expect(await loadRetentionDays()).toBeNull();

    (AsyncStorage.getItem as jest.Mock).mockRejectedValueOnce(new Error('io'));
    expect(await loadRetentionDays()).toBeNull();
  });

  it('refuses unknown periods', async () => {
    await expect(saveRetentionDays(1 as never)).rejects.toThrow();
    expect(getRetentionDays()).toBeNull();
  });

  it('the cutoff is now minus the period, 0 when off', async () => {
    expect(retentionCutoff(NOW)).toBe(0);
    await saveRetentionDays(7);
    expect(retentionCutoff(NOW)).toBe(NOW - 7 * DAY);
  });
});

describe('runRetentionCleanup', () => {
  it('does nothing when set to never', async () => {
    const remove = jest.spyOn(DatabaseService, 'deleteMessagesOlderThan');

    expect(await runRetentionCleanup(NOW)).toBe(0);
    expect(remove).not.toHaveBeenCalled();
  });

  it('deletes messages older than the period, then their files', async () => {
    await saveRetentionDays(30);
    const remove = jest
      .spyOn(DatabaseService, 'deleteMessagesOlderThan')
      .mockResolvedValue({
        deleted: 3,
        mediaUrls: ['file:///data/documents/media/1-a.jpg'],
      });
    const deleteFile = jest
      .spyOn(MediaService, 'deleteMedia')
      .mockResolvedValue();

    expect(await runRetentionCleanup(NOW)).toBe(3);
    expect(remove).toHaveBeenCalledWith(NOW - 30 * DAY);
    expect(deleteFile).toHaveBeenCalledWith(
      'file:///data/documents/media/1-a.jpg',
    );
  });

  it('reads the saved setting (a fresh start)', async () => {
    await AsyncStorage.setItem('privacy:retentionDays', '7');
    const remove = jest
      .spyOn(DatabaseService, 'deleteMessagesOlderThan')
      .mockResolvedValue({ deleted: 0, mediaUrls: [] });

    await runRetentionCleanup(NOW);

    expect(remove).toHaveBeenCalledWith(NOW - 7 * DAY);
  });

  it('a file that cannot be deleted does not fail the cleanup', async () => {
    await saveRetentionDays(7);
    jest
      .spyOn(DatabaseService, 'deleteMessagesOlderThan')
      .mockResolvedValue({ deleted: 1, mediaUrls: ['file:///x'] });
    jest.spyOn(MediaService, 'deleteMedia').mockRejectedValue(new Error('io'));

    await expect(runRetentionCleanup(NOW)).resolves.toBe(1);
  });
});

describe('DatabaseService.deleteMessagesOlderThan', () => {
  const runTransaction = (rows: Record<string, unknown[]>) => {
    const tx = {
      execute: jest.fn(async (sql: string, _params?: unknown[]) => {
        if (sql.startsWith('SELECT DISTINCT chatId')) {
          return { rows: rows.chats ?? [] };
        }
        if (sql.startsWith('SELECT mediaUrl')) {
          return { rows: rows.media ?? [] };
        }
        if (sql.startsWith('SELECT text')) {
          return { rows: rows.latest ?? [] };
        }
        if (sql.startsWith('DELETE FROM messages')) {
          return { rows: [], rowsAffected: rows.deleted?.length ?? 0 };
        }
        return { rows: [] };
      }),
    };
    (serviceDb().transaction as jest.Mock).mockImplementationOnce(
      async (run: (t: unknown) => Promise<void>) => run(tx),
    );
    return tx;
  };

  it('deletes old messages, their relay entries and fixes the previews, in one transaction', async () => {
    const tx = runTransaction({
      chats: [{ chatId: 'c1' }, { chatId: 'c2' }],
      media: [{ mediaUrl: 'file:///m/1.jpg' }],
      latest: [{ text: '', mediaKind: 'image', mediaName: 'b.jpg' }],
      deleted: [1, 2, 3],
    });
    const cutoff = NOW - 7 * DAY;

    const result = await DatabaseService.deleteMessagesOlderThan(cutoff);

    expect(result).toEqual({ deleted: 3, mediaUrls: ['file:///m/1.jpg'] });
    const calls = tx.execute.mock.calls.map(([sql, params]) => [
      String(sql),
      params,
    ]);
    expect(calls).toContainEqual([
      'DELETE FROM messages WHERE timestamp < ? AND chatId != ?;',
      [cutoff, 'saved-messages'],
    ]);
    expect(
      calls.some(
        ([sql, params]) =>
          String(sql).startsWith('DELETE FROM relay_queue') &&
          String(sql).includes("'own-' || id") &&
          (params as unknown[])[0] === cutoff,
      ),
    ).toBe(true);
    // The preview of each touched chat becomes its new latest message.
    expect(calls).toContainEqual([
      'UPDATE chats SET lastMessage = ? WHERE id = ?;',
      ['Фото', 'c1'],
    ]);
    expect(calls).toContainEqual([
      'UPDATE chats SET lastMessage = ? WHERE id = ?;',
      ['Фото', 'c2'],
    ]);
  });

  it('an emptied chat gets an empty preview', async () => {
    const tx = runTransaction({
      chats: [{ chatId: 'c1' }],
      latest: [],
      deleted: [1],
    });

    await DatabaseService.deleteMessagesOlderThan(NOW);

    expect(tx.execute).toHaveBeenCalledWith(
      'UPDATE chats SET lastMessage = ? WHERE id = ?;',
      ['', 'c1'],
    );
  });

  it('nothing old: no deletes at all', async () => {
    const tx = runTransaction({ chats: [] });

    expect(await DatabaseService.deleteMessagesOlderThan(NOW)).toEqual({
      deleted: 0,
      mediaUrls: [],
    });
    expect(
      tx.execute.mock.calls.some(([sql]) => String(sql).startsWith('DELETE')),
    ).toBe(false);
  });

  it('refuses a missing or nonsense cutoff', async () => {
    await expect(DatabaseService.deleteMessagesOlderThan(0)).rejects.toThrow();
    await expect(
      DatabaseService.deleteMessagesOlderThan(Number.NaN),
    ).rejects.toThrow();
  });
});

describe('at app start', () => {
  it('hydrate cleans up before loading messages into memory', async () => {
    await saveRetentionDays(7);
    const order: string[] = [];
    jest.spyOn(DatabaseService, 'init').mockResolvedValue();
    jest
      .spyOn(DatabaseService, 'deleteMessagesOlderThan')
      .mockImplementation(async () => {
        order.push('cleanup');
        return { deleted: 0, mediaUrls: [] };
      });
    jest.spyOn(DatabaseService, 'getAllChats').mockImplementation(async () => {
      order.push('load');
      return [];
    });

    await useChatStore.getState().hydrate();

    expect(order).toEqual(['cleanup', 'load']);
  });

  it('hydrate removes expired files before loading, even if the text cleanup failed', async () => {
    await saveRetentionDays(7);
    await saveMediaRetentionDays(30);
    const order: string[] = [];
    jest.spyOn(DatabaseService, 'init').mockResolvedValue();
    jest
      .spyOn(DatabaseService, 'deleteMessagesOlderThan')
      .mockRejectedValue(new Error('disk'));
    jest
      .spyOn(DatabaseService, 'detachMediaOlderThan')
      .mockImplementation(async () => {
        order.push('media');
        return { ids: [], mediaUrls: [] };
      });
    jest.spyOn(DatabaseService, 'getAllChats').mockImplementation(async () => {
      order.push('load');
      return [];
    });

    await useChatStore.getState().hydrate();

    expect(order).toEqual(['media', 'load']);
    await saveMediaRetentionDays(null);
  });

  it('a failed cleanup does not stop the app from loading', async () => {
    await saveRetentionDays(7);
    jest.spyOn(DatabaseService, 'init').mockResolvedValue();
    jest
      .spyOn(DatabaseService, 'deleteMessagesOlderThan')
      .mockRejectedValue(new Error('disk'));
    jest
      .spyOn(DatabaseService, 'getAllChats')
      .mockResolvedValue([
        { id: 'c1', name: 'A', lastMessage: '', unreadCount: 0 },
      ]);
    jest
      .spyOn(DatabaseService, 'getMessagesForChatPaginated')
      .mockResolvedValue([]);

    await useChatStore.getState().hydrate();

    expect(useChatStore.getState().chats.map(chat => chat.id)).toEqual(['c1']);
  });
});

describe('deleted messages do not come back over XMTP', () => {
  beforeEach(() => {
    useChatStore.setState({
      chats: [
        {
          id: 'c1',
          name: 'Alice',
          lastMessage: '',
          unreadCount: 0,
          peerAddress: PEER,
        },
      ],
      messages: { c1: [] },
    });
    jest.spyOn(DatabaseService, 'insertMessage').mockResolvedValue();
    jest.spyOn(DatabaseService, 'messageExists').mockResolvedValue(false);
  });

  it('an incoming message older than the period is not stored', async () => {
    await saveRetentionDays(7);
    const now = Date.now();

    await receiveXMTPMessage({
      id: 'old',
      from: PEER,
      sentAt: now - 8 * DAY,
      text: 'старое',
    });
    await receiveXMTPMessage({
      id: 'new',
      from: PEER,
      sentAt: now - 1 * DAY,
      text: 'свежее',
    });

    expect(useChatStore.getState().messages.c1.map(m => m.text)).toEqual([
      'свежее',
    ]);
  });

  it('with "never" old messages are stored as before', async () => {
    await receiveXMTPMessage({
      id: 'old',
      from: PEER,
      sentAt: Date.now() - 400 * DAY,
      text: 'очень старое',
    });

    expect(useChatStore.getState().messages.c1).toHaveLength(1);
  });

  it('catch-up starts no earlier than the retention cutoff', async () => {
    (NetInfo.fetch as jest.Mock).mockResolvedValue({
      isConnected: true,
      isInternetReachable: true,
    });
    await saveRetentionDays(30);
    const before = Date.now();

    await startReceivingXMTP();
    stopReceivingXMTP();

    const since = (XMTPService.listenForMessages as jest.Mock).mock
      .calls[0][2] as number;
    expect(since).toBeGreaterThanOrEqual(before - 30 * DAY);
    expect(since).toBeLessThanOrEqual(Date.now() - 30 * DAY + 1000);
  });
});
