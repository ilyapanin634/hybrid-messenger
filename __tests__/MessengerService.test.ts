import { AppState, Platform } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { resetTraffic, useTraffic } from '../src/services/TrafficService';
import * as FileSystem from 'expo-file-system/legacy';
import { Video as VideoCompressor } from 'react-native-compressor';
import { SAVED_CHAT_ID } from '../src/store/savedMessages';
import { useChatStore } from '../src/store/useChatStore';
import { DatabaseService } from '../src/services/DatabaseService';
import * as XMTPService from '../src/services/XMTPService';
import * as MeshService from '../src/services/MeshService';
import {
  deleteMedia,
  persistMedia,
  type PickedMedia,
} from '../src/services/MediaService';
import { saveBase64 } from '../src/services/MediaService';
import {
  senderMessageId,
  MESH_MEDIA_TOO_LARGE,
  flushPendingMessages,
  receiveXMTPMessage,
  startReceivingXMTP,
  startServices,
  stopReceivingXMTP,
  stopServices,
  MediaSendError,
  XMTP_SEND_TIMEOUT_MS,
  receiveMeshMessage,
  sendMediaMessage,
  sendMessage,
  startMesh,
} from '../src/MessengerService';

jest.mock('../src/services/XMTPService', () => ({
  initializeXMTP: jest.fn(),
  sendMessage: jest.fn(),
  sendMediaMessage: jest.fn(),
  listenForMessages: jest.fn(),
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

// MessengerService вызывает NetInfo.configure при загрузке модуля; этот вызов
// нужно сохранить до того, как beforeEach() сбросит моки.
const netInfoConfig = (NetInfo.configure as jest.Mock).mock.calls[0]?.[0];

const PEER = '0x1111111111111111111111111111111111111111';
const xmtpClient = { kind: 'xmtp-client' };

const fetchMock = NetInfo.fetch as jest.Mock;
const initializeXMTP = XMTPService.initializeXMTP as jest.Mock;
const xmtpSend = XMTPService.sendMessage as jest.Mock;
const meshSend = MeshService.sendMessage as jest.Mock;
const meshStart = MeshService.start as jest.Mock;

const setNetwork = (
  isConnected: boolean,
  isInternetReachable: boolean | null,
) => fetchMock.mockResolvedValue({ isConnected, isInternetReachable });

const messagesIn = (chatId: string) =>
  useChatStore.getState().messages[chatId] ?? [];

let insertSpy: jest.SpyInstance;
let statusSpy: jest.SpyInstance;
let logSpy: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  useChatStore.setState({
    chats: [
      {
        id: 'xmtp-chat',
        name: 'Alice',
        lastMessage: '',
        unreadCount: 0,
        peerAddress: PEER,
      },
      { id: 'local-chat', name: 'Bob', lastMessage: '', unreadCount: 0 },
    ],
    messages: {},
    currentChatId: null,
  });
  insertSpy = jest.spyOn(DatabaseService, 'insertMessage').mockResolvedValue();
  statusSpy = jest
    .spyOn(DatabaseService, 'updateMessageStatus')
    .mockResolvedValue();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  logSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  initializeXMTP.mockResolvedValue({ client: xmtpClient, address: '0xme' });
  xmtpSend.mockResolvedValue('xmtp-message-id');
  meshSend.mockResolvedValue(undefined);
  meshStart.mockResolvedValue(undefined);
  jest.spyOn(DatabaseService, 'createChat').mockResolvedValue();
  setNetwork(true, true);
});

afterEach(() => {
  jest.restoreAllMocks();
});

it('turns off NetInfo reachability pings to external servers', () => {
  expect(netInfoConfig?.reachabilityShouldRun()).toBe(false);
});

describe('online', () => {
  it('saves to SQLite, shows the message, then sends it over XMTP', async () => {
    const order: string[] = [];
    insertSpy.mockImplementation(async () => {
      order.push('sqlite');
    });
    xmtpSend.mockImplementation(async () => {
      order.push(`xmtp (shown: ${messagesIn('xmtp-chat').length})`);
      return 'id';
    });

    const status = await sendMessage('xmtp-chat', '  Hello  ');

    expect(status).toBe('sent');
    expect(order).toEqual(['sqlite', 'xmtp (shown: 1)']);
    // Собственный id сообщения из приложения передаётся вместе с текстом.
    expect(xmtpSend).toHaveBeenCalledWith(
      xmtpClient,
      PEER,
      'Hello',
      messagesIn('xmtp-chat')[0].id,
    );
    expect(messagesIn('xmtp-chat')).toEqual([
      expect.objectContaining({
        text: 'Hello',
        senderId: 'me',
        status: 'sent',
      }),
    ]);
    const [savedMessage] = insertSpy.mock.calls[0];
    expect(savedMessage.status).toBe('pending');
    expect(statusSpy).toHaveBeenCalledWith(savedMessage.id, 'sent');
  });

  it('treats an unknown reachability (iOS) as online', async () => {
    setNetwork(true, null);

    await expect(sendMessage('xmtp-chat', 'Hi')).resolves.toBe('sent');
  });

  it('marks the message failed when XMTP and the mesh both fail', async () => {
    xmtpSend.mockRejectedValue(
      new Error('Recipient is not registered on XMTP'),
    );
    meshSend.mockRejectedValue(new Error('Recipient is not nearby'));

    await expect(sendMessage('xmtp-chat', 'Hi')).resolves.toBe('failed');
    expect(messagesIn('xmtp-chat')[0].status).toBe('failed');
  });

  it('keeps the message local when the chat has no XMTP address', async () => {
    await expect(sendMessage('local-chat', 'Hi')).resolves.toBe('failed');
    expect(initializeXMTP).not.toHaveBeenCalled();
    expect(messagesIn('local-chat')).toHaveLength(1);
  });
});

describe('fallback from XMTP to the mesh', () => {
  it('sends over Bluetooth when XMTP throws', async () => {
    xmtpSend.mockRejectedValue(new Error('network request failed'));

    const status = await sendMessage('xmtp-chat', 'Hi');

    expect(status).toBe('mesh');
    const [saved] = insertSpy.mock.calls[0];
    expect(xmtpSend).toHaveBeenCalledTimes(1);
    expect(meshSend).toHaveBeenCalledTimes(1);
    expect(meshSend).toHaveBeenCalledWith(PEER, {
      id: saved.id,
      text: 'Hi',
      timestamp: saved.timestamp,
    });
    expect(logSpy).toHaveBeenCalledWith(
      'XMTP недоступен, переключаюсь на Mesh',
    );
    expect(messagesIn('xmtp-chat')[0].status).toBe('mesh');
    expect(statusSpy).toHaveBeenCalledWith(saved.id, 'mesh');
  });

  it('falls back when XMTP cannot even start (servers unreachable)', async () => {
    initializeXMTP.mockRejectedValue(new Error('connection refused'));

    await expect(sendMessage('xmtp-chat', 'Hi')).resolves.toBe('mesh');
    expect(xmtpSend).not.toHaveBeenCalled();
    expect(meshSend).toHaveBeenCalledTimes(1);
  });

  it('falls back when XMTP does not answer in time', async () => {
    jest.useFakeTimers();
    try {
      xmtpSend.mockReturnValue(new Promise(() => {})); // так и не завершится

      const sending = sendMessage('xmtp-chat', 'Hi');
      await jest.advanceTimersByTimeAsync(XMTP_SEND_TIMEOUT_MS);

      await expect(sending).resolves.toBe('mesh');
      expect(meshSend).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('marks the message failed when the peer is not nearby either', async () => {
    xmtpSend.mockRejectedValue(new Error('network request failed'));
    meshSend.mockRejectedValue(new Error('Recipient is not nearby'));

    await expect(sendMessage('xmtp-chat', 'Hi')).resolves.toBe('failed');
    expect(meshSend).toHaveBeenCalledTimes(1);
    expect(messagesIn('xmtp-chat')[0].status).toBe('failed');
  });

  it('does not touch the mesh when XMTP succeeds', async () => {
    await expect(sendMessage('xmtp-chat', 'Hi')).resolves.toBe('sent');
    expect(meshSend).not.toHaveBeenCalled();
  });

  it('does not try the mesh for a chat without an address', async () => {
    await expect(sendMessage('local-chat', 'Hi')).resolves.toBe('failed');
    expect(meshSend).not.toHaveBeenCalled();
  });

  it('keeps a mesh-delivered message in the retry queue for XMTP', async () => {
    xmtpSend.mockRejectedValueOnce(new Error('network request failed'));
    await sendMessage('xmtp-chat', 'Hi');
    expect(messagesIn('xmtp-chat')[0].status).toBe('mesh');

    await flushPendingMessages();

    expect(xmtpSend).toHaveBeenCalledTimes(2);
    expect(messagesIn('xmtp-chat')[0].status).toBe('sent');
  });
});

describe('offline', () => {
  it.each([
    ['no connection', false, false],
    ['connected without internet', true, false],
  ])(
    'sends over the Bluetooth mesh (%s)',
    async (_label, connected, reachable) => {
      setNetwork(connected, reachable);

      const status = await sendMessage('xmtp-chat', '  Hi  ');

      expect(status).toBe('mesh');
      expect(logSpy).toHaveBeenCalledWith(
        'Нет интернета, переключаюсь на Mesh',
      );
      const [saved] = insertSpy.mock.calls[0];
      expect(meshSend).toHaveBeenCalledWith(PEER, {
        id: saved.id,
        text: 'Hi',
        timestamp: saved.timestamp,
      });
      expect(initializeXMTP).not.toHaveBeenCalled();
      expect(messagesIn('xmtp-chat')[0].status).toBe('mesh');
    },
  );

  it('marks the message failed when the mesh send fails', async () => {
    setNetwork(false, false);
    meshSend.mockRejectedValue(new Error('Recipient is not nearby'));

    await expect(sendMessage('xmtp-chat', 'Hi')).resolves.toBe('failed');
    expect(messagesIn('xmtp-chat')[0].status).toBe('failed');
  });

  it('fails without trying Bluetooth when the chat has no address', async () => {
    setNetwork(false, false);

    await expect(sendMessage('local-chat', 'Hi')).resolves.toBe('failed');
    expect(meshSend).not.toHaveBeenCalled();
  });
});

describe('receiving over the mesh', () => {
  const incoming = (overrides = {}) => ({
    from: PEER,
    id: 'msg-1',
    text: 'Hello from Bluetooth',
    timestamp: 1,
    hopCount: 0,
    ...overrides,
  });

  it('adds the message to the chat with that address', async () => {
    await receiveMeshMessage(incoming());

    const [stored] = messagesIn('xmtp-chat');
    expect(stored).toMatchObject({
      text: 'Hello from Bluetooth',
      senderId: PEER,
      status: 'mesh',
    });
    // Время по нашим часам, а не то, что заявил отправитель.
    expect(stored.timestamp).toBeGreaterThan(1);
  });

  it('creates a chat for an unknown sender', async () => {
    const stranger = '0x2222222222222222222222222222222222222222';

    await receiveMeshMessage(incoming({ from: stranger }));

    const chat = useChatStore
      .getState()
      .chats.find(item => item.peerAddress === stranger);
    expect(chat?.name).toBe('0x2222…2222');
    expect(messagesIn(chat!.id)).toHaveLength(1);
  });

  it('ignores replays of the same message', async () => {
    await receiveMeshMessage(incoming());
    await receiveMeshMessage(incoming());

    expect(messagesIn('xmtp-chat')).toHaveLength(1);
  });

  it("can't overwrite another sender's message with the same id", async () => {
    const other = '0x3333333333333333333333333333333333333333';
    await receiveMeshMessage(incoming());
    await receiveMeshMessage(incoming({ from: other }));

    expect(messagesIn('xmtp-chat')).toHaveLength(1);
    expect(new Set(insertSpy.mock.calls.map(([m]) => m.id)).size).toBe(2);
  });

  it.each([
    ['empty text', { text: '   ' }],
    ['oversized text', { text: 'x'.repeat(5000) }],
    ['oversized id', { id: 'x'.repeat(200) }],
  ])('drops a message with %s', async (_label, overrides) => {
    await receiveMeshMessage(incoming(overrides));

    expect(insertSpy).not.toHaveBeenCalled();
  });

  it('creates one chat when a new sender sends two messages at once', async () => {
    const stranger = '0x4444444444444444444444444444444444444444';
    await startMesh();
    const [onMessage] = meshStart.mock.calls[0];

    onMessage(incoming({ from: stranger, id: 'a' }));
    onMessage(incoming({ from: stranger, id: 'b' }));
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));

    const chats = useChatStore
      .getState()
      .chats.filter(item => item.peerAddress === stranger);
    expect(chats).toHaveLength(1);
    expect(messagesIn(chats[0].id)).toHaveLength(2);
  });
});

it('shows and sends nothing when saving to SQLite fails', async () => {
  insertSpy.mockRejectedValue(new Error('disk full'));

  await expect(sendMessage('xmtp-chat', 'Hi')).rejects.toThrow('disk full');
  expect(messagesIn('xmtp-chat')).toHaveLength(0);
  expect(xmtpSend).not.toHaveBeenCalled();
});

it('rejects an empty message', async () => {
  await expect(sendMessage('xmtp-chat', '   ')).rejects.toThrow('empty');
  expect(insertSpy).not.toHaveBeenCalled();
});

it('never logs the message text', async () => {
  setNetwork(false, false);
  await sendMessage('xmtp-chat', 'secret plans');
  setNetwork(true, true);
  xmtpSend.mockRejectedValue(new Error('boom'));
  await sendMessage('xmtp-chat', 'secret plans');

  const logged = [logSpy, console.log as unknown as jest.SpyInstance]
    .flatMap(spy => spy.mock.calls.flat())
    .join(' ');
  expect(logged).not.toContain('secret plans');
});

describe('Saved Messages', () => {
  beforeEach(() => {
    useChatStore.setState({
      chats: [
        {
          id: 'saved-messages',
          name: 'Saved Messages',
          lastMessage: '',
          unreadCount: 0,
        },
      ],
    });
  });

  it('stores notes locally without touching any transport', async () => {
    setNetwork(true, true);

    const status = await sendMessage('saved-messages', 'buy milk');

    expect(status).toBe('sent');
    expect(insertSpy).toHaveBeenCalledTimes(1);
    expect(messagesIn('saved-messages')[0]).toMatchObject({
      text: 'buy milk',
      senderId: 'me',
      status: 'sent',
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(initializeXMTP).not.toHaveBeenCalled();
    expect(xmtpSend).not.toHaveBeenCalled();
    expect(meshSend).not.toHaveBeenCalled();
  });

  it('works offline too', async () => {
    setNetwork(false, false);

    expect(await sendMessage('saved-messages', 'note')).toBe('sent');
    expect(meshSend).not.toHaveBeenCalled();
  });
});

describe('sendMediaMessage', () => {
  const fsMock = FileSystem as unknown as {
    files: Map<string, { size: number; base64: string }>;
  };
  const xmtpMediaSend = XMTPService.sendMediaMessage as jest.Mock;
  const file = (size: number): PickedMedia => ({
    uri: 'file:///cache/report.pdf',
    name: 'report.pdf',
    mime: 'application/pdf',
    size,
    kind: 'file',
  });

  it('sends a file over XMTP when online and stores it with its details', async () => {
    setNetwork(true, true);
    xmtpMediaSend.mockResolvedValue('id');

    const status = await sendMediaMessage('xmtp-chat', file(5000));

    expect(status).toBe('sent');
    expect(xmtpMediaSend).toHaveBeenCalledWith(xmtpClient, PEER, {
      uri: 'file:///data/documents/media/1-report.pdf',
      name: 'report.pdf',
      mime: 'application/pdf',
      size: 5000,
    });
    const [stored] = messagesIn('xmtp-chat');
    expect(stored).toMatchObject({
      text: '',
      senderId: 'me',
      status: 'sent',
      mediaUrl: 'file:///data/documents/media/1-report.pdf',
      mediaKind: 'file',
      mediaName: 'report.pdf',
      mediaMime: 'application/pdf',
      mediaSize: 5000,
    });
    expect(insertSpy).toHaveBeenCalledWith(
      expect.objectContaining({ mediaName: 'report.pdf' }),
    );
    expect(
      useChatStore.getState().chats.find(c => c.id === 'xmtp-chat')
        ?.lastMessage,
    ).toBe('report.pdf');
  });

  it('marks the message failed when XMTP rejects it', async () => {
    setNetwork(true, true);
    xmtpMediaSend.mockRejectedValue(new Error('network down'));

    expect(await sendMediaMessage('xmtp-chat', file(5000))).toBe('failed');
    expect(messagesIn('xmtp-chat')[0].status).toBe('failed');
  });

  it('fails a chat without an address', async () => {
    setNetwork(true, true);

    expect(await sendMediaMessage('local-chat', file(5000))).toBe('failed');
    expect(xmtpMediaSend).not.toHaveBeenCalled();
  });

  describe('compression before sending', () => {
    const gallery = (size: number): PickedMedia => ({
      uri: 'file:///cache/clip.mov',
      name: 'clip.mov',
      mime: 'video/quicktime',
      size,
      kind: 'video',
    });
    beforeEach(() => (VideoCompressor.compress as jest.Mock).mockClear());

    const compressedTo = (size: number) => async () => {
      const uri = 'file:///data/cache/big.mp4';
      fsMock.files.set(uri, { size, base64: '' });
      return uri;
    };

    it('sends the compressed copy of a video that was over the limit', async () => {
      setNetwork(true, true);
      xmtpMediaSend.mockResolvedValue('id');

      const status = await sendMediaMessage(
        'xmtp-chat',
        gallery(12 * 1024 * 1024),
      );

      expect(status).toBe('sent');
      expect(xmtpMediaSend.mock.calls[0][2]).toMatchObject({
        size: 1000,
        name: 'clip.mp4',
        mime: 'video/mp4',
      });
    });

    it('removes the temporary copy after sending', async () => {
      setNetwork(true, true);
      xmtpMediaSend.mockResolvedValue('id');

      await sendMediaMessage('xmtp-chat', gallery(5000));

      expect(FileSystem.deleteAsync).toHaveBeenCalledWith(
        'file:///data/cache/compressed-video.mp4',
        { idempotent: true },
      );
    });

    it('refuses a video still over 700 KB, saving nothing and removing the copy', async () => {
      setNetwork(true, true);
      (VideoCompressor.compress as jest.Mock).mockImplementationOnce(
        compressedTo(3 * 1024 * 1024),
      );

      const attempt = sendMediaMessage('xmtp-chat', gallery(9 * 1024 * 1024));

      await expect(attempt).rejects.toThrow(
        'Видео слишком большое для передачи по сети. Попробуйте более короткий ролик',
      );
      expect(xmtpMediaSend).not.toHaveBeenCalled();
      expect(insertSpy).not.toHaveBeenCalled();
      expect(fsMock.files.has('file:///data/cache/big.mp4')).toBe(false);
    });

    it('never falls back to the original, which may carry GPS data', async () => {
      setNetwork(true, true);
      (VideoCompressor.compress as jest.Mock).mockRejectedValueOnce(
        new Error('codec'),
      );

      await expect(
        sendMediaMessage('xmtp-chat', gallery(5000)),
      ).rejects.toBeInstanceOf(MediaSendError);
      expect(xmtpMediaSend).not.toHaveBeenCalled();
      expect(insertSpy).not.toHaveBeenCalled();
    });

    it('compresses offline too: the retry queue would send the original later', async () => {
      setNetwork(false, false);

      await sendMediaMessage('xmtp-chat', gallery(50)).catch(() => {});

      expect(VideoCompressor.compress).toHaveBeenCalledTimes(1);
    });

    it('keeps the original in Saved Messages', async () => {
      await sendMediaMessage(SAVED_CHAT_ID, gallery(5000)).catch(() => {});

      expect(VideoCompressor.compress).not.toHaveBeenCalled();
    });
  });

  it('refuses a file whose source has disappeared, saving nothing', async () => {
    (persistMedia as jest.Mock).mockRejectedValueOnce(new Error('ENOENT'));

    await expect(
      sendMediaMessage('xmtp-chat', file(1000)),
    ).rejects.toBeInstanceOf(MediaSendError);
    expect(insertSpy).not.toHaveBeenCalled();
    expect(xmtpMediaSend).not.toHaveBeenCalled();
  });

  it('refuses an empty copy and removes it', async () => {
    (persistMedia as jest.Mock).mockImplementationOnce(
      async (media: { name: string }) => ({
        ...media,
        size: 0,
        uri: `file:///data/documents/media/1-${media.name}`,
      }),
    );

    await expect(
      sendMediaMessage('xmtp-chat', file(1000)),
    ).rejects.toBeInstanceOf(MediaSendError);
    expect(insertSpy).not.toHaveBeenCalled();
    expect(deleteMedia).toHaveBeenCalled();
  });

  it('refuses over 100 KB offline, with the Bluetooth message, saving nothing', async () => {
    setNetwork(false, false);

    const attempt = sendMediaMessage('xmtp-chat', file(100 * 1024 + 1));

    await expect(attempt).rejects.toBeInstanceOf(MediaSendError);
    await expect(attempt).rejects.toThrow(
      'Файл слишком большой для передачи по Bluetooth. Подключитесь к интернету или Wi-Fi Direct',
    );
    expect(MESH_MEDIA_TOO_LARGE).toContain('Wi-Fi Direct');
    expect(persistMedia).not.toHaveBeenCalled();
    expect(insertSpy).not.toHaveBeenCalled();
    expect(messagesIn('xmtp-chat')).toHaveLength(0);
    expect(meshSend).not.toHaveBeenCalled();
  });

  it('treats exactly 100 KB offline as allowed; the mesh has no file transport yet', async () => {
    setNetwork(false, false);

    expect(await sendMediaMessage('xmtp-chat', file(100 * 1024))).toBe(
      'failed',
    );
    expect(meshSend).not.toHaveBeenCalled();
    expect(messagesIn('xmtp-chat')[0].status).toBe('failed');
  });

  it('refuses a file over the IPFS limit when online', async () => {
    setNetwork(true, true);

    await expect(
      sendMediaMessage('xmtp-chat', file(10 * 1024 * 1024 + 1)),
    ).rejects.toThrow('максимум 10 МБ');
    expect(insertSpy).not.toHaveBeenCalled();
  });

  it('keeps files in Saved Messages local, whatever the connection', async () => {
    useChatStore.setState({
      chats: [
        {
          id: 'saved-messages',
          name: 'Saved Messages',
          lastMessage: '',
          unreadCount: 0,
        },
      ],
    });
    setNetwork(false, false);

    const status = await sendMediaMessage(
      'saved-messages',
      file(5 * 1024 * 1024),
    );

    expect(status).toBe('sent');
    expect(messagesIn('saved-messages')[0].mediaName).toBe('report.pdf');
    expect(xmtpMediaSend).not.toHaveBeenCalled();
    expect(meshSend).not.toHaveBeenCalled();
  });
});

describe('receiveXMTPMessage', () => {
  const incoming = (extra: Record<string, unknown> = {}) => ({
    id: 'x1',
    from: PEER,
    sentAt: Date.now() - 1000,
    text: 'hello over xmtp',
    ...extra,
  });

  it('adds a saved message to the session traffic, a duplicate only once', async () => {
    resetTraffic();

    await receiveXMTPMessage(incoming());
    await receiveXMTPMessage(incoming());

    expect(useTraffic.getState().receivedBytes).toBe('hello over xmtp'.length);
  });

  it('stores a message in the existing chat for that address', async () => {
    await receiveXMTPMessage(incoming());

    expect(messagesIn('xmtp-chat')).toHaveLength(1);
    expect(messagesIn('xmtp-chat')[0]).toMatchObject({
      id: 'xmtp-x1',
      text: 'hello over xmtp',
      senderId: PEER,
      status: 'sent',
    });
    expect(insertSpy).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'xmtp-x1', chatId: 'xmtp-chat' }),
    );
    const chat = useChatStore.getState().chats.find(c => c.id === 'xmtp-chat');
    expect(chat?.lastMessage).toBe('hello over xmtp');
    expect(chat?.unreadCount).toBe(1);
  });

  it('matches the address regardless of letter case', async () => {
    await receiveXMTPMessage(
      incoming({ from: PEER.toUpperCase().replace('0X', '0x') }),
    );
    expect(useChatStore.getState().chats).toHaveLength(2);
    expect(messagesIn('xmtp-chat')).toHaveLength(1);
  });

  it('creates a chat on first contact', async () => {
    const stranger = '0x2222222222222222222222222222222222222222';

    await receiveXMTPMessage(incoming({ from: stranger }));

    const chat = useChatStore
      .getState()
      .chats.find(c => c.peerAddress === stranger);
    expect(chat).toBeDefined();
    expect(chat?.name).toBe('0x2222…2222');
    expect(messagesIn(chat!.id)).toHaveLength(1);
  });

  it('drops a message delivered twice', async () => {
    await receiveXMTPMessage(incoming());
    await receiveXMTPMessage(incoming());

    expect(messagesIn('xmtp-chat')).toHaveLength(1);
    expect(insertSpy).toHaveBeenCalledTimes(1);
  });

  it('ignores empty and id-less messages', async () => {
    await receiveXMTPMessage(incoming({ text: '   ' }));
    await receiveXMTPMessage(incoming({ id: '' }));
    await receiveXMTPMessage(incoming({ id: 'x'.repeat(200) }));
    await receiveXMTPMessage(incoming({ text: undefined }));

    expect(insertSpy).not.toHaveBeenCalled();
  });

  it('never stamps a message from the future', async () => {
    await receiveXMTPMessage(incoming({ sentAt: Date.now() + 10 * 3600_000 }));

    expect(messagesIn('xmtp-chat')[0].timestamp).toBeLessThanOrEqual(
      Date.now(),
    );
  });

  it('keeps the sender time of an old message', async () => {
    await receiveXMTPMessage(incoming({ sentAt: 1_600_000_000_000 }));
    expect(messagesIn('xmtp-chat')[0].timestamp).toBe(1_600_000_000_000);
  });

  it('truncates a very long text instead of losing it', async () => {
    await receiveXMTPMessage(incoming({ text: 'a'.repeat(50_000) }));
    expect(messagesIn('xmtp-chat')[0].text).toHaveLength(16384);
  });

  it('saves an inline attachment as a media message', async () => {
    await receiveXMTPMessage(
      incoming({
        text: undefined,
        attachment: {
          filename: '../../evil/photo.png',
          mimeType: 'image/png',
          data: 'QUJDRA==',
        },
      }),
    );

    expect(saveBase64).toHaveBeenCalledWith('photo.png', 'QUJDRA==');
    expect(messagesIn('xmtp-chat')[0]).toMatchObject({
      text: '',
      mediaUrl: 'file:///data/documents/media/in-photo.png',
      mediaKind: 'image',
      mediaName: 'photo.png',
      mediaMime: 'image/png',
      mediaSize: 4,
    });
    expect(
      useChatStore.getState().chats.find(c => c.id === 'xmtp-chat')
        ?.lastMessage,
    ).toBe('Фото');
  });

  it('does not store an oversized attachment', async () => {
    await receiveXMTPMessage(
      incoming({
        text: undefined,
        attachment: {
          filename: 'huge.bin',
          mimeType: 'application/octet-stream',
          data: 'A'.repeat(2_000_000),
        },
      }),
    );

    expect(saveBase64).not.toHaveBeenCalled();
    expect(messagesIn('xmtp-chat')[0].mediaUrl).toBeUndefined();
    expect(messagesIn('xmtp-chat')[0].text).toContain('huge.bin');
  });

  it('keeps the message as text when the file cannot be saved', async () => {
    (saveBase64 as jest.Mock).mockRejectedValueOnce(new Error('disk full'));

    await receiveXMTPMessage(
      incoming({
        text: undefined,
        attachment: {
          filename: 'a.pdf',
          mimeType: 'application/pdf',
          data: 'QUJD',
        },
      }),
    );

    expect(messagesIn('xmtp-chat')[0].text).toContain('a.pdf');
    expect(messagesIn('xmtp-chat')[0].mediaUrl).toBeUndefined();
  });

  it('tells about an external attachment without downloading it', async () => {
    await receiveXMTPMessage(
      incoming({
        text: undefined,
        externalAttachment: { filename: 'big.zip' },
      }),
    );

    expect(messagesIn('xmtp-chat')[0].text).toContain('big.zip');
    expect(messagesIn('xmtp-chat')[0].mediaUrl).toBeUndefined();
    expect(saveBase64).not.toHaveBeenCalled();
  });
});

describe('receiving over XMTP', () => {
  const listen = XMTPService.listenForMessages as jest.Mock;
  const stopStream = jest.fn();

  beforeEach(() => {
    stopReceivingXMTP();
    stopStream.mockReset();
    listen.mockReset();
    listen.mockResolvedValue(stopStream);
  });

  it('starts the stream once and feeds messages into the store', async () => {
    await startReceivingXMTP();
    await startReceivingXMTP();

    expect(listen).toHaveBeenCalledTimes(1);
    const [client, callback, since] = listen.mock.calls[0];
    expect(client).toBe(xmtpClient);
    expect(since).toBe(0);

    callback({ id: 'live', from: PEER, sentAt: Date.now(), text: 'live!' });
    await new Promise(resolve => setImmediate(resolve));
    expect(messagesIn('xmtp-chat')[0]).toMatchObject({
      id: 'xmtp-live',
      text: 'live!',
    });
  });

  it('catches up from the newest XMTP message it already has', async () => {
    useChatStore.setState({
      messages: {
        'xmtp-chat': [
          {
            id: 'xmtp-a',
            text: 'x',
            senderId: PEER,
            timestamp: 1000,
            status: 'sent',
          },
          {
            id: 'mesh-p-b',
            text: 'y',
            senderId: PEER,
            timestamp: 5000,
            status: 'sent',
          },
          {
            id: 'mesh-z',
            text: 'z',
            senderId: PEER,
            timestamp: 9000,
            status: 'mesh',
          },
          { id: 'msg-me', text: 'm', senderId: 'me', timestamp: 9500 },
        ],
      },
    });

    await startReceivingXMTP();

    expect(listen.mock.calls[0][2]).toBe(5000);
  });

  it('stops listening on request, and can start again', async () => {
    await startReceivingXMTP();
    stopReceivingXMTP();
    expect(stopStream).toHaveBeenCalledTimes(1);

    await startReceivingXMTP();
    expect(listen).toHaveBeenCalledTimes(2);
  });

  it('survives a failed start and tries again later', async () => {
    listen.mockRejectedValueOnce(new Error('offline'));
    await expect(startReceivingXMTP()).resolves.toBeUndefined();

    await startReceivingXMTP();
    expect(listen).toHaveBeenCalledTimes(2);
  });
});

describe('sending unsent messages when the internet returns', () => {
  const m = (
    id: string,
    status: string,
    timestamp: number,
    extra: Record<string, unknown> = {},
  ) => ({
    id,
    text: `text ${id}`,
    senderId: 'me',
    timestamp,
    status,
    ...extra,
  });

  beforeEach(() => {
    xmtpSend.mockResolvedValue('ok');
    setNetwork(true, true);
  });

  const setMessages = (list: unknown[], chatId = 'xmtp-chat') =>
    useChatStore.setState({
      messages: { [chatId]: list as never },
    });
  const statusOf = (id: string) =>
    messagesIn('xmtp-chat').find(message => message.id === id)?.status;

  it('resends failed and mesh messages over XMTP, oldest first', async () => {
    setMessages([
      m('b', 'failed', 20),
      m('a', 'mesh', 10),
      m('c', 'failed', 30),
    ]);

    await flushPendingMessages();

    expect(xmtpSend.mock.calls.map(call => call[2])).toEqual([
      'text a',
      'text b',
      'text c',
    ]);
    expect(['a', 'b', 'c'].map(statusOf)).toEqual(['sent', 'sent', 'sent']);
    expect(statusSpy).toHaveBeenCalledWith('a', 'sent');
  });

  it('never resends a message whose file was removed', async () => {
    setMessages([
      { ...m('a', 'failed', 10), mediaKind: 'image', mediaName: 'a.jpg' },
    ]);

    await flushPendingMessages();

    expect(xmtpSend).not.toHaveBeenCalled();
    expect(statusOf('a')).toBe('failed');
  });

  it('adds what went out to the session traffic', async () => {
    resetTraffic();
    setMessages([m('a', 'failed', 10)]);

    await flushPendingMessages();

    expect(useTraffic.getState().sentBytes).toBe('text a'.length);
  });

  it('counts nothing for a send that failed', async () => {
    resetTraffic();
    setMessages([m('a', 'failed', 10)]);
    xmtpSend.mockRejectedValue(new Error('still down'));

    await flushPendingMessages();

    expect(useTraffic.getState().sentBytes).toBe(0);
  });

  it('leaves a message failed when it fails again', async () => {
    setMessages([m('a', 'failed', 10)]);
    xmtpSend.mockRejectedValue(new Error('still down'));

    await flushPendingMessages();

    expect(statusOf('a')).toBe('failed');
    expect(statusSpy).not.toHaveBeenCalled();
  });

  it('skips what is already delivered, pending, incoming, or has nowhere to go', async () => {
    useChatStore.setState({
      chats: [
        ...useChatStore.getState().chats,
        {
          id: 'saved-messages',
          name: 'Saved',
          lastMessage: '',
          unreadCount: 0,
        },
      ],
      messages: {
        'xmtp-chat': [
          m('sent', 'sent', 1),
          m('pending', 'pending', 2),
          m('read', 'read', 3),
          { ...m('theirs', 'failed', 4), senderId: PEER },
          m('empty', 'failed', 5, { text: '  ' }),
        ] as never,
        'local-chat': [m('noaddr', 'failed', 6)] as never,
        'saved-messages': [m('note', 'failed', 7)] as never,
      },
    });

    await flushPendingMessages();

    expect(xmtpSend).not.toHaveBeenCalled();
  });

  it('resends a small failed file but not one that can never fit', async () => {
    setMessages([
      m('small', 'failed', 10, {
        text: '',
        mediaUrl: 'file:///data/documents/media/1-a.pdf',
        mediaKind: 'file',
        mediaName: 'a.pdf',
        mediaMime: 'application/pdf',
        mediaSize: 5000,
      }),
      m('big', 'failed', 20, {
        text: '',
        mediaUrl: 'file:///data/documents/media/2-b.zip',
        mediaKind: 'file',
        mediaName: 'b.zip',
        mediaSize: 10 * 1024 * 1024 + 1,
      }),
    ]);
    (XMTPService.sendMediaMessage as jest.Mock).mockResolvedValue('ok');

    await flushPendingMessages();

    expect(XMTPService.sendMediaMessage).toHaveBeenCalledTimes(1);
    expect(XMTPService.sendMediaMessage).toHaveBeenCalledWith(
      xmtpClient,
      PEER,
      {
        uri: 'file:///data/documents/media/1-a.pdf',
        name: 'a.pdf',
        mime: 'application/pdf',
        size: 5000,
      },
    );
    expect(statusOf('small')).toBe('sent');
    expect(statusOf('big')).toBe('failed');
  });

  it('does nothing while offline', async () => {
    setNetwork(false, false);
    setMessages([m('a', 'failed', 10)]);

    await flushPendingMessages();

    expect(xmtpSend).not.toHaveBeenCalled();
    expect(statusOf('a')).toBe('failed');
  });

  it('stops when the connection drops mid-way', async () => {
    setMessages([m('a', 'failed', 10), m('b', 'failed', 20)]);
    xmtpSend.mockImplementation(async () => {
      setNetwork(false, false);
      throw new Error('lost');
    });

    await flushPendingMessages();

    expect(xmtpSend).toHaveBeenCalledTimes(1);
  });

  it('runs only one flush at a time', async () => {
    setMessages([m('a', 'failed', 10)]);

    await Promise.all([flushPendingMessages(), flushPendingMessages()]);

    expect(xmtpSend).toHaveBeenCalledTimes(1);
  });
});

describe('connectivity watcher', () => {
  const addListener = NetInfo.addEventListener as jest.Mock;
  const listen = XMTPService.listenForMessages as jest.Mock;
  const stopStream = jest.fn();
  const unsubscribe = jest.fn();

  beforeEach(async () => {
    await stopServices();
    stopStream.mockReset();
    unsubscribe.mockReset();
    listen.mockReset().mockResolvedValue(stopStream);
    addListener.mockReset().mockReturnValue(unsubscribe);
    meshStart.mockResolvedValue(undefined);
    xmtpSend.mockResolvedValue('ok');
    useChatStore.setState({
      messages: {
        'xmtp-chat': [
          {
            id: 'q1',
            text: 'queued',
            senderId: 'me',
            timestamp: 1,
            status: 'failed',
          },
        ],
      },
    });
  });

  const emit = async (
    isConnected: boolean,
    isInternetReachable: boolean | null,
  ) => {
    setNetwork(isConnected, isInternetReachable);
    addListener.mock.calls[0][0]({ isConnected, isInternetReachable });
    await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => setTimeout(resolve, 0));
  };

  it('starts Bluetooth and subscribes once', () => {
    startServices();
    startServices();

    expect(meshStart).toHaveBeenCalledTimes(2);
    expect(addListener).toHaveBeenCalledTimes(1);
  });

  it('starts receiving and resends the queue when the internet appears', async () => {
    startServices();

    await emit(true, true);

    expect(listen).toHaveBeenCalledTimes(1);
    expect(xmtpSend).toHaveBeenCalledWith(xmtpClient, PEER, 'queued', 'q1');
    expect(messagesIn('xmtp-chat')[0].status).toBe('sent');
  });

  it('treats iOS "reachability unknown" as online', async () => {
    startServices();
    await emit(true, null);
    expect(listen).toHaveBeenCalledTimes(1);
  });

  it('stops receiving when the internet goes away', async () => {
    startServices();
    await emit(true, true);

    await emit(false, false);

    expect(stopStream).toHaveBeenCalledTimes(1);
    expect(xmtpSend).toHaveBeenCalledTimes(1);
  });

  it('stopServices unsubscribes, stops the stream and Bluetooth', async () => {
    startServices();
    await emit(true, true);

    await stopServices();

    expect(unsubscribe).toHaveBeenCalled();
    expect(stopStream).toHaveBeenCalled();
    expect(MeshService.stop).toHaveBeenCalled();
  });
});

