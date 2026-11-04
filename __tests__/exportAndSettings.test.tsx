// Экспорт истории в JSON и экран настроек (приватность, экспорт).
import React from 'react';
import { Alert, Text } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import Share from 'react-native-share';
import * as RNFS from 'react-native-fs';
import * as AsyncStorageMock from '@react-native-async-storage/async-storage';
import { DatabaseService } from '../src/services/DatabaseService';
import {
  EXPORT_FILE_NAME,
  buildHistoryExport,
  exportFilePath,
  exportHistory,
  removeExportFile,
} from '../src/services/ExportService';
import * as ExportService from '../src/services/ExportService';
import * as RetentionService from '../src/services/RetentionService';
import SettingsScreen, { EXPORT_WARNING } from '../src/screens/SettingsScreen';
import { useChatStore } from '../src/store/useChatStore';

jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return { SafeAreaView: View };
});

const files = (RNFS as unknown as { files: Map<string, string> }).files;
const shareOpen = Share.open as jest.Mock;

beforeAll(() => new Promise(resolve => setImmediate(resolve)));

beforeEach(() => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
  files.clear();
  (AsyncStorageMock as unknown as { __resetStore: () => void }).__resetStore();
  jest.spyOn(DatabaseService, 'getAllChats').mockResolvedValue([
    {
      id: 'c1',
      name: 'Alice',
      lastMessage: 'hi',
      unreadCount: 4,
      peerAddress: '0x1111111111111111111111111111111111111111',
    },
    {
      id: 'g1',
      name: 'Поход',
      lastMessage: '',
      unreadCount: 0,
      groupId: 'group-1',
      participants: ['0x2222222222222222222222222222222222222222'],
    },
  ]);
  jest
    .spyOn(DatabaseService, 'getMessagesForChat')
    .mockImplementation(async chatId =>
      chatId === 'c1'
        ? [
            {
              id: 'm1',
              chatId: 'c1',
              text: 'hi',
              senderId: 'me',
              timestamp: 1,
              status: 'sent',
              reactions: { me: '❤️' },
            },
            {
              id: 'm2',
              chatId: 'c1',
              text: '',
              senderId: '0x1111111111111111111111111111111111111111',
              timestamp: 2,
              status: 'sent',
              mediaUrl: 'file:///data/documents/media/1-photo.jpg',
              mediaKind: 'image',
              mediaName: 'photo.jpg',
              mediaMime: 'image/jpeg',
              mediaSize: 1234,
            },
          ]
        : [],
    );
});

describe('ExportService', () => {
  it('puts every chat with all its messages into one object', async () => {
    const data = await buildHistoryExport(Date.UTC(2026, 10, 4));

    expect(data.format).toBe('hybrid-messenger-export');
    expect(data.version).toBe(1);
    expect(data.exportedAt).toBe('2026-11-04T00:00:00.000Z');
    expect(data.chats.map(chat => chat.id)).toEqual(['c1', 'g1']);
    expect(data.chats[0].messages.map(m => m.id)).toEqual(['m1', 'm2']);
    expect(data.chats[0].messages[0].reactions).toEqual({ me: '❤️' });
    expect(data.chats[1]).toMatchObject({
      groupId: 'group-1',
      participants: ['0x2222222222222222222222222222222222222222'],
    });
  });

  it('leaves out device-only data: file paths, chat ids on messages, unread counts', async () => {
    const data = await buildHistoryExport();
    const json = JSON.stringify(data);

    expect(json).not.toContain('file://');
    expect(json).not.toContain('unreadCount');
    expect(data.chats[0].messages[1]).toMatchObject({
      mediaName: 'photo.jpg',
      mediaKind: 'image',
    });
    expect(data.chats[0].messages[1]).not.toHaveProperty('chatId');
  });

  it('writes the JSON to the cache folder and opens the share sheet', async () => {
    await exportHistory();

    const path = exportFilePath();
    expect(path).toBe(`/data/cache/${EXPORT_FILE_NAME}`);
    expect(JSON.parse(files.get(path)!).chats).toHaveLength(2);
    expect(shareOpen).toHaveBeenCalledWith(
      expect.objectContaining({
        url: `file://${path}`,
        type: 'application/json',
        failOnCancel: false,
      }),
    );
  });

  it('keeps the file until the next start (the receiving app may read it later)', async () => {
    await exportHistory();
    expect(files.has(exportFilePath())).toBe(true);

    await removeExportFile();
    expect(files.has(exportFilePath())).toBe(false);
    // A second call with nothing to delete does not throw.
    await expect(removeExportFile()).resolves.toBeUndefined();
  });

  it('passes errors on (the screen shows a generic message)', async () => {
    shareOpen.mockRejectedValueOnce(new Error('no activity'));

    await expect(exportHistory()).rejects.toThrow('no activity');
  });
});

