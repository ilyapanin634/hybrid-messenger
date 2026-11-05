// Оптимистичный UI: отправленное сообщение появляется на экране раньше, чем
// ответят SQLite и сеть; `sent` оно становится только после того, как сеть его приняла.
import NetInfo from '@react-native-community/netinfo';
import {
  storeReady,
  useChatStore,
  type Message,
} from '../src/store/useChatStore';
import { DatabaseService } from '../src/services/DatabaseService';
import * as XMTPService from '../src/services/XMTPService';
import { sendMediaMessage, sendMessage } from '../src/MessengerService';

jest.mock('../src/services/XMTPService', () => ({
  initializeXMTP: jest.fn(),
  sendMessage: jest.fn(),
  sendMediaMessage: jest.fn(),
  listenForMessages: jest.fn(),
  syncHistory: jest.fn(),
  MAX_INLINE_ATTACHMENT_BYTES: 700 * 1024,
}));

jest.mock('../src/services/MeshService', () => ({
  start: jest.fn(),
  stop: jest.fn(async () => {}),
  sendMessage: jest.fn(),
  forgetQueuedMessage: jest.fn(async () => {}),
}));

jest.mock('../src/services/MediaService', () => ({
  ...jest.requireActual('../src/services/MediaService'),
  persistMedia: jest.fn(async (media: { name: string }) => ({
    ...media,
    uri: `file:///data/documents/media/1-${media.name}`,
  })),
  deleteMedia: jest.fn(async () => {}),
}));

const PEER = '0x1111111111111111111111111111111111111111';

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
};
const deferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const flush = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
};

const messagesIn = (chatId: string) =>
  useChatStore.getState().messages[chatId] ?? [];

let insert: jest.SpyInstance;

// Первый hydrate() заменяет чаты в памяти: дожидаемся его, иначе он затрёт
// состояние, которое готовит тест.
beforeAll(() => storeReady);

beforeEach(() => {
  jest.clearAllMocks();
  useChatStore.setState({
    chats: [
      {
        id: 'chat-a',
        name: 'Alice',
        lastMessage: 'earlier',
        unreadCount: 0,
        peerAddress: PEER,
      },
    ],
    messages: { 'chat-a': [] },
    hasMoreMessages: { 'chat-a': true },
    loadingOlder: {},
    currentChatId: null,
  });
  insert = jest.spyOn(DatabaseService, 'insertMessage');
  jest.spyOn(DatabaseService, 'updateMessageStatus').mockResolvedValue();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  (XMTPService.initializeXMTP as jest.Mock).mockResolvedValue({
    client: {},
    address: '0xme',
  });
  (NetInfo.fetch as jest.Mock).mockResolvedValue({
    isConnected: true,
    isInternetReachable: true,
  });
});

afterEach(() => jest.restoreAllMocks());

describe('MessengerService.sendMessage', () => {
  it('shows the message as pending before SQLite and the network answer', async () => {
    const saved = deferred<void>();
    const network = deferred<string>();
    insert.mockReturnValue(saved.promise);
    (XMTPService.sendMessage as jest.Mock).mockReturnValue(network.promise);

    const result = sendMessage('chat-a', 'Привет');

    // Сразу на экране, ещё pending, в сеть ничего не ушло.
    expect(messagesIn('chat-a')).toHaveLength(1);
    expect(messagesIn('chat-a')[0]).toMatchObject({
      text: 'Привет',
      status: 'pending',
      senderId: 'me',
    });
    expect(useChatStore.getState().chats[0].lastMessage).toBe('Привет');
    expect(XMTPService.sendMessage).not.toHaveBeenCalled();

    // Сохранено: теперь уходит в сеть и пока остаётся pending.
    saved.resolve();
    await flush();
    expect(XMTPService.sendMessage).toHaveBeenCalledTimes(1);
    expect(messagesIn('chat-a')[0].status).toBe('pending');

    // В `sent` его переводит только успешный ответ сети.
    network.resolve('xmtp-id');
    expect(await result).toBe('sent');
    expect(messagesIn('chat-a')[0].status).toBe('sent');
  });

  it('marks it failed (not sent) when the network refuses', async () => {
    insert.mockResolvedValue(undefined);
    (XMTPService.sendMessage as jest.Mock).mockRejectedValue(
      new Error('XMTP down'),
    );
    const MeshService = require('../src/services/MeshService');
    MeshService.sendMessage.mockRejectedValue(new Error('Bluetooth is off'));

    expect(await sendMessage('chat-a', 'Привет')).toBe('failed');
    expect(messagesIn('chat-a')[0].status).toBe('failed');
  });

  it('takes the message back off the screen and sends nothing if saving fails', async () => {
    insert.mockRejectedValue(new Error('disk full'));

    const result = sendMessage('chat-a', 'Привет');
    expect(messagesIn('chat-a')).toHaveLength(1);

    await expect(result).rejects.toThrow('disk full');
    expect(messagesIn('chat-a')).toHaveLength(0);
    // Превью чата возвращается к прежнему.
    expect(useChatStore.getState().chats[0].lastMessage).toBe('earlier');
    expect(XMTPService.sendMessage).not.toHaveBeenCalled();
  });
});

