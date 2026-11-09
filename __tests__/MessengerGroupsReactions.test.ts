// Групповые чаты и реакции в связке MessengerService, MessengerGroups и
// MessengerReactions (XMTP замокан).
import NetInfo from '@react-native-community/netinfo';
import notifee from '@notifee/react-native';
import { Wallet } from 'ethers';
import { useChatStore, type Message } from '../src/store/useChatStore';
import { DatabaseService } from '../src/services/DatabaseService';
import * as XMTPService from '../src/services/XMTPService';
import * as MeshService from '../src/services/MeshService';
import {
  flushPendingMessages,
  receiveXMTPMessage,
  sendMediaMessage,
  sendMessage,
} from '../src/MessengerService';
import {
  GroupCreateError,
  createGroup,
  ensureGroupChat,
} from '../src/MessengerGroups';
import { reactToMessage, reactionReference } from '../src/MessengerReactions';
import { SAVED_CHAT_ID } from '../src/store/savedMessages';

jest.mock('../src/services/XMTPService', () => {
  const actual = jest.requireActual('../src/services/XMTPService');
  return {
    MAX_INLINE_ATTACHMENT_BYTES: actual.MAX_INLINE_ATTACHMENT_BYTES,
    MAX_GROUP_MEMBERS: actual.MAX_GROUP_MEMBERS,
    cleanGroupName: actual.cleanGroupName,
    GroupMembersUnreachableError: actual.GroupMembersUnreachableError,
    initializeXMTP: jest.fn(),
    sendMessage: jest.fn(),
    sendGroupMessage: jest.fn(),
    sendMediaMessage: jest.fn(),
    sendGroupMediaMessage: jest.fn(),
    sendReaction: jest.fn(),
    sendWalletKey: jest.fn(),
    createGroupConversation: jest.fn(),
    getGroupInfo: jest.fn(),
    listenForMessages: jest.fn(),
    syncHistory: jest.fn(),
  };
});

jest.mock('../src/services/MediaService', () => ({
  ...jest.requireActual('../src/services/MediaService'),
  persistMedia: jest.fn(async (media: { name: string }) => ({
    ...media,
    uri: `file:///data/documents/media/1-${media.name}`,
  })),
  deleteMedia: jest.fn(async () => {}),
}));

jest.mock('../src/services/MeshService', () => ({
  start: jest.fn(),
  stop: jest.fn(async () => {}),
  sendMessage: jest.fn(async () => 'delivered'),
  forgetQueuedMessage: jest.fn(async () => {}),
}));

const ME = '0x9999999999999999999999999999999999999999';
const ALICE = '0x1111111111111111111111111111111111111111';
const BOB = '0x2222222222222222222222222222222222222222';
const CAROL = '0x3333333333333333333333333333333333333333';
const GROUP_ID = 'abcdef0123456789abcdef0123456789';
const client = { kind: 'xmtp-client' };

const xmtp = XMTPService as unknown as Record<string, jest.Mock>;
const meshSend = MeshService.sendMessage as jest.Mock;
const display = (notifee as unknown as { displayNotification: jest.Mock })
  .displayNotification;

const setNetwork = (online: boolean) =>
  (NetInfo.fetch as jest.Mock).mockResolvedValue({
    isConnected: online,
    isInternetReachable: online,
  });

const messagesIn = (chatId: string) =>
  useChatStore.getState().messages[chatId] ?? [];
const chatByGroup = () =>
  useChatStore.getState().chats.find(chat => chat.groupId === GROUP_ID);
const withMessages = (chatId: string, messages: Message[]) =>
  useChatStore.setState({
    messages: { ...useChatStore.getState().messages, [chatId]: messages },
  });

const message = (overrides: Partial<Message>): Message => ({
  id: 'm1',
  text: 'hi',
  senderId: 'me',
  timestamp: 1_700_000_000_000,
  status: 'sent',
  ...overrides,
});

