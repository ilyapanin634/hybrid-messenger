// Синхронизация истории, файлы через IPFS, локальные уведомления и relay-очередь
// в связке через MessengerService.
import { AppState } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import notifee from '@notifee/react-native';
import * as AsyncStorageMock from '@react-native-async-storage/async-storage';
import {
  storeReady,
  useChatStore,
  type Message,
} from '../src/store/useChatStore';
import { DatabaseService } from '../src/services/DatabaseService';
import * as XMTPService from '../src/services/XMTPService';
import * as MeshService from '../src/services/MeshService';
import * as IPFSService from '../src/services/IPFSService';
import { saveBase64 } from '../src/services/MediaService';
import {
  XMTP_RETRY_MS,
  flushPendingMessages,
  startMesh,
  startServices,
  stopServices,
  receiveMeshMessage,
  receiveXMTPMessage,
  sendMediaMessage,
  sendMessage,
  syncHistoryIfNeeded,
} from '../src/MessengerService';
import { isHistorySynced } from '../src/services/HistorySyncState';

jest.mock('../src/services/XMTPService', () => ({
  initializeXMTP: jest.fn(),
  sendMessage: jest.fn(),
  sendMediaMessage: jest.fn(),
  listenForMessages: jest.fn(),
  syncHistory: jest.fn(),
  MAX_INLINE_ATTACHMENT_BYTES: 700 * 1024,
}));

jest.mock('../src/services/MediaService', () => ({
  ...jest.requireActual('../src/services/MediaService'),
  saveBase64: jest.fn(
    async (name: string) => `file:///data/documents/media/in-${name}`,
  ),
  persistMedia: jest.fn(async (media: { name: string }) => ({
    ...media,
    uri: `file:///data/documents/media/1-${media.name}`,
  })),
  deleteMedia: jest.fn(async () => {}),
}));

jest.mock('../src/services/MeshService', () => ({
  start: jest.fn(),
  stop: jest.fn(async () => {}),
  sendMessage: jest.fn(),
  forgetQueuedMessage: jest.fn(async () => {}),
}));

jest.mock('../src/services/IPFSService', () => ({
  ...jest.requireActual('../src/services/IPFSService'),
  downloadDecryptedFile: jest.fn(),
}));

const PEER = '0x1111111111111111111111111111111111111111';
const ME = '0x9999999999999999999999999999999999999999';
const CID = 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy';
const KEY = 'd'.repeat(64);
const xmtpClient = { kind: 'xmtp-client' };

const display = (notifee as unknown as { displayNotification: jest.Mock })
  .displayNotification;
const syncHistory = XMTPService.syncHistory as jest.Mock;
const download = IPFSService.downloadDecryptedFile as jest.Mock;

const setNetwork = (online: boolean) =>
  (NetInfo.fetch as jest.Mock).mockResolvedValue({
    isConnected: online,
    isInternetReachable: online,
  });

const setAppState = (state: string) => {
  (AppState as { currentState: unknown }).currentState = state;
};

// Уведомления запускаются без await.
const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
};

const messagesIn = (chatId: string) =>
  useChatStore.getState().messages[chatId] ?? [];

const incoming = (
  overrides: Partial<XMTPService.IncomingXMTPMessage> = {},
): XMTPService.IncomingXMTPMessage => ({
  id: 'x1',
  from: PEER,
  sentAt: 1_700_000_000_000,
  text: 'hello',
  ...overrides,
});

// Первый hydrate() заменяет чаты в памяти: дожидаемся его, иначе он затрёт
// состояние, которое готовит тест.
beforeAll(() => storeReady);

