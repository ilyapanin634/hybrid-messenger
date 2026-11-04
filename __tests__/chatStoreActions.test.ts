import { DatabaseService } from '../src/services/DatabaseService';
import { useChatStore, type Message } from '../src/store/useChatStore';

const msg = (id: string, text: string, senderId = 'peer'): Message => ({
  id,
  chatId: 'c1',
  text,
  senderId,
  timestamp: Number(id.replace(/\D/g, '')) || 1,
});

// Импорт стора запускает hydrate(); сначала дожидаемся его.
beforeAll(() => new Promise(resolve => setImmediate(resolve)));

let deleteSpy: jest.SpyInstance;
let unreadSpy: jest.SpyInstance;
let insertSpy: jest.SpyInstance;

beforeEach(() => {
  deleteSpy = jest
    .spyOn(DatabaseService, 'deleteMessage')
    .mockResolvedValue(undefined);
  unreadSpy = jest
    .spyOn(DatabaseService, 'setUnreadCount')
    .mockResolvedValue(undefined);
  insertSpy = jest
    .spyOn(DatabaseService, 'insertMessage')
    .mockResolvedValue(undefined);
  useChatStore.setState({
    chats: [
      { id: 'c1', name: 'Alice', lastMessage: 'second', unreadCount: 3 },
      { id: 'c2', name: 'Bob', lastMessage: 'x', unreadCount: 1 },
    ],
    messages: {
      c1: [msg('m1', 'first'), msg('m2', 'second')],
      c2: [msg('m3', 'x')],
    },
    currentChatId: null,
    hiddenRead: false,
  });
});

afterEach(() => jest.restoreAllMocks());

describe('deleteMessage', () => {
  it('removes the message from SQLite and from the store', async () => {
    await useChatStore.getState().deleteMessage('c1', 'm1');

    expect(deleteSpy).toHaveBeenCalledWith('c1', 'm1', 'second');
    expect(useChatStore.getState().messages.c1.map(m => m.id)).toEqual(['m2']);
    expect(useChatStore.getState().messages.c2).toHaveLength(1);
  });

  it('moves the chat preview back to the previous message', async () => {
    await useChatStore.getState().deleteMessage('c1', 'm2');

    const chat = useChatStore.getState().chats.find(c => c.id === 'c1');
    expect(chat?.lastMessage).toBe('first');
  });

  it('clears the preview when the last message is deleted', async () => {
    await useChatStore.getState().deleteMessage('c2', 'm3');

    const chat = useChatStore.getState().chats.find(c => c.id === 'c2');
    expect(chat?.lastMessage).toBe('');
    expect(useChatStore.getState().messages.c2).toEqual([]);
  });

  it('keeps the message on screen when the database delete fails', async () => {
    deleteSpy.mockRejectedValueOnce(new Error('disk full'));

    await expect(
      useChatStore.getState().deleteMessage('c1', 'm1'),
    ).rejects.toThrow('disk full');

    expect(useChatStore.getState().messages.c1).toHaveLength(2);
  });
});

describe('leaving a chat', () => {
  const unread = (id: string) =>
    useChatStore.getState().chats.find(c => c.id === id)?.unreadCount;

  it('counts new messages as unread once no chat is open', async () => {
    useChatStore.getState().setCurrentChat('c1');
    useChatStore.getState().setCurrentChat(null);
    expect(useChatStore.getState().currentChatId).toBeNull();

    await useChatStore.getState().addMessage('c1', {
      id: 'in-1',
      text: 'hi',
      senderId: '0xpeer',
      timestamp: Date.now(),
      status: 'sent',
    });

    // При открытии чата 3 старых прочитаны; считается только новое сообщение.
    expect(unread('c1')).toBe(1);
  });

  it('does not raise the count while that chat is still open', async () => {
    useChatStore.getState().setCurrentChat('c1');

    await useChatStore.getState().addMessage('c1', {
      id: 'in-2',
      text: 'hi',
      senderId: '0xpeer',
      timestamp: Date.now(),
      status: 'sent',
    });

    expect(unread('c1')).toBe(0);
  });
});