describe('SettingsScreen', () => {
  const mounted: ReactTestRenderer.ReactTestRenderer[] = [];
  const render = async () => {
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <SettingsScreen
          navigation={{ goBack: jest.fn() } as never}
          route={{ key: 'Settings', name: 'Settings' } as never}
        />,
      );
    });
    mounted.push(tree);
    return tree;
  };
  const press = (tree: ReactTestRenderer.ReactTestRenderer, testID: string) =>
    tree.root
      .findAll(
        node =>
          node.props.testID === testID &&
          typeof node.props.onPress === 'function',
      )[0]
      .props.onPress();
  const checked = (tree: ReactTestRenderer.ReactTestRenderer, testID: string) =>
    tree.root.findAll(
      node =>
        node.props.testID === testID &&
        node.props.accessibilityState !== undefined,
    )[0].props.accessibilityState.checked;

  afterEach(() => {
    act(() => mounted.splice(0).forEach(tree => tree.unmount()));
  });

  it('has a Privacy section with 7 days / 30 days / Never, "Never" by default', async () => {
    const tree = await render();
    const labels = tree.root
      .findAllByType(Text)
      .map(node => [node.props.children].flat().join(''));

    expect(labels).toEqual(
      expect.arrayContaining([
        'Приватность',
        'Автоудаление сообщений',
        '7 дней',
        '30 дней',
        'Никогда',
      ]),
    );
    expect(checked(tree, 'retention-never')).toBe(true);
  });

  it('shows the saved choice', async () => {
    await RetentionService.saveRetentionDays(30);
    const tree = await render();

    expect(checked(tree, 'retention-30')).toBe(true);
  });

  it('asks first, then saves the period, deletes old messages and reloads', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const cleanup = jest
      .spyOn(RetentionService, 'runRetentionCleanup')
      .mockResolvedValue(5);
    const hydrate = jest
      .spyOn(useChatStore.getState(), 'hydrate')
      .mockResolvedValue();
    const tree = await render();

    act(() => press(tree, 'retention-7'));
    expect(alert.mock.calls[0][1]).toContain('старше 7 дней');
    expect(cleanup).not.toHaveBeenCalled();

    const confirm = (alert.mock.calls[0][2] ?? []).find(
      button => button.text === 'Включить',
    );
    await act(async () => confirm?.onPress?.());

    expect(RetentionService.getRetentionDays()).toBe(7);
    expect(cleanup).toHaveBeenCalled();
    expect(hydrate).toHaveBeenCalled();
    expect(checked(tree, 'retention-7')).toBe(true);
  });

  it('switching back to "Never" needs no confirmation and deletes nothing', async () => {
    await RetentionService.saveRetentionDays(7);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const cleanup = jest.spyOn(RetentionService, 'runRetentionCleanup');
    const tree = await render();

    await act(async () => press(tree, 'retention-never'));

    expect(alert).not.toHaveBeenCalled();
    expect(cleanup).not.toHaveBeenCalled();
    expect(RetentionService.getRetentionDays()).toBeNull();
  });

  it('export warns that the file is not encrypted before doing anything', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const run = jest
      .spyOn(ExportService, 'exportHistory')
      .mockResolvedValue(undefined);
    const tree = await render();

    expect(
      tree.root.findByProps({ testID: 'export-warning' }).props.children,
    ).toEqual(expect.arrayContaining([EXPORT_WARNING]));
    act(() => press(tree, 'export-button'));

    expect(alert).toHaveBeenCalledWith(
      'Экспорт истории',
      'Файл не зашифрован. Передавайте его только безопасным способом.',
      expect.any(Array),
    );
    expect(run).not.toHaveBeenCalled();
    const go = (alert.mock.calls[0][2] ?? []).find(
      button => button.text === 'Экспортировать',
    );
    await act(async () => go?.onPress?.());
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('a failed export shows a generic message, never the raw error', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    jest
      .spyOn(ExportService, 'exportHistory')
      .mockRejectedValue(new Error('/data/cache/secret path'));
    const tree = await render();

    act(() => press(tree, 'export-button'));
    const go = (alert.mock.calls[0][2] ?? []).find(
      button => button.text === 'Экспортировать',
    );
    await act(async () => go?.onPress?.());

    expect(alert).toHaveBeenLastCalledWith(
      'Экспорт не удался',
      'Не удалось подготовить файл.',
    );
  });
});