describe('duplicates between Bluetooth and XMTP', () => {
  const existsSpy = () => jest.spyOn(DatabaseService, 'messageExists');
  const viaMesh = (id = 'msg-1-abc', text = 'hi there') => ({
    from: PEER,
    id,
    text,
    timestamp: Date.now(),
    hopCount: 0,
  });
  const viaXMTP = (extra: Record<string, unknown> = {}) => ({
    id: 'xmtp-own-id',
    senderMessageId: 'msg-1-abc',
    from: PEER,
    sentAt: Date.now(),
    text: 'hi there',
    ...extra,
  });

  it('stores both kinds under the same id format', () => {
    expect(senderMessageId(PEER.toUpperCase().replace('0X', '0x'), 'a')).toBe(
      `mesh-${PEER}-a`,
    );
  });

  it('ignores the XMTP copy of a message that already came by Bluetooth', async () => {
    await receiveMeshMessage(viaMesh());
    expect(messagesIn('xmtp-chat')).toHaveLength(1);

    await receiveXMTPMessage(viaXMTP());

    expect(messagesIn('xmtp-chat')).toHaveLength(1);
    expect(messagesIn('xmtp-chat')[0].status).toBe('mesh');
    expect(insertSpy).toHaveBeenCalledTimes(1);
    expect(
      useChatStore.getState().chats.find(c => c.id === 'xmtp-chat')
        ?.unreadCount,
    ).toBe(1);
  });

  it('ignores the Bluetooth copy of a message that already came by XMTP', async () => {
    await receiveXMTPMessage(viaXMTP());
    expect(messagesIn('xmtp-chat')[0].id).toBe(`mesh-${PEER}-msg-1-abc`);

    await receiveMeshMessage(viaMesh());

    expect(messagesIn('xmtp-chat')).toHaveLength(1);
    expect(messagesIn('xmtp-chat')[0].status).toBe('sent');
    expect(insertSpy).toHaveBeenCalledTimes(1);
  });

  it('ignores the XMTP copy delivered twice (catch-up after restart)', async () => {
    await receiveXMTPMessage(viaXMTP());
    await receiveXMTPMessage(viaXMTP({ id: 'another-xmtp-id' }));

    expect(messagesIn('xmtp-chat')).toHaveLength(1);
  });

  it('asks SQLite too, so a message missing from memory is still caught', async () => {
    const exists = existsSpy().mockResolvedValue(true);

    await receiveXMTPMessage(viaXMTP());
    await receiveMeshMessage(viaMesh('other'));

    expect(exists).toHaveBeenCalledWith(`mesh-${PEER}-msg-1-abc`);
    expect(exists).toHaveBeenCalledWith(`mesh-${PEER}-other`);
    expect(insertSpy).not.toHaveBeenCalled();
  });

  it('does not create a chat for a message it already has', async () => {
    const stranger = '0x3333333333333333333333333333333333333333';
    existsSpy().mockResolvedValue(true);
    const before = useChatStore.getState().chats.length;

    await receiveXMTPMessage(viaXMTP({ from: stranger }));

    expect(useChatStore.getState().chats.length).toBe(before);
    expect(insertSpy).not.toHaveBeenCalled();
  });

  it('keeps messages that merely look alike', async () => {
    await receiveMeshMessage(viaMesh('msg-1-abc', 'same words'));

    await receiveXMTPMessage(
      viaXMTP({ senderMessageId: 'msg-2-def', text: 'same words' }),
    );
    await receiveXMTPMessage(
      viaXMTP({
        id: 'plain-1',
        senderMessageId: undefined,
        text: 'same words',
      }),
    );

    expect(messagesIn('xmtp-chat')).toHaveLength(3);
  });

  it("does not let one sender overwrite another sender's message id", async () => {
    const other = '0x4444444444444444444444444444444444444444';
    await receiveMeshMessage(viaMesh());

    await receiveXMTPMessage(viaXMTP({ from: other }));

    const ids = useChatStore
      .getState()
      .chats.flatMap(chat => messagesIn(chat.id).map(m => m.id));
    expect(ids).toEqual(
      expect.arrayContaining([
        `mesh-${PEER}-msg-1-abc`,
        `mesh-${other}-msg-1-abc`,
      ]),
    );
  });

  it('drops an oversized sender message id', async () => {
    await receiveXMTPMessage(viaXMTP({ senderMessageId: 'x'.repeat(200) }));
    expect(insertSpy).not.toHaveBeenCalled();
  });

  it('resending a mesh message over XMTP carries its id, so the peer can drop the copy', async () => {
    setNetwork(true, true);
    xmtpSend.mockResolvedValue('ok');
    useChatStore.setState({
      messages: {
        'xmtp-chat': [
          {
            id: 'msg-1-abc',
            text: 'hi there',
            senderId: 'me',
            timestamp: 1,
            status: 'mesh',
          },
        ],
      },
    });

    await flushPendingMessages();

    expect(xmtpSend).toHaveBeenCalledWith(
      xmtpClient,
      PEER,
      'hi there',
      'msg-1-abc',
    );
  });
});