describe('hidden read mode', () => {
  const unread = (id: string) =>
    useChatStore.getState().chats.find(c => c.id === id)?.unreadCount;

  it('marks a chat as read when it opens', async () => {
    useChatStore.getState().setCurrentChat('c1');
    await new Promise(resolve => setImmediate(resolve));

    expect(unread('c1')).toBe(0);
    expect(unread('c2')).toBe(1);
    expect(unreadSpy).toHaveBeenCalledWith('c1', 0);
  });

  it('leaves the chat unread while hidden mode is on', async () => {
    useChatStore.getState().setHiddenRead(true);
    useChatStore.getState().setCurrentChat('c1');
    await new Promise(resolve => setImmediate(resolve));

    expect(unread('c1')).toBe(3);
    expect(unreadSpy).not.toHaveBeenCalled();
  });

  it('keeps counting incoming messages in the open chat in hidden mode', async () => {
    useChatStore.getState().setHiddenRead(true);
    useChatStore.getState().setCurrentChat('c1');
    await useChatStore.getState().addMessage('c1', msg('m9', 'new'));

    expect(unread('c1')).toBe(4);
  });

  it('does not count incoming messages in an open chat in normal mode', async () => {
    useChatStore.getState().setCurrentChat('c1');
    await useChatStore.getState().addMessage('c1', msg('m9', 'new'));

    expect(unread('c1')).toBe(0);
  });

  it('does not count your own messages as unread', async () => {
    useChatStore.getState().setHiddenRead(true);
    useChatStore.getState().setCurrentChat('c1');
    await useChatStore.getState().addMessage('c1', msg('m9', 'mine', 'me'));

    expect(unread('c1')).toBe(3);
    expect(insertSpy).toHaveBeenCalled();
  });

  it('reads the open chat when hidden mode is switched off', async () => {
    useChatStore.getState().setHiddenRead(true);
    useChatStore.getState().setCurrentChat('c1');
    useChatStore.getState().setHiddenRead(false);
    await new Promise(resolve => setImmediate(resolve));

    expect(unread('c1')).toBe(0);
    expect(unreadSpy).toHaveBeenCalledWith('c1', 0);
  });
});

describe('archive', () => {
  it('persists the flag and updates the chat', async () => {
    const spy = jest
      .spyOn(DatabaseService, 'setChatArchived')
      .mockResolvedValue(undefined);

    await useChatStore.getState().setChatArchived('c1', true);

    expect(spy).toHaveBeenCalledWith('c1', true);
    const chats = useChatStore.getState().chats;
    expect(chats.find(c => c.id === 'c1')?.isArchived).toBe(true);
    expect(chats.find(c => c.id === 'c2')?.isArchived).toBeUndefined();

    await useChatStore.getState().setChatArchived('c1', false);
    expect(
      useChatStore.getState().chats.find(c => c.id === 'c1')?.isArchived,
    ).toBe(false);
  });

  it('leaves the chat alone when the database write fails', async () => {
    jest
      .spyOn(DatabaseService, 'setChatArchived')
      .mockRejectedValue(new Error('locked'));

    await expect(
      useChatStore.getState().setChatArchived('c1', true),
    ).rejects.toThrow('locked');
    expect(
      useChatStore.getState().chats.find(c => c.id === 'c1')?.isArchived,
    ).toBeUndefined();
  });
});

describe('deleting a playing voice message', () => {
  it('stops playback of the file that is deleted', async () => {
    const { usePlayer } = require('../src/services/VoicePlayer');
    const uri = 'file:///data/documents/media/1-voice.m4a';
    const voice: Message = {
      ...msg('v1', ''),
      mediaUrl: uri,
      mediaKind: 'audio',
      mediaName: 'voice.m4a',
    };
    useChatStore.setState({ messages: { c1: [voice] } });
    usePlayer.setState({ uri, playing: true, positionMs: 0, durationMs: 0 });

    await useChatStore.getState().deleteMessage('c1', 'v1');

    expect(usePlayer.getState().uri).toBeNull();
  });
});

describe('media messages', () => {
  const photo: Message = {
    id: 'p1',
    chatId: 'c1',
    text: '',
    senderId: 'me',
    timestamp: 50,
    mediaUrl: 'file:///data/documents/media/1-a.jpg',
    mediaKind: 'image',
    mediaName: 'a.jpg',
    mediaMime: 'image/jpeg',
    mediaSize: 1234,
  };

  it('shows a label as the chat preview and passes media to SQLite', async () => {
    await useChatStore.getState().addMessage('c1', photo);

    expect(insertSpy).toHaveBeenCalledWith(
      expect.objectContaining({ mediaUrl: photo.mediaUrl, chatId: 'c1' }),
    );
    expect(
      useChatStore.getState().chats.find(c => c.id === 'c1')?.lastMessage,
    ).toBe('Фото');
  });

  it('removes the stored file when the message is deleted', async () => {
    const { deleteMedia } = require('../src/services/MediaService');
    const spy = jest.spyOn(
      require('../src/services/MediaService'),
      'deleteMedia',
    );
    useChatStore.setState({
      messages: { c1: [msg('m1', 'first'), photo] },
    });

    await useChatStore.getState().deleteMessage('c1', 'p1');

    expect(deleteSpy).toHaveBeenCalledWith('c1', 'p1', 'first');
    expect(spy).toHaveBeenCalledWith(photo.mediaUrl);
    expect(deleteMedia).toBeDefined();
  });

  it('keeps the file when the database delete fails', async () => {
    const spy = jest.spyOn(
      require('../src/services/MediaService'),
      'deleteMedia',
    );
    useChatStore.setState({ messages: { c1: [photo] } });
    deleteSpy.mockRejectedValueOnce(new Error('disk'));

    await expect(
      useChatStore.getState().deleteMessage('c1', 'p1'),
    ).rejects.toThrow('disk');
    expect(spy).not.toHaveBeenCalled();
  });
});