beforeEach(() => {
  jest.clearAllMocks();
  (AsyncStorageMock as unknown as { __resetStore: () => void }).__resetStore();
  useChatStore.setState({
    chats: [
      {
        id: 'chat-a',
        name: 'Alice',
        lastMessage: '',
        unreadCount: 0,
        peerAddress: PEER,
      },
    ],
    messages: { 'chat-a': [] },
    currentChatId: null,
    hiddenRead: false,
  });
  jest.spyOn(DatabaseService, 'insertMessage').mockResolvedValue();
  jest.spyOn(DatabaseService, 'updateMessageStatus').mockResolvedValue();
  jest.spyOn(DatabaseService, 'createChat').mockResolvedValue();
  jest.spyOn(DatabaseService, 'messageExists').mockResolvedValue(false);
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  (XMTPService.initializeXMTP as jest.Mock).mockResolvedValue({
    client: xmtpClient,
    address: ME,
  });
  syncHistory.mockResolvedValue(0);
  setNetwork(true);
  setAppState('active');
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('history sync (task 1)', () => {
  it('pulls the history into SQLite and the store on a fresh device', async () => {
    syncHistory.mockImplementation(async (_client, onMessage) => {
      await onMessage(
        incoming({ id: 'x-old', senderMessageId: 'msg-peer-1', text: 'hi' }),
      );
      await onMessage(
        incoming({
          id: 'x-mine',
          senderMessageId: 'msg-123-abc',
          text: 'my reply',
          own: true,
          sentAt: 1_700_000_001_000,
        }),
      );
      return 2;
    });

    await syncHistoryIfNeeded();

    expect(syncHistory).toHaveBeenCalledWith(xmtpClient, expect.any(Function));
    const stored = messagesIn('chat-a');
    expect(stored.map(m => [m.id, m.senderId, m.status, m.text])).toEqual([
      [`mesh-${PEER.toLowerCase()}-msg-peer-1`, PEER, 'sent', 'hi'],
      // Своё сообщение возвращается под id, который ему дало это приложение.
      ['msg-123-abc', 'me', 'sent', 'my reply'],
    ]);
    expect(DatabaseService.insertMessage).toHaveBeenCalledTimes(2);
    // История не считается новой: ни счётчика непрочитанных, ни уведомления.
    expect(useChatStore.getState().chats[0].unreadCount).toBe(0);
    expect(display).not.toHaveBeenCalled();
    expect(await isHistorySynced(ME)).toBe(true);
  });

  it('runs only once per wallet', async () => {
    await syncHistoryIfNeeded();
    await syncHistoryIfNeeded();

    expect(syncHistory).toHaveBeenCalledTimes(1);
  });

  it('does not pull history into a device that already has its own messages', async () => {
    useChatStore.setState({
      messages: {
        'chat-a': [
          {
            id: 'msg-1-a',
            text: 'mine',
            senderId: 'me',
            timestamp: 1,
            status: 'sent',
          },
        ],
      },
    });

    await syncHistoryIfNeeded();

    expect(syncHistory).not.toHaveBeenCalled();
    expect(await isHistorySynced(ME)).toBe(true);
  });

  it('ignores the seeded demo chats when deciding', async () => {
    useChatStore.setState({
      messages: {
        'chat-1': [
          { id: 'msg-1', text: 'Hey', senderId: 'user-1', timestamp: 1 },
        ],
      },
    });

    await syncHistoryIfNeeded();

    expect(syncHistory).toHaveBeenCalledTimes(1);
  });

  it('tries again next time when the sync fails', async () => {
    syncHistory.mockRejectedValueOnce(new Error('network down'));

    await syncHistoryIfNeeded();
    expect(await isHistorySynced(ME)).toBe(false);

    await syncHistoryIfNeeded();
    expect(syncHistory).toHaveBeenCalledTimes(2);
    expect(await isHistorySynced(ME)).toBe(true);
  });

  it('does not duplicate an own message that is already stored', async () => {
    useChatStore.setState({
      messages: {
        'chat-a': [
          {
            id: 'msg-123-abc',
            text: 'my reply',
            senderId: 'me',
            timestamp: 1,
          },
        ],
      },
    });

    await receiveXMTPMessage(
      incoming({ senderMessageId: 'msg-123-abc', own: true }),
      { history: true },
    );

    expect(messagesIn('chat-a')).toHaveLength(1);
  });

  it('only treats a message as own when it comes from history', async () => {
    await receiveXMTPMessage(incoming({ senderMessageId: 'msg-x', own: true }));

    expect(messagesIn('chat-a')[0]).toMatchObject({
      id: `mesh-${PEER.toLowerCase()}-msg-x`,
      senderId: PEER,
    });
  });
});

describe('local notifications (task 2)', () => {
  it('notifies for an XMTP message while the app is in the background, without text', async () => {
    setAppState('background');

    await receiveXMTPMessage(incoming({ text: 'секрет' }));
    await settle();

    expect(display).toHaveBeenCalledTimes(1);
    const [notification] = display.mock.calls[0];
    expect(notification.title).toBe('Новое сообщение от Alice');
    expect(JSON.stringify(notification)).not.toContain('секрет');
  });

  it('notifies for a Bluetooth message too', async () => {
    setAppState('background');

    await receiveMeshMessage({
      from: PEER,
      id: 'm1',
      text: 'по блютусу',
      timestamp: 1,
      hopCount: 0,
    });
    await settle();

    expect(display).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(display.mock.calls[0][0])).not.toContain('блютусу');
  });

  it('stays quiet while the app is open', async () => {
    setAppState('active');

    await receiveXMTPMessage(incoming());
    await settle();

    expect(display).not.toHaveBeenCalled();
  });

  it('does not notify for duplicates', async () => {
    setAppState('background');
    await receiveXMTPMessage(incoming());
    await settle();
    await receiveXMTPMessage(incoming());
    await settle();

    expect(display).toHaveBeenCalledTimes(1);
  });

  it('a failing notification does not lose the message', async () => {
    setAppState('background');
    display.mockRejectedValueOnce(new Error('no channel'));

    await receiveXMTPMessage(incoming());
    await settle();

    expect(messagesIn('chat-a')).toHaveLength(1);
  });
});

describe('IPFS files (task 3)', () => {
  const file = {
    cid: CID,
    key: KEY,
    name: 'film.mp4',
    mime: 'video/mp4',
    size: 3,
  };

  it('downloads, decrypts and stores an incoming IPFS file', async () => {
    download.mockResolvedValue('AAAA');

    await receiveXMTPMessage(incoming({ text: undefined, ipfsFile: file }));

    expect(download).toHaveBeenCalledWith({ cid: CID, key: KEY }, 3);
    expect(saveBase64).toHaveBeenCalledWith('film.mp4', 'AAAA');
    expect(messagesIn('chat-a')[0]).toMatchObject({
      text: '',
      mediaUrl: 'file:///data/documents/media/in-film.mp4',
      mediaKind: 'video',
      mediaMime: 'video/mp4',
      mediaSize: 3,
    });
  });

  it('keeps a text note when the download fails', async () => {
    download.mockRejectedValue(new Error('Could not decrypt the file'));

    await receiveXMTPMessage(incoming({ text: undefined, ipfsFile: file }));

    const [stored] = messagesIn('chat-a');
    expect(stored.mediaUrl).toBeUndefined();
    expect(stored.text).toContain('не удалось загрузить из IPFS');
  });

  it('does not download files while restoring history', async () => {
    await receiveXMTPMessage(incoming({ text: undefined, ipfsFile: file }), {
      history: true,
    });

    expect(download).not.toHaveBeenCalled();
    expect(messagesIn('chat-a')[0].text).toContain('из истории не загружено');
  });

  it('never downloads a file announced as too large', async () => {
    await receiveXMTPMessage(
      incoming({
        text: undefined,
        ipfsFile: { ...file, size: IPFSService.MAX_IPFS_FILE_BYTES + 1 },
      }),
    );

    expect(download).not.toHaveBeenCalled();
    expect(messagesIn('chat-a')[0].text).toContain('слишком большое');
  });

  it('sends a file over the inline limit (it goes through IPFS)', async () => {
    (XMTPService.sendMediaMessage as jest.Mock).mockResolvedValue('id');

    const status = await sendMediaMessage('chat-a', {
      uri: 'file:///picker/film.mp4',
      name: 'report.zip',
      mime: 'application/zip',
      size: 3 * 1024 * 1024,
      kind: 'file',
    });

    expect(status).toBe('sent');
    expect(XMTPService.sendMediaMessage).toHaveBeenCalledWith(
      xmtpClient,
      PEER,
      expect.objectContaining({ size: 3 * 1024 * 1024 }),
    );
  });
});

describe('relay queue (task 4)', () => {
  it('a message waiting for a path is marked as searching', async () => {
    setNetwork(false);
    (MeshService.sendMessage as jest.Mock).mockResolvedValue('queued');

    expect(await sendMessage('chat-a', 'привет')).toBe('searching');
  });

  it('a message found directly stays a Bluetooth message', async () => {
    setNetwork(false);
    (MeshService.sendMessage as jest.Mock).mockResolvedValue('delivered');

    expect(await sendMessage('chat-a', 'привет')).toBe('mesh');
  });

  it('becomes sent once a courier or the recipient has taken it', async () => {
    const peer = useChatStore
      .getState()
      .chats.find(chat => chat.id === 'chat-a')!.peerAddress!;
    useChatStore.setState({
      messages: {
        'chat-a': [
          {
            id: 'msg-r',
            text: 'в пути',
            senderId: 'me',
            timestamp: 1,
            status: 'searching',
          },
        ],
      },
    });
    (MeshService.start as jest.Mock).mockClear().mockResolvedValue(undefined);

    await startMesh();
    (MeshService.start as jest.Mock).mock.calls[0][1](
      'msg-r',
      peer.toLowerCase(),
    );
    await new Promise(resolve => setImmediate(resolve));

    const [stored] = useChatStore.getState().messages['chat-a'];
    expect(stored.status).toBe('sent');
  });

  describe('a message a courier took', () => {
    const taken: Message = {
      id: 'msg-c',
      text: 'у курьера',
      senderId: 'me',
      timestamp: 1,
      status: 'sent',
    };

    beforeEach(() => {
      useChatStore.setState({ messages: { 'chat-a': [taken] } });
    });

    it('is still sent over XMTP while it waits in the relay queue', async () => {
      jest
        .spyOn(DatabaseService, 'getOwnRelayMessageIds')
        .mockResolvedValue(['msg-c']);
      (XMTPService.sendMessage as jest.Mock).mockResolvedValue('xmtp-id');

      await flushPendingMessages();

      expect(MeshService.forgetQueuedMessage).toHaveBeenCalledWith('msg-c');
    });

    it('does not turn red when that XMTP attempt fails', async () => {
      jest
        .spyOn(DatabaseService, 'getOwnRelayMessageIds')
        .mockResolvedValue(['msg-c']);
      (XMTPService.sendMessage as jest.Mock).mockRejectedValue(new Error('x'));

      await flushPendingMessages();

      expect(useChatStore.getState().messages['chat-a'][0].status).toBe('sent');
    });

    it('is left alone once it is no longer queued', async () => {
      jest
        .spyOn(DatabaseService, 'getOwnRelayMessageIds')
        .mockResolvedValue([]);

      await flushPendingMessages();

      expect(MeshService.forgetQueuedMessage).not.toHaveBeenCalled();
    });
  });

  it('still retries a searching message over XMTP', async () => {
    useChatStore.setState({
      messages: {
        'chat-a': [
          {
            id: 'msg-s',
            text: 'ищу путь',
            senderId: 'me',
            timestamp: 1,
            status: 'searching',
          },
        ],
      },
    });
    (XMTPService.sendMessage as jest.Mock).mockResolvedValue('xmtp-id');

    await flushPendingMessages();

    expect(MeshService.forgetQueuedMessage).toHaveBeenCalledWith('msg-s');
  });

  it('drops a message from the relay queue once it went out over XMTP', async () => {
    const queued: Message = {
      id: 'msg-q',
      text: 'wait for me',
      senderId: 'me',
      timestamp: 1,
      status: 'mesh',
    };
    useChatStore.setState({ messages: { 'chat-a': [queued] } });
    (XMTPService.sendMessage as jest.Mock).mockResolvedValue('xmtp-id');

    await flushPendingMessages();

    expect(MeshService.forgetQueuedMessage).toHaveBeenCalledWith('msg-q');
  });

  it('keeps it queued when XMTP fails again', async () => {
    useChatStore.setState({
      messages: {
        'chat-a': [
          {
            id: 'msg-q',
            text: 'wait',
            senderId: 'me',
            timestamp: 1,
            status: 'mesh',
          },
        ],
      },
    });
    (XMTPService.sendMessage as jest.Mock).mockRejectedValue(new Error('x'));

    await flushPendingMessages();

    expect(MeshService.forgetQueuedMessage).not.toHaveBeenCalled();
  });
});

describe('XMTP stream that fails to start (audit)', () => {
  const listen = XMTPService.listenForMessages as jest.Mock;
  const addListener = NetInfo.addEventListener as jest.Mock;

  afterEach(async () => {
    jest.useRealTimers();
    await stopServices();
  });

  it('tries again after a while instead of staying deaf until a reconnect', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    addListener.mockReset().mockReturnValue(jest.fn());
    listen
      .mockReset()
      .mockRejectedValueOnce(new Error('XMTP unavailable'))
      .mockResolvedValue(jest.fn());
    (MeshService.start as jest.Mock).mockResolvedValue(undefined);
    setAppState('active');

    startServices();
    addListener.mock.calls[0][0]({
      isConnected: true,
      isInternetReachable: true,
    });
    await settle();
    expect(listen).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(XMTP_RETRY_MS);
    await settle();

    expect(listen).toHaveBeenCalledTimes(2);
  });

  it('does not retry once the phone went offline', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    addListener.mockReset().mockReturnValue(jest.fn());
    listen.mockReset().mockRejectedValue(new Error('XMTP unavailable'));
    (MeshService.start as jest.Mock).mockResolvedValue(undefined);
    setAppState('active');

    startServices();
    const emit = addListener.mock.calls[0][0];
    emit({ isConnected: true, isInternetReachable: true });
    await settle();
    emit({ isConnected: false, isInternetReachable: false });
    await jest.advanceTimersByTimeAsync(XMTP_RETRY_MS * 2);
    await settle();

    expect(listen).toHaveBeenCalledTimes(1);
  });
});