beforeEach(() => {
  jest.clearAllMocks();
  useChatStore.setState({
    chats: [
      {
        id: 'chat-a',
        name: 'Alice',
        lastMessage: '',
        unreadCount: 0,
        peerAddress: ALICE,
      },
      {
        id: 'group-1',
        name: 'Поход',
        lastMessage: '',
        unreadCount: 0,
        groupId: GROUP_ID,
        participants: [ALICE, BOB],
      },
      { id: SAVED_CHAT_ID, name: 'Saved', lastMessage: '', unreadCount: 0 },
    ],
    messages: { 'chat-a': [], 'group-1': [], [SAVED_CHAT_ID]: [] },
    currentChatId: null,
    hiddenRead: false,
  });
  jest.spyOn(DatabaseService, 'insertMessage').mockResolvedValue();
  jest.spyOn(DatabaseService, 'updateMessageStatus').mockResolvedValue();
  jest.spyOn(DatabaseService, 'createChat').mockResolvedValue();
  jest.spyOn(DatabaseService, 'updateGroupChat').mockResolvedValue();
  jest.spyOn(DatabaseService, 'messageExists').mockResolvedValue(false);
  jest.spyOn(DatabaseService, 'setMessageReactions').mockResolvedValue();
  jest.spyOn(DatabaseService, 'getMessageReactions').mockResolvedValue(null);
  xmtp.initializeXMTP.mockResolvedValue({ client, address: ME });
  xmtp.sendGroupMessage.mockResolvedValue('xmtp-id');
  xmtp.sendMessage.mockResolvedValue('xmtp-id');
  xmtp.sendReaction.mockResolvedValue('xmtp-id');
  setNetwork(true);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('creating a group', () => {
  it('creates the XMTP group and a chat with its members', async () => {
    xmtp.createGroupConversation.mockResolvedValue({
      groupId: 'new-group',
      name: 'Друзья',
      members: [ALICE, BOB],
    });

    const chat = await createGroup('  Друзья ', [ALICE, BOB]);

    expect(xmtp.createGroupConversation).toHaveBeenCalledWith(
      client,
      [ALICE, BOB],
      'Друзья',
    );
    expect(chat).toMatchObject({
      name: 'Друзья',
      groupId: 'new-group',
      participants: [ALICE, BOB],
    });
    expect(DatabaseService.createChat).toHaveBeenCalledWith(
      expect.objectContaining({ groupId: 'new-group' }),
    );
    expect(useChatStore.getState().chats[0].id).toBe(chat.id);
  });

  it('needs a name, members and the internet before touching XMTP', async () => {
    await expect(createGroup('   ', [ALICE])).rejects.toThrow(
      'Введите название группы.',
    );
    await expect(createGroup('Друзья', [])).rejects.toThrow(
      'Выберите хотя бы одного участника.',
    );
    setNetwork(false);
    await expect(createGroup('Друзья', [ALICE])).rejects.toThrow(
      'только при подключении к интернету',
    );
    expect(xmtp.createGroupConversation).not.toHaveBeenCalled();
  });

  it('names the contacts that are not on XMTP', async () => {
    xmtp.createGroupConversation.mockRejectedValue(
      new XMTPService.GroupMembersUnreachableError([BOB]),
    );

    const failure = createGroup('Друзья', [ALICE, BOB]);

    await expect(failure).rejects.toBeInstanceOf(GroupCreateError);
    await expect(failure).rejects.toThrow('0x2222…2222');
    expect(DatabaseService.createChat).not.toHaveBeenCalled();
  });

  it('shows a generic text, not the raw error, for other failures', async () => {
    xmtp.createGroupConversation.mockRejectedValue(new Error('grpc 14 /x'));

    await expect(createGroup('Друзья', [ALICE])).rejects.toThrow(
      'Не удалось создать группу. Проверьте подключение и попробуйте ещё раз.',
    );
  });

  it('reuses the chat if the group already arrived from the network', async () => {
    xmtp.createGroupConversation.mockResolvedValue({
      groupId: GROUP_ID,
      name: 'Поход',
      members: [ALICE, BOB],
    });

    const chat = await createGroup('Поход', [ALICE, BOB]);

    expect(chat.id).toBe('group-1');
    expect(DatabaseService.createChat).not.toHaveBeenCalled();
  });
});

describe('sending to a group', () => {
  it('sends text to the group over XMTP with the app id', async () => {
    const status = await sendMessage('group-1', 'Всем привет');

    expect(status).toBe('sent');
    const [, groupId, text, id] = xmtp.sendGroupMessage.mock.calls[0];
    expect([groupId, text]).toEqual([GROUP_ID, 'Всем привет']);
    expect(messagesIn('group-1')[0].id).toBe(id);
    expect(xmtp.sendMessage).not.toHaveBeenCalled();
  });

  it('never uses Bluetooth for a group: offline it waits as failed', async () => {
    setNetwork(false);

    const status = await sendMessage('group-1', 'Без сети');

    expect(status).toBe('failed');
    expect(meshSend).not.toHaveBeenCalled();
    expect(xmtp.sendGroupMessage).not.toHaveBeenCalled();
  });

  it('a failed group send does not fall back to Bluetooth', async () => {
    xmtp.sendGroupMessage.mockRejectedValue(new Error('down'));

    expect(await sendMessage('group-1', 'Привет')).toBe('failed');
    expect(meshSend).not.toHaveBeenCalled();
  });

  it('retries failed group messages when the internet is back', async () => {
    withMessages('group-1', [
      message({ id: 'g1', status: 'failed', text: 'later' }),
    ]);

    await flushPendingMessages();

    expect(xmtp.sendGroupMessage).toHaveBeenCalledWith(
      client,
      GROUP_ID,
      'later',
      'g1',
    );
    expect(messagesIn('group-1')[0].status).toBe('sent');
  });

  it('sends files to the group', async () => {
    xmtp.sendGroupMediaMessage.mockResolvedValue('xmtp-id');

    const status = await sendMediaMessage('group-1', {
      uri: 'file:///tmp/a.jpg',
      name: 'a.jpg',
      mime: 'image/jpeg',
      size: 1000,
      kind: 'image',
    });

    expect(status).toBe('sent');
    expect(xmtp.sendGroupMediaMessage).toHaveBeenCalledWith(
      client,
      GROUP_ID,
      expect.objectContaining({ name: 'a.jpg' }),
    );
  });
});

describe('receiving from a group', () => {
  it('stores a group message in the group chat, by its sender', async () => {
    await receiveXMTPMessage({
      id: 'x1',
      groupId: GROUP_ID,
      from: BOB,
      sentAt: 1_700_000_000_000,
      senderMessageId: 'b1',
      text: 'Я с вами',
    });

    expect(messagesIn('group-1')).toEqual([
      expect.objectContaining({
        id: `mesh-${BOB.toLowerCase()}-b1`,
        senderId: BOB,
        text: 'Я с вами',
      }),
    ]);
    // Не в личный чат, и нового личного чата с Bob тоже нет.
    expect(messagesIn('chat-a')).toEqual([]);
    expect(
      useChatStore.getState().chats.some(chat => chat.peerAddress === BOB),
    ).toBe(false);
  });

  it('creates the chat for a group it does not know yet, from XMTP', async () => {
    useChatStore.setState({
      chats: useChatStore.getState().chats.filter(c => c.id !== 'group-1'),
    });
    xmtp.getGroupInfo.mockResolvedValue({
      groupId: GROUP_ID,
      name: 'Поход',
      members: [ALICE, CAROL],
    });

    await receiveXMTPMessage({
      id: 'x2',
      groupId: GROUP_ID,
      from: CAROL,
      sentAt: 1_700_000_000_000,
      text: 'Добавила вас',
    });
    // Уведомления запускаются без await.
    await new Promise(resolve => setImmediate(resolve));

    const chat = chatByGroup();
    expect(chat).toMatchObject({ name: 'Поход', participants: [ALICE, CAROL] });
    expect(messagesIn(chat!.id)).toHaveLength(1);
    // В уведомлении только название группы.
    expect(display).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Новое сообщение от Поход' }),
    );
    expect(display.mock.calls[0][0]).not.toHaveProperty('body');
  });

  it('a group update refreshes the name and members, without a message', async () => {
    xmtp.getGroupInfo.mockResolvedValue({
      groupId: GROUP_ID,
      name: 'Поход 2',
      members: [ALICE, BOB, CAROL],
    });

    await receiveXMTPMessage({
      id: 'u1',
      groupId: GROUP_ID,
      from: ALICE,
      sentAt: 1,
      groupUpdate: true,
    });

    expect(DatabaseService.updateGroupChat).toHaveBeenCalledWith(
      'group-1',
      'Поход 2',
      [ALICE, BOB, CAROL],
    );
    expect(chatByGroup()).toMatchObject({
      name: 'Поход 2',
      participants: [ALICE, BOB, CAROL],
    });
    expect(messagesIn('group-1')).toEqual([]);
  });

  it('keeps a group message when XMTP cannot describe the group yet (review)', async () => {
    useChatStore.setState({
      chats: useChatStore.getState().chats.filter(c => c.id !== 'group-1'),
    });
    xmtp.getGroupInfo.mockRejectedValueOnce(new Error('not synced'));

    await receiveXMTPMessage({
      id: 'x3',
      groupId: GROUP_ID,
      from: CAROL,
      sentAt: 1_700_000_000_000,
      text: 'Не потеряй меня',
    });

    const chat = chatByGroup()!;
    expect(chat).toMatchObject({ name: 'Группа', participants: [] });
    expect(messagesIn(chat.id)).toHaveLength(1);

    // Следующее сообщение подставляет настоящее название и участников.
    xmtp.getGroupInfo.mockResolvedValueOnce({
      groupId: GROUP_ID,
      name: 'Поход',
      members: [ALICE, CAROL],
    });
    await receiveXMTPMessage({
      id: 'x4',
      groupId: GROUP_ID,
      from: CAROL,
      sentAt: 1_700_000_000_001,
      text: 'Ещё',
    });
    expect(chatByGroup()).toMatchObject({
      name: 'Поход',
      participants: [ALICE, CAROL],
    });
  });

  it('an unnamed group gets a default name', async () => {
    useChatStore.setState({ chats: [] });
    xmtp.getGroupInfo.mockResolvedValue({
      groupId: GROUP_ID,
      name: '',
      members: [ALICE],
    });

    const chat = await ensureGroupChat(GROUP_ID);

    expect(chat.name).toBe('Группа');
  });

  it('an update that changes nothing writes nothing', async () => {
    xmtp.getGroupInfo.mockResolvedValue({
      groupId: GROUP_ID,
      name: 'Поход',
      members: [ALICE, BOB],
    });

    await ensureGroupChat(GROUP_ID, { refresh: true });

    expect(DatabaseService.updateGroupChat).not.toHaveBeenCalled();
  });
});

describe('reactions: sending', () => {
  it('puts the reaction on at once and sends it with the author and app id', async () => {
    withMessages('chat-a', [message({ id: 'own-1' })]);

    await reactToMessage('chat-a', 'own-1', '❤️');

    expect(messagesIn('chat-a')[0].reactions).toEqual({ me: '❤️' });
    expect(DatabaseService.setMessageReactions).toHaveBeenCalledWith('own-1', {
      me: '❤️',
    });
    expect(xmtp.sendReaction).toHaveBeenCalledWith(
      client,
      { kind: 'dm', address: ALICE },
      {
        messageId: 'own-1',
        author: ME.toLowerCase(),
        emoji: '❤️',
        action: 'added',
      },
    );
  });

  it('the same emoji again takes it back ("removed")', async () => {
    withMessages('chat-a', [message({ id: 'own-1', reactions: { me: '👍' } })]);

    await reactToMessage('chat-a', 'own-1', '👍');

    expect(messagesIn('chat-a')[0].reactions).toBeUndefined();
    expect(xmtp.sendReaction.mock.calls[0][2]).toMatchObject({
      emoji: '👍',
      action: 'removed',
    });
  });

  it('a fast double tap on the same emoji adds and then removes (review)', async () => {
    withMessages('chat-a', [message({ id: 'own-1' })]);

    await Promise.all([
      reactToMessage('chat-a', 'own-1', '❤️'),
      reactToMessage('chat-a', 'own-1', '❤️'),
    ]);

    expect(messagesIn('chat-a')[0].reactions).toBeUndefined();
    expect(xmtp.sendReaction.mock.calls.map(call => call[2].action)).toEqual([
      'added',
      'removed',
    ]);
  });

  it('a different emoji replaces the old one', async () => {
    withMessages('chat-a', [message({ id: 'own-1', reactions: { me: '👍' } })]);

    await reactToMessage('chat-a', 'own-1', '🔥');

    expect(messagesIn('chat-a')[0].reactions).toEqual({ me: '🔥' });
    expect(xmtp.sendReaction.mock.calls[0][2].action).toBe('added');
  });

  it('a reaction to a peer message in a group names the peer as author', async () => {
    const bobsId = `mesh-${BOB.toLowerCase()}-b7`;
    withMessages('group-1', [message({ id: bobsId, senderId: BOB })]);

    await reactToMessage('group-1', bobsId, '😂');

    expect(xmtp.sendReaction).toHaveBeenCalledWith(
      client,
      { kind: 'group', groupId: GROUP_ID },
      expect.objectContaining({ messageId: 'b7', author: BOB.toLowerCase() }),
    );
  });

  it('offline the reaction stays on this phone and nothing is sent', async () => {
    setNetwork(false);
    withMessages('chat-a', [message({ id: 'own-1' })]);

    await reactToMessage('chat-a', 'own-1', '❤️');

    expect(messagesIn('chat-a')[0].reactions).toEqual({ me: '❤️' });
    expect(xmtp.sendReaction).not.toHaveBeenCalled();
    expect(meshSend).not.toHaveBeenCalled();
  });

  it('Saved Messages reactions are local only', async () => {
    withMessages(SAVED_CHAT_ID, [message({ id: 'note' })]);

    await reactToMessage(SAVED_CHAT_ID, 'note', '🔥');

    expect(messagesIn(SAVED_CHAT_ID)[0].reactions).toEqual({ me: '🔥' });
    expect(xmtp.sendReaction).not.toHaveBeenCalled();
  });

  it('a failed send keeps the local reaction and does not throw', async () => {
    xmtp.sendReaction.mockRejectedValue(new Error('down'));
    withMessages('chat-a', [message({ id: 'own-1' })]);

    await expect(
      reactToMessage('chat-a', 'own-1', '❤️'),
    ).resolves.toBeUndefined();
    expect(messagesIn('chat-a')[0].reactions).toEqual({ me: '❤️' });
  });

  it('refuses emoji outside the fixed set', async () => {
    withMessages('chat-a', [message({ id: 'own-1' })]);

    await expect(reactToMessage('chat-a', 'own-1', '💩')).rejects.toThrow();
    expect(DatabaseService.setMessageReactions).not.toHaveBeenCalled();
  });

  it('references: own, peer, XMTP-only and local-only messages', () => {
    expect(reactionReference({ id: 'msg-1', senderId: 'me' }, ME)).toEqual({
      messageId: 'msg-1',
      author: ME.toLowerCase(),
    });
    expect(
      reactionReference(
        { id: `mesh-${ALICE.toLowerCase()}-a1`, senderId: ALICE },
        ME,
      ),
    ).toEqual({ messageId: 'a1', author: ALICE.toLowerCase() });
    expect(reactionReference({ id: 'xmtp-abc', senderId: ALICE }, ME)).toEqual({
      messageId: 'abc',
    });
    expect(reactionReference({ id: 'msg-2', senderId: 'user-1' }, ME)).toBe(
      null,
    );
  });
});

describe('reactions: receiving', () => {
  const reactionFrom = (
    from: string,
    reaction: XMTPService.IncomingXMTPMessage['reaction'],
    extra: Partial<XMTPService.IncomingXMTPMessage> = {},
  ): XMTPService.IncomingXMTPMessage => ({
    id: 'r1',
    from,
    sentAt: 1,
    reaction,
    ...extra,
  });

  it('a peer reacting to my message lands on my own id', async () => {
    withMessages('chat-a', [message({ id: 'msg-7' })]);

    await receiveXMTPMessage(
      reactionFrom(ALICE, {
        messageId: 'msg-7',
        author: ME.toLowerCase(),
        emoji: '❤️',
        action: 'added',
      }),
    );
    await new Promise(resolve => setImmediate(resolve));

    expect(messagesIn('chat-a')[0].reactions).toEqual({
      [ALICE.toLowerCase()]: '❤️',
    });
    // Реакция не сообщение: ни пузыря, ни уведомления.
    expect(messagesIn('chat-a')).toHaveLength(1);
    expect(display).not.toHaveBeenCalled();
  });

  it('in a group, a reaction to someone else lands on their message', async () => {
    const bobsId = `mesh-${BOB.toLowerCase()}-b1`;
    withMessages('group-1', [message({ id: bobsId, senderId: BOB })]);

    await receiveXMTPMessage(
      reactionFrom(
        ALICE,
        {
          messageId: 'b1',
          author: BOB.toLowerCase(),
          emoji: '🔥',
          action: 'added',
        },
        { groupId: GROUP_ID },
      ),
    );

    expect(messagesIn('group-1')[0].reactions).toEqual({
      [ALICE.toLowerCase()]: '🔥',
    });
  });

  it('"removed" takes the sender\'s reaction off', async () => {
    withMessages('chat-a', [
      message({
        id: 'msg-7',
        reactions: { [ALICE.toLowerCase()]: '❤️', me: '👍' },
      }),
    ]);

    await receiveXMTPMessage(
      reactionFrom(ALICE, {
        messageId: 'msg-7',
        author: ME.toLowerCase(),
        emoji: '❤️',
        action: 'removed',
      }),
    );

    expect(messagesIn('chat-a')[0].reactions).toEqual({ me: '👍' });
  });

  it('a reaction never reaches a message of another chat', async () => {
    withMessages('group-1', [message({ id: 'msg-9' })]);
    // И в SQLite сообщение относится к группе, а не к чату с Alice.
    (DatabaseService.getMessageReactions as jest.Mock).mockResolvedValue({
      chatId: 'group-1',
    });

    await receiveXMTPMessage(
      reactionFrom(ALICE, {
        messageId: 'msg-9',
        author: ME.toLowerCase(),
        emoji: '😂',
        action: 'added',
      }),
    );

    expect(messagesIn('group-1')[0].reactions).toBeUndefined();
    expect(DatabaseService.setMessageReactions).not.toHaveBeenCalled();
  });

  it('a reaction from a stranger creates no chat', async () => {
    const before = useChatStore.getState().chats.length;

    await receiveXMTPMessage(
      reactionFrom(CAROL, {
        messageId: 'msg-1',
        author: ME.toLowerCase(),
        emoji: '❤️',
        action: 'added',
      }),
    );

    expect(useChatStore.getState().chats).toHaveLength(before);
    expect(DatabaseService.createChat).not.toHaveBeenCalled();
  });

  it('reaches older messages that are only in SQLite', async () => {
    (DatabaseService.getMessageReactions as jest.Mock).mockResolvedValue({
      chatId: 'chat-a',
      reactions: { me: '👍' },
    });

    await receiveXMTPMessage(
      reactionFrom(ALICE, {
        messageId: 'old-1',
        author: ME.toLowerCase(),
        emoji: '😮',
        action: 'added',
      }),
    );

    expect(DatabaseService.setMessageReactions).toHaveBeenCalledWith('old-1', {
      me: '👍',
      [ALICE.toLowerCase()]: '😮',
    });
  });
});

describe('wallet key exchange', () => {
  const flush = async () => {
    for (let i = 0; i < 5; i++) {
      await new Promise(resolve => setImmediate(resolve));
    }
  };
  const stranger = new Wallet(Wallet.createRandom().privateKey);
  const keyMessage = (extra: Record<string, unknown> = {}) => ({
    id: 'key-1',
    from: stranger.address,
    sentAt: Date.now(),
    walletKey: {
      publicKey: stranger.signingKey.compressedPublicKey.slice(2),
      wantsKey: false,
    },
    ...extra,
  });

  beforeEach(() => {
    jest.spyOn(DatabaseService, 'getPeerKey').mockResolvedValue(null);
    jest.spyOn(DatabaseService, 'savePeerKey').mockResolvedValue();
    jest.spyOn(DatabaseService, 'getKeyAnnouncedAt').mockResolvedValue(null);
    jest.spyOn(DatabaseService, 'setKeyAnnouncedAt').mockResolvedValue();
    xmtp.sendWalletKey.mockResolvedValue('xmtp-id');
  });

  it('a key from a stranger saves the key and creates nothing else', async () => {
    const chatsBefore = useChatStore.getState().chats.length;

    await receiveXMTPMessage(keyMessage());

    expect(DatabaseService.savePeerKey).toHaveBeenCalledWith(
      stranger.address,
      stranger.signingKey.compressedPublicKey.slice(2),
    );
    expect(useChatStore.getState().chats).toHaveLength(chatsBefore);
    expect(DatabaseService.insertMessage).not.toHaveBeenCalled();
    expect(display).not.toHaveBeenCalled();
  });

  it('ignores a key sent into a group', async () => {
    await receiveXMTPMessage(keyMessage({ groupId: GROUP_ID }));

    expect(DatabaseService.savePeerKey).not.toHaveBeenCalled();
  });

  it('announces our key after a successful direct message', async () => {
    await sendMessage('chat-a', 'привет');
    await flush();

    expect(xmtp.sendWalletKey).toHaveBeenCalledTimes(1);
    expect(xmtp.sendWalletKey.mock.calls[0][1]).toBe(ALICE);
  });

  it('does not announce after a failed send or a group message', async () => {
    xmtp.sendMessage.mockRejectedValue(new Error('down'));
    await sendMessage('chat-a', 'привет');
    await sendMessage('group-1', 'всем привет');
    await flush();

    expect(xmtp.sendWalletKey).not.toHaveBeenCalled();
  });
});
