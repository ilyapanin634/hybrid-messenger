// Этап 1 «Данные и хранилище»: срок хранения медиа, очистка кэша, Избранное,
// счётчики трафика, раздел настроек, видео и заглушка «Файл удален».
import React from 'react';
import { Alert } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import * as Video from 'react-native-video';
import * as FileSystem from 'expo-file-system/legacy';
import * as AsyncStorageMock from '@react-native-async-storage/async-storage';
import { DatabaseService } from '../src/services/DatabaseService';
import {
  clearMediaCache,
  loadMediaRetentionDays,
  mediaRetentionCutoff,
  runMediaRetentionCleanup,
  saveMediaRetentionDays,
} from '../src/services/RetentionService';
import { MEDIA_DIR } from '../src/services/MediaService';
import {
  recordReceived,
  recordSent,
  resetTraffic,
  useTraffic,
  utf8Bytes,
} from '../src/services/TrafficService';
import { useChatStore, type Message } from '../src/store/useChatStore';
import { previewText } from '../src/store/messagePreview';
import { SAVED_CHAT_ID } from '../src/store/savedMessages';
import MediaContent from '../src/components/chat/MediaContent';
import DataStorageSection from '../src/components/settings/DataStorageSection';

const mockStopPlayback = jest.fn(async () => {});
jest.mock('../src/services/VoicePlayer', () => ({
  ...jest.requireActual('../src/services/VoicePlayer'),
  stopPlayback: () => mockStopPlayback(),
}));

const fs = FileSystem as unknown as {
  files: Map<string, { size: number; base64: string }>;
};
const storage = AsyncStorageMock as unknown as { __resetStore: () => void };

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

const byTestId = (root: ReactTestRenderer.ReactTestInstance, id: string) =>
  root.findAll(
    node => node.props.testID === id && typeof node.type === 'string',
  );

const textOf = (renderer: ReactTestRenderer.ReactTestRenderer) =>
  JSON.stringify(renderer.toJSON());

const flush = async () => {
  await act(async () => {
    await new Promise<void>(resolve => setImmediate(resolve));
  });
};

const renderMedia = async (message: Partial<Message>) => {
  let renderer!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <MediaContent
        isMine={false}
        message={
          {
            id: 'm1',
            chatId: 'c1',
            text: '',
            senderId: '0xabc',
            timestamp: NOW,
            status: 'sent',
            ...message,
          } as Message
        }
      />,
    );
  });
  return renderer;
};

const renderSection = async () => {
  let renderer!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = ReactTestRenderer.create(<DataStorageSection />);
  });
  await flush();
  return renderer;
};

const USAGE = {
  media: {
    image: { count: 2, bytes: 2048 },
    video: { count: 1, bytes: 5 * 1024 * 1024 },
    audio: { count: 0, bytes: 0 },
    file: { count: 0, bytes: 0 },
  },
  databaseBytes: 4096,
};

beforeEach(() => {
  jest.restoreAllMocks();
  storage.__resetStore();
  fs.files.clear();
  mockStopPlayback.mockClear();
  act(() => resetTraffic());
});