describe('MessengerService.sendMediaMessage', () => {
  it('shows a file as pending before it is saved and sent', async () => {
    const saved = deferred<void>();
    insert.mockReturnValue(saved.promise);
    (XMTPService.sendMediaMessage as jest.Mock).mockResolvedValue('id');

    const result = sendMediaMessage('chat-a', {
      uri: 'file:///picker/a.pdf',
      name: 'a.pdf',
      mime: 'application/pdf',
      size: 1000,
      kind: 'file',
    });
    await flush();

    expect(messagesIn('chat-a')[0]).toMatchObject({
      mediaName: 'a.pdf',
      status: 'pending',
    });
    expect(XMTPService.sendMediaMessage).not.toHaveBeenCalled();

    saved.resolve();
    expect(await result).toBe('sent');
    expect(messagesIn('chat-a')[0].status).toBe('sent');
  });
});

describe('store: optimistic addMessage', () => {
  const message = (id: string): Message => ({
    id,
    text: id,
    senderId: 'me',
    timestamp: 1,
    status: 'pending',
  });

  it('does not count unsaved messages in the pagination offset', async () => {
    const saved = deferred<void>();
    insert.mockReturnValue(saved.promise);
    const page = jest
      .spyOn(DatabaseService, 'getMessagesForChatPaginated')
      .mockResolvedValue([]);
    useChatStore.setState({
      messages: { 'chat-a': [message('saved-1'), message('saved-2')] },
    });

    const adding = useChatStore
      .getState()
      .addMessage('chat-a', message('new'), { optimistic: true });
    await useChatStore.getState().loadOlderMessages('chat-a');

    // В памяти 3, но в SQLite из них только 2.
    expect(page).toHaveBeenCalledWith('chat-a', 50, 2);
    saved.resolve();
    await adding;
  });

  it('a normal addMessage still saves first and shows afterwards', async () => {
    const saved = deferred<void>();
    insert.mockReturnValue(saved.promise);

    const adding = useChatStore.getState().addMessage('chat-a', message('m'));
    expect(messagesIn('chat-a')).toHaveLength(0);

    saved.resolve();
    await adding;
    expect(messagesIn('chat-a')).toHaveLength(1);
  });

  it('a rollback keeps messages that arrived meanwhile', async () => {
    const saved = deferred<void>();
    insert.mockReturnValueOnce(saved.promise).mockResolvedValue(undefined);

    const adding = useChatStore
      .getState()
      .addMessage('chat-a', message('mine'), { optimistic: true });
    await useChatStore
      .getState()
      .addMessage('chat-a', { ...message('theirs'), senderId: PEER });
    saved.reject(new Error('disk full'));

    await expect(adding).rejects.toThrow('disk full');
    expect(messagesIn('chat-a').map(m => m.id)).toEqual(['theirs']);
    expect(useChatStore.getState().chats[0].lastMessage).toBe('theirs');
  });
});

describe('store races (audit)', () => {
  const mine = (id: string): Message => ({
    id,
    text: id,
    senderId: 'me',
    timestamp: 1,
    status: 'pending',
  });

  it('a delete waits for the optimistic save, so the message cannot come back', async () => {
    const saved = deferred<void>();
    insert.mockReturnValue(saved.promise);
    const order: string[] = [];
    saved.promise.then(() => order.push('insert'));
    jest
      .spyOn(DatabaseService, 'deleteMessage')
      .mockImplementation(async () => {
        order.push('delete');
      });

    const adding = useChatStore
      .getState()
      .addMessage('chat-a', mine('m'), { optimistic: true });
    const deleting = useChatStore.getState().deleteMessage('chat-a', 'm');
    await flush();
    expect(order).toEqual([]);

    saved.resolve();
    await Promise.all([adding, deleting]);

    expect(order).toEqual(['insert', 'delete']);
    expect(messagesIn('chat-a')).toHaveLength(0);
  });

  it('a delete still goes ahead when the optimistic save failed', async () => {
    const saved = deferred<void>();
    insert.mockReturnValue(saved.promise);
    const remove = jest
      .spyOn(DatabaseService, 'deleteMessage')
      .mockResolvedValue();

    const adding = useChatStore
      .getState()
      .addMessage('chat-a', mine('m'), { optimistic: true });
    const deleting = useChatStore.getState().deleteMessage('chat-a', 'm');
    saved.reject(new Error('disk full'));

    await expect(adding).rejects.toThrow('disk full');
    await deleting;
    expect(remove).toHaveBeenCalled();
  });

  it('exposes the first hydrate as a promise that never rejects', async () => {
    await expect(storeReady).resolves.toBeUndefined();
  });
});