describe('races and edge cases', () => {
  const addListener = NetInfo.addEventListener as jest.Mock;
  const listen = XMTPService.listenForMessages as jest.Mock;
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));

  const emit = async (isConnected: boolean) => {
    setNetwork(isConnected, isConnected);
    addListener.mock.calls[0][0]({
      isConnected,
      isInternetReachable: isConnected,
    });
    await tick();
    await tick();
  };

  const failedMessage = (id: string, timestamp: number) => ({
    id,
    text: id,
    senderId: 'me',
    timestamp,
    status: 'failed' as const,
  });

  describe('XMTP stream lifecycle', () => {
    let appStateHandler: (state: string) => void;
    const removeAppState = jest.fn();

    beforeEach(async () => {
      await stopServices();
      addListener.mockReset().mockReturnValue(jest.fn());
      jest
        .spyOn(AppState, 'addEventListener')
        .mockImplementation((_type, handler) => {
          appStateHandler = handler as (state: string) => void;
          return { remove: removeAppState };
        });
      (AppState as { currentState: string }).currentState = 'active';
      meshStart.mockResolvedValue(undefined);
    });

    it('shuts down a stream that finished starting after the phone went offline', async () => {
      const stop = jest.fn();
      let finishStart: (stop: () => void) => void = () => {};
      listen.mockReset().mockReturnValue(
        new Promise(resolve => {
          finishStart = resolve;
        }),
      );
      startServices();

      await emit(true); // стрим запускается, но медленно
      await emit(false); // ...а соединение тем временем пропадает
      finishStart(stop);
      await tick();

      expect(stop).toHaveBeenCalledTimes(1);
      // Снова онлайн: открыт новый стрим, старый не остался висеть.
      listen.mockReset().mockResolvedValue(jest.fn());
      await emit(true);
      expect(listen).toHaveBeenCalledTimes(1);
    });

    it('pauses Bluetooth and the XMTP stream in the background and resumes them', async () => {
      const stop = jest.fn();
      listen.mockReset().mockResolvedValue(stop);
      startServices();
      await emit(true);
      expect(listen).toHaveBeenCalledTimes(1);
      meshStart.mockClear();

      appStateHandler('background');
      await tick();
      expect(stop).toHaveBeenCalledTimes(1);
      expect(MeshService.stop).toHaveBeenCalled();

      appStateHandler('active');
      await tick();
      await tick();
      expect(meshStart).toHaveBeenCalledTimes(1);
      expect(listen).toHaveBeenCalledTimes(2);
    });

    it('keeps Bluetooth on in the background on Android, but not the XMTP stream', async () => {
      const platform = Platform as { OS: string };
      const originalOS = platform.OS;
      platform.OS = 'android';
      try {
        const stop = jest.fn();
        listen.mockReset().mockResolvedValue(stop);
        startServices();
        await emit(true);
        (MeshService.stop as jest.Mock).mockClear();

        appStateHandler('background');
        await tick();

        expect(MeshService.stop).not.toHaveBeenCalled();
        expect(stop).toHaveBeenCalledTimes(1);
      } finally {
        platform.OS = originalOS;
      }
    });

    it('does not start receiving while in the background, even when the internet appears', async () => {
      (AppState as { currentState: string }).currentState = 'background';
      listen.mockReset().mockResolvedValue(jest.fn());
      meshStart.mockClear();
      startServices();

      await emit(true);

      expect(listen).not.toHaveBeenCalled();
      expect(meshStart).not.toHaveBeenCalled();
    });

    it('treats iOS "inactive" as still in the foreground', async () => {
      listen.mockReset().mockResolvedValue(jest.fn());
      startServices();
      await emit(true);
      (MeshService.stop as jest.Mock).mockClear();
      appStateHandler('inactive');
      await tick();
      expect(MeshService.stop).not.toHaveBeenCalled();
    });

    it('removes the app-state listener when services stop', async () => {
      startServices();
      await stopServices();
      expect(removeAppState).toHaveBeenCalled();
    });
  });

  describe('retry queue', () => {
    it('runs again for messages that failed while a flush was already running', async () => {
      let release: () => void = () => {};
      xmtpSend.mockReset();
      xmtpSend.mockImplementationOnce(
        () =>
          new Promise(resolve => {
            release = () => resolve('ok');
          }),
      );
      xmtpSend.mockResolvedValue('ok');
      useChatStore.setState({
        messages: { 'xmtp-chat': [failedMessage('first', 1)] },
      });

      const running = flushPendingMessages();
      await tick();
      // Появляется новая ошибка, и соединение «возвращается» посреди flush.
      useChatStore.setState({
        messages: {
          'xmtp-chat': [failedMessage('first', 1), failedMessage('second', 2)],
        },
      });
      const second = flushPendingMessages();
      release();
      await Promise.all([running, second]);

      const sentIds = xmtpSend.mock.calls.map(call => call[3]);
      expect(sentIds).toContain('second');
    });

    it('keeps going when one message status cannot be saved', async () => {
      statusSpy.mockRejectedValueOnce(new Error('disk full'));
      useChatStore.setState({
        messages: {
          'xmtp-chat': [failedMessage('a', 1), failedMessage('b', 2)],
        },
      });

      await flushPendingMessages();

      expect(xmtpSend.mock.calls.map(call => call[3])).toEqual(['a', 'b']);
    });
  });

  it('does not report a sent message as unsent when only the status write fails', async () => {
    statusSpy.mockRejectedValueOnce(new Error('disk full'));

    await expect(sendMessage('xmtp-chat', 'hello')).resolves.toBe('sent');

    expect(messagesIn('xmtp-chat')[0].status).toBe('sent');
  });

  it('rejects an empty or blank message without saving anything', async () => {
    await expect(sendMessage('xmtp-chat', '   ')).rejects.toThrow('empty');
    expect(insertSpy).not.toHaveBeenCalled();
    expect(xmtpSend).not.toHaveBeenCalled();
  });

  describe('files', () => {
    const picked: PickedMedia = {
      uri: 'file:///cache/a.pdf',
      name: 'a.pdf',
      mime: 'application/pdf',
      size: 1000,
      kind: 'file',
    };

    it('deletes the copied file when the message cannot be saved', async () => {
      insertSpy.mockRejectedValueOnce(new Error('disk full'));

      await expect(sendMediaMessage('xmtp-chat', picked)).rejects.toThrow(
        'disk full',
      );

      expect(deleteMedia).toHaveBeenCalledWith(
        'file:///data/documents/media/1-a.pdf',
      );
      expect(xmtpSend).not.toHaveBeenCalled();
    });

    it('ends as failed, not thrown, when the upload to XMTP fails', async () => {
      (XMTPService.sendMediaMessage as jest.Mock).mockRejectedValueOnce(
        new Error('network'),
      );

      await expect(sendMediaMessage('xmtp-chat', picked)).resolves.toBe(
        'failed',
      );
    });

    it('replaces a hostile MIME type from a peer', async () => {
      const incoming = (mimeType: string, id: string) => ({
        id,
        from: PEER,
        sentAt: 1,
        attachment: { filename: 'x.bin', mimeType, data: 'AAAA' },
      });

      await receiveXMTPMessage(incoming('x'.repeat(5000), 'm1'));
      await receiveXMTPMessage(incoming('image/png', 'm2'));

      const [hostile, fine] = messagesIn('xmtp-chat');
      expect(hostile.mediaMime).toBe('application/octet-stream');
      expect(fine.mediaMime).toBe('image/png');
    });

    it('deletes a received attachment that could not be stored in the database', async () => {
      insertSpy.mockRejectedValueOnce(new Error('disk full'));

      await expect(
        receiveXMTPMessage({
          id: 'm1',
          from: PEER,
          sentAt: 1,
          attachment: {
            filename: 'x.png',
            mimeType: 'image/png',
            data: 'AAAA',
          },
        }),
      ).rejects.toThrow('disk full');

      expect(deleteMedia).toHaveBeenCalledWith(
        'file:///data/documents/media/in-x.png',
      );
    });
  });
});