describe('media retention setting', () => {
  it('is stored apart from the text setting and defaults to never', async () => {
    expect(await loadMediaRetentionDays()).toBeNull();
    expect(mediaRetentionCutoff(NOW)).toBe(0);

    await saveMediaRetentionDays(7);

    expect(await loadMediaRetentionDays()).toBe(7);
    expect(mediaRetentionCutoff(NOW)).toBe(NOW - 7 * DAY);
  });

  it('rejects an unknown period', async () => {
    await expect(saveMediaRetentionDays(3 as never)).rejects.toThrow();
  });

  it('does nothing while set to never', async () => {
    const detach = jest.spyOn(DatabaseService, 'detachMediaOlderThan');

    expect(await runMediaRetentionCleanup(NOW)).toEqual([]);

    expect(detach).not.toHaveBeenCalled();
  });

  it('removes expired files, and the database goes first', async () => {
    const uri = `${MEDIA_DIR}old.mp4`;
    fs.files.set(uri, { size: 10, base64: '' });
    await saveMediaRetentionDays(30);
    const detach = jest
      .spyOn(DatabaseService, 'detachMediaOlderThan')
      .mockImplementation(async () => {
        // Файл ещё на месте: иначе сбой оставил бы ссылку на пустоту.
        expect(fs.files.has(uri)).toBe(true);
        return { ids: ['m1'], mediaUrls: [uri] };
      });

    expect(await runMediaRetentionCleanup(NOW)).toEqual(['m1']);

    expect(detach).toHaveBeenCalledWith(NOW - 30 * DAY);
    expect(fs.files.has(uri)).toBe(false);
  });

  it('keeps going when one file cannot be deleted', async () => {
    await saveMediaRetentionDays(7);
    jest.spyOn(DatabaseService, 'detachMediaOlderThan').mockResolvedValue({
      ids: ['a', 'b'],
      mediaUrls: [`${MEDIA_DIR}a`, `${MEDIA_DIR}b`],
    });
    (FileSystem.deleteAsync as jest.Mock).mockRejectedValueOnce(new Error('x'));

    await expect(runMediaRetentionCleanup(NOW)).resolves.toEqual(['a', 'b']);
  });

  it('clearMediaCache removes every eligible file regardless of the period', async () => {
    const detach = jest
      .spyOn(DatabaseService, 'detachMediaOlderThan')
      .mockResolvedValue({ ids: ['m1'], mediaUrls: [] });

    expect(await clearMediaCache()).toEqual(['m1']);

    expect(detach).toHaveBeenCalledWith(Number.MAX_SAFE_INTEGER);
  });
});

describe('store.forgetMediaFiles', () => {
  it('drops only the file link and leaves other chats untouched', () => {
    const kept = [{ id: 'other', mediaUrl: 'file:///x' }];
    useChatStore.setState({
      messages: {
        c1: [
          {
            id: 'm1',
            text: 'подпись',
            mediaUrl: 'file:///a',
            mediaKind: 'image',
            mediaName: 'a.jpg',
          },
        ],
        c2: kept,
      } as never,
    });

    useChatStore.getState().forgetMediaFiles(['m1']);

    const { messages } = useChatStore.getState();
    expect(messages.c1[0]).toMatchObject({
      text: 'подпись',
      mediaKind: 'image',
      mediaName: 'a.jpg',
    });
    expect(messages.c1[0].mediaUrl).toBeUndefined();
    // Та же ссылка: React.memo строк не должен перерисовывать чужой чат.
    expect(messages.c2).toBe(kept);
  });
});

describe('preview of a removed file', () => {
  it('still names the attachment in the chat list', () => {
    expect(previewText({ text: '', mediaKind: 'video' })).toBe('Видео');
  });
});

describe('traffic counters', () => {
  it('adds up what was sent and received', () => {
    recordSent(100);
    recordSent(50);
    recordReceived(7);

    expect(useTraffic.getState()).toMatchObject({
      sentBytes: 150,
      receivedBytes: 7,
    });
  });

  it('ignores nonsense sizes', () => {
    recordSent(-5);
    recordReceived(Number.NaN);

    expect(useTraffic.getState()).toMatchObject({
      sentBytes: 0,
      receivedBytes: 0,
    });
  });

  it('counts text in UTF-8 bytes, not characters', () => {
    expect(utf8Bytes('abc')).toBe(3);
    expect(utf8Bytes('Привет')).toBe(12);
  });
});

describe('«Файл удален» placeholder', () => {
  it.each(['image', 'video', 'audio', 'file'] as const)(
    'replaces a %s whose file is gone',
    async mediaKind => {
      const renderer = await renderMedia({ mediaKind, mediaName: 'a.bin' });

      expect(byTestId(renderer.root, 'media-removed')).toHaveLength(1);
      expect(textOf(renderer)).toContain('Файл удален');
    },
  );

  it('appears when the thumbnail cannot load and the file really is gone', async () => {
    const renderer = await renderMedia({
      mediaKind: 'image',
      mediaUrl: `${MEDIA_DIR}gone.jpg`,
    });

    await act(async () => {
      byTestId(renderer.root, 'media-image')[0].props.onError();
    });
    await flush();

    expect(byTestId(renderer.root, 'media-removed')).toHaveLength(1);
  });

  it('keeps the thumbnail after a load error if the file exists', async () => {
    const uri = `${MEDIA_DIR}here.jpg`;
    fs.files.set(uri, { size: 3, base64: '' });
    const renderer = await renderMedia({ mediaKind: 'image', mediaUrl: uri });

    await act(async () => {
      byTestId(renderer.root, 'media-image')[0].props.onError();
    });
    await flush();

    expect(byTestId(renderer.root, 'media-removed')).toHaveLength(0);
  });
});

