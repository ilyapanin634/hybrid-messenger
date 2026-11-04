import { DatabaseService } from '../src/services/DatabaseService';
import {
  MESSAGE_PAGE_SIZE,
  useChatStore,
  type Message,
} from '../src/store/useChatStore';

// Импорт стора запускает hydrate(), сначала даём ему закончить.
beforeAll(() => new Promise(resolve => setImmediate(resolve)));

// Сообщения m<from>..m<to>, от старых к новым, как страница из базы.
const range = (from: number, to: number): Message[] =>
  Array.from({ length: to - from + 1 }, (_, index) => ({
    id: `m${from + index}`,
    chatId: 'c1',
    text: `message ${from + index}`,
    senderId: 'peer',
    timestamp: from + index,
  }));

let pageSpy: jest.SpyInstance;

beforeEach(() => {
  pageSpy = jest.spyOn(DatabaseService, 'getMessagesForChatPaginated');
  useChatStore.setState({
    chats: [{ id: 'c1', name: 'Alice', lastMessage: '', unreadCount: 0 }],
    messages: { c1: range(151, 200) },
    hasMoreMessages: { c1: true },
    loadingOlder: {},
  });
});

afterEach(() => jest.restoreAllMocks());

describe('hydrate', () => {
  it('keeps only the latest page of every chat in memory', async () => {
    jest.spyOn(DatabaseService, 'init').mockResolvedValue();
    jest.spyOn(DatabaseService, 'getAllChats').mockResolvedValue([
      { id: 'c1', name: 'Alice', lastMessage: '', unreadCount: 0 },
      { id: 'c2', name: 'Bob', lastMessage: '', unreadCount: 0 },
    ]);
    pageSpy.mockImplementation(async chatId =>
      chatId === 'c1' ? range(1, MESSAGE_PAGE_SIZE) : range(1, 3),
    );

    await useChatStore.getState().hydrate();

    expect(pageSpy).toHaveBeenCalledWith('c1', 50, 0);
    expect(pageSpy).toHaveBeenCalledWith('c2', 50, 0);
    const state = useChatStore.getState();
    expect(state.messages.c1).toHaveLength(50);
    expect(state.hasMoreMessages).toEqual({ c1: true, c2: false });
  });
});

describe('loadOlderMessages', () => {
  it('asks for the next page at an offset equal to what is loaded', async () => {
    pageSpy.mockResolvedValue(range(101, 150));

    await useChatStore.getState().loadOlderMessages('c1');

    expect(pageSpy).toHaveBeenCalledWith('c1', 50, 50);
  });

  it('moves the offset forward with every page', async () => {
    pageSpy
      .mockResolvedValueOnce(range(101, 150))
      .mockResolvedValueOnce(range(51, 100));

    await useChatStore.getState().loadOlderMessages('c1');
    await useChatStore.getState().loadOlderMessages('c1');

    expect(pageSpy.mock.calls.map(call => call[2])).toEqual([50, 100]);
    expect(useChatStore.getState().messages.c1).toHaveLength(150);
  });

  it('puts the older page in front, keeping the order', async () => {
    pageSpy.mockResolvedValue(range(101, 150));

    await useChatStore.getState().loadOlderMessages('c1');

    const ids = useChatStore.getState().messages.c1.map(m => m.id);
    expect(ids[0]).toBe('m101');
    expect(ids[ids.length - 1]).toBe('m200');
    expect(ids).toHaveLength(100);
  });

  it('counts messages that arrived meanwhile in the offset', async () => {
    useChatStore.setState({
      messages: { c1: [...range(151, 200), ...range(201, 203)] },
    });
    pageSpy.mockResolvedValue(range(101, 150));

    await useChatStore.getState().loadOlderMessages('c1');

    expect(pageSpy).toHaveBeenCalledWith('c1', 50, 53);
  });

  it('stops asking once a short page shows the history ended', async () => {
    pageSpy.mockResolvedValue(range(141, 150)); // осталось всего 10

    await useChatStore.getState().loadOlderMessages('c1');
    expect(useChatStore.getState().hasMoreMessages.c1).toBe(false);

    await useChatStore.getState().loadOlderMessages('c1');
    expect(pageSpy).toHaveBeenCalledTimes(1);
  });

  it('does not load twice at once', async () => {
    let finish!: (page: Message[]) => void;
    pageSpy.mockReturnValue(
      new Promise<Message[]>(resolve => (finish = resolve)),
    );

    const first = useChatStore.getState().loadOlderMessages('c1');
    await useChatStore.getState().loadOlderMessages('c1');
    finish(range(101, 150));
    await first;

    expect(pageSpy).toHaveBeenCalledTimes(1);
    expect(useChatStore.getState().loadingOlder.c1).toBe(false);
  });

  it('never duplicates a message that is already loaded', async () => {
    pageSpy.mockResolvedValue(range(150, 199)); // пересекается с m150..m199

    await useChatStore.getState().loadOlderMessages('c1');

    const ids = useChatStore.getState().messages.c1.map(m => m.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('lets the next attempt run after a database error', async () => {
    pageSpy.mockRejectedValueOnce(new Error('disk I/O error'));
    await expect(
      useChatStore.getState().loadOlderMessages('c1'),
    ).rejects.toThrow('disk I/O error');
    expect(useChatStore.getState().loadingOlder.c1).toBe(false);

    pageSpy.mockResolvedValueOnce(range(101, 150));
    await useChatStore.getState().loadOlderMessages('c1');

    expect(useChatStore.getState().messages.c1).toHaveLength(100);
  });
});