describe('VideoMessage', () => {
  const uri = `${MEDIA_DIR}clip.mp4`;
  const open = async () => {
    const renderer = await renderMedia({
      mediaKind: 'video',
      mediaUrl: uri,
      mediaName: 'clip.mp4',
      mediaSize: 2048,
    });
    await act(async () => {
      byTestId(renderer.root, 'video-card')[0].props.onClick();
    });
    return renderer;
  };
  const player = (renderer: ReactTestRenderer.ReactTestRenderer) =>
    byTestId(renderer.root, 'video-player')[0];

  it('shows a card without loading the video into the list', async () => {
    const renderer = await renderMedia({
      mediaKind: 'video',
      mediaUrl: uri,
      mediaName: 'clip.mp4',
      mediaSize: 2048,
    });

    expect(textOf(renderer)).toContain('clip.mp4');
    expect(textOf(renderer)).toContain('2.0 KB');
    expect(byTestId(renderer.root, 'video-player')).toHaveLength(0);
  });

  it('opens a playing fullscreen player and stops any voice message', async () => {
    const renderer = await open();

    expect(player(renderer).props.source).toEqual({ uri });
    expect(player(renderer).props.paused).toBe(false);
    expect(mockStopPlayback).toHaveBeenCalled();
  });

  it('toggles between play and pause', async () => {
    const renderer = await open();

    await act(async () => {
      byTestId(renderer.root, 'video-toggle')[0].props.onClick();
    });
    expect(player(renderer).props.paused).toBe(true);

    await act(async () => {
      byTestId(renderer.root, 'video-toggle')[0].props.onClick();
    });
    expect(player(renderer).props.paused).toBe(false);
  });

  it('rewinds and pauses when the video ends', async () => {
    const renderer = await open();

    await act(async () => {
      player(renderer).props.onEnd();
    });

    expect(
      (Video as unknown as { mockSeek: jest.Mock }).mockSeek,
    ).toHaveBeenCalledWith(0);
    expect(player(renderer).props.paused).toBe(true);
  });

  it('releases the player on close', async () => {
    const renderer = await open();

    await act(async () => {
      byTestId(renderer.root, 'video-close')[0].props.onClick();
    });

    expect(byTestId(renderer.root, 'video-player')).toHaveLength(0);
  });

  it('shows the placeholder when the video file is gone', async () => {
    const renderer = await open();

    await act(async () => {
      player(renderer).props.onError({ error: {} });
    });
    await flush();

    expect(byTestId(renderer.root, 'media-removed')).toHaveLength(1);
  });

  it('says so when the file exists but cannot be played', async () => {
    fs.files.set(uri, { size: 3, base64: '' });
    const renderer = await open();

    await act(async () => {
      player(renderer).props.onError({ error: {} });
    });
    await flush();

    expect(textOf(renderer)).toContain('Не удалось воспроизвести видео');
    expect(byTestId(renderer.root, 'media-removed')).toHaveLength(0);
  });
});

describe('DataStorageSection', () => {
  const pressedButton = (spy: jest.SpyInstance, label: string) =>
    spy.mock.calls[0][2].find((b: { text: string }) => b.text === label);

  it('shows sizes by kind, the database and the session traffic', async () => {
    jest.spyOn(DatabaseService, 'getStorageUsage').mockResolvedValue(USAGE);
    recordSent(2048);

    const renderer = await renderSection();
    const text = textOf(renderer);

    expect(text).toContain('Данные и хранилище');
    expect(text).toContain('2.0 KB');
    expect(text).toContain('5.0 MB');
    expect(text).toContain('4.0 KB');
    expect(byTestId(renderer.root, 'traffic-sent')).toHaveLength(1);
    expect(byTestId(renderer.root, 'traffic-received')).toHaveLength(1);
  });

  it('survives a failed size query', async () => {
    jest
      .spyOn(DatabaseService, 'getStorageUsage')
      .mockRejectedValue(new Error('x'));

    const renderer = await renderSection();

    expect(textOf(renderer)).toContain('Не удалось посчитать');
  });

  it('clears the cache only after confirmation and refreshes the sizes', async () => {
    const usage = jest
      .spyOn(DatabaseService, 'getStorageUsage')
      .mockResolvedValue(USAGE);
    const detach = jest
      .spyOn(DatabaseService, 'detachMediaOlderThan')
      .mockResolvedValue({ ids: ['m1'], mediaUrls: [] });
    const forget = jest.fn();
    useChatStore.setState({ forgetMediaFiles: forget });
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const renderer = await renderSection();

    await act(async () => {
      byTestId(renderer.root, 'clear-media-button')[0].props.onClick();
    });
    expect(detach).not.toHaveBeenCalled();
    expect(alert.mock.calls[0][1]).toContain('Избранное');

    await act(async () => {
      await pressedButton(alert, 'Очистить').onPress();
    });
    await flush();

    expect(detach).toHaveBeenCalledTimes(1);
    expect(mockStopPlayback).toHaveBeenCalled();
    expect(forget).toHaveBeenCalledWith(['m1']);
    expect(usage).toHaveBeenCalledTimes(2);
  });

  it('runs one clean-up on a double tap', async () => {
    jest.spyOn(DatabaseService, 'getStorageUsage').mockResolvedValue(USAGE);
    const detach = jest
      .spyOn(DatabaseService, 'detachMediaOlderThan')
      .mockResolvedValue({ ids: [], mediaUrls: [] });
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const renderer = await renderSection();
    await act(async () => {
      byTestId(renderer.root, 'clear-media-button')[0].props.onClick();
    });

    await act(async () => {
      pressedButton(alert, 'Очистить').onPress();
      pressedButton(alert, 'Очистить').onPress();
    });
    await flush();

    expect(detach).toHaveBeenCalledTimes(1);
  });

  it('reports a failed clean-up with a general phrase', async () => {
    jest.spyOn(DatabaseService, 'getStorageUsage').mockResolvedValue(USAGE);
    jest
      .spyOn(DatabaseService, 'detachMediaOlderThan')
      .mockRejectedValue(new Error('/secret/path'));
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const renderer = await renderSection();
    await act(async () => {
      byTestId(renderer.root, 'clear-media-button')[0].props.onClick();
    });

    await act(async () => {
      await pressedButton(alert, 'Очистить').onPress();
    });
    await flush();

    expect(JSON.stringify(alert.mock.calls)).not.toContain('/secret/path');
    expect(alert).toHaveBeenCalledTimes(2);
  });

  it('asks before applying a media period, then cleans up', async () => {
    jest.spyOn(DatabaseService, 'getStorageUsage').mockResolvedValue(USAGE);
    const detach = jest
      .spyOn(DatabaseService, 'detachMediaOlderThan')
      .mockResolvedValue({ ids: ['m9'], mediaUrls: [] });
    const forget = jest.fn();
    useChatStore.setState({ forgetMediaFiles: forget });
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const renderer = await renderSection();

    await act(async () => {
      byTestId(renderer.root, 'media-retention-7')[0].props.onClick();
    });
    expect(detach).not.toHaveBeenCalled();

    await act(async () => {
      await pressedButton(alert, 'Включить').onPress();
    });
    await flush();

    expect(await loadMediaRetentionDays()).toBe(7);
    expect(detach).toHaveBeenCalledTimes(1);
    expect(forget).toHaveBeenCalledWith(['m9']);
  });

  it('saves «never» without asking', async () => {
    jest.spyOn(DatabaseService, 'getStorageUsage').mockResolvedValue(USAGE);
    await saveMediaRetentionDays(30);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const renderer = await renderSection();

    await act(async () => {
      byTestId(renderer.root, 'media-retention-never')[0].props.onClick();
    });
    await flush();

    expect(alert).not.toHaveBeenCalled();
    expect(await loadMediaRetentionDays()).toBeNull();
  });
});

describe('DatabaseService media queries', () => {
  // Соединение op-sqlite запоминаем сразу: clearAllMocks стирает open().
  const opSqlite = require('@op-engineering/op-sqlite');
  const connection = () =>
    opSqlite.open.mock.results[opSqlite.open.mock.results.length - 1].value;

  it('never detaches Saved Messages or unsent messages', async () => {
    await DatabaseService.init().catch(() => {});
    const tx = {
      execute: jest.fn(async (sql: string) =>
        sql.startsWith('SELECT')
          ? { rows: [{ id: 'm1', mediaUrl: 'file:///m1' }] }
          : { rows: [] },
      ),
    };
    connection().transaction.mockImplementation(
      async (run: (t: unknown) => Promise<void>) => run(tx),
    );

    const result = await DatabaseService.detachMediaOlderThan(NOW);

    expect(result).toEqual({ ids: ['m1'], mediaUrls: ['file:///m1'] });
    const [select, update] = tx.execute.mock.calls as unknown as [
      [string, unknown[]],
      [string, unknown[]],
    ];
    for (const [sql, params] of [select, update]) {
      expect(sql).toContain('chatId != ?');
      expect(sql).toContain(
        "status NOT IN ('pending', 'failed', 'mesh', 'searching')",
      );
      expect(params).toEqual([NOW, SAVED_CHAT_ID]);
    }
    expect(update[0]).toContain('SET mediaUrl = NULL');
  });

  it('writes nothing when no file has expired', async () => {
    const tx = { execute: jest.fn(async () => ({ rows: [] })) };
    connection().transaction.mockImplementation(
      async (run: (t: unknown) => Promise<void>) => run(tx),
    );

    expect(await DatabaseService.detachMediaOlderThan(NOW)).toEqual({
      ids: [],
      mediaUrls: [],
    });
    expect(tx.execute).toHaveBeenCalledTimes(1);
  });

  it('rejects a bad boundary', async () => {
    await expect(DatabaseService.detachMediaOlderThan(0)).rejects.toThrow();
    await expect(
      DatabaseService.detachMediaOlderThan(Number.NaN),
    ).rejects.toThrow();
  });

  it('sums sizes by kind and reads the database size', async () => {
    connection().execute.mockImplementation(async (sql: string) =>
      sql.includes('GROUP BY mediaKind')
        ? {
            rows: [
              { mediaKind: 'image', count: 2, bytes: 300 },
              { mediaKind: 'video', count: 1, bytes: 700 },
              { mediaKind: 'weird', count: 1, bytes: 5 },
            ],
          }
        : { rows: [{ size: 8192 }] },
    );

    const usage = await DatabaseService.getStorageUsage();

    expect(usage.media.image).toEqual({ count: 2, bytes: 300 });
    expect(usage.media.video).toEqual({ count: 1, bytes: 700 });
    // Неизвестный тип хранится как обычный файл.
    expect(usage.media.file).toEqual({ count: 1, bytes: 5 });
    expect(usage.media.audio).toEqual({ count: 0, bytes: 0 });
    expect(usage.databaseBytes).toBe(8192);
  });

  it('keeps Saved Messages out of the text clean-up', async () => {
    const tx = {
      execute: jest.fn(async (sql: string) =>
        sql.includes('DISTINCT chatId')
          ? { rows: [{ chatId: 'c1' }] }
          : { rows: [] },
      ),
    };
    connection().transaction.mockImplementation(
      async (run: (t: unknown) => Promise<void>) => run(tx),
    );

    await DatabaseService.deleteMessagesOlderThan(NOW);

    const scans = (
      tx.execute.mock.calls as unknown as [string, unknown[]][]
    ).filter(
      ([sql]) => sql.includes('timestamp < ?') && !sql.includes('ORDER BY'),
    );
    expect(scans.length).toBeGreaterThanOrEqual(4);
    for (const [sql, params] of scans) {
      expect(sql).toContain('chatId != ?');
      expect(params).toEqual([NOW, SAVED_CHAT_ID]);
    }
  });
});
