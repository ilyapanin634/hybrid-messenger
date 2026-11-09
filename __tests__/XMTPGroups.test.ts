// XMTPService: группы (создание, информация, отправка), реакции и приём
// с учётом групп. XMTP SDK замокан.
import { getAddress } from 'ethers';

const mockInboxStates = jest.fn();

jest.mock('@xmtp/react-native-sdk', () => ({
  Client: { create: jest.fn(), inboxStatesForInboxIds: mockInboxStates },
  encryptAttachment: jest.fn(),
  PublicIdentity: class {
    identifier: string;
    kind: string;
    constructor(identifier: string, kind: string) {
      this.identifier = identifier.toLowerCase();
      this.kind = kind;
    }
  },
}));

jest.mock('../src/services/MediaService', () => ({
  readBase64: jest.fn(async () => 'QUJD'),
}));

const loadService = () =>
  require('../src/services/XMTPService') as typeof import('../src/services/XMTPService');

const ME = '0x9999999999999999999999999999999999999999';
const ALICE = '0xd8da6bf26964af9d7eed9e10c3c4a5f7b0e1f1a3';
const BOB = '0x2222222222222222222222222222222222222222';
const GROUP_ID = 'abcdef0123456789abcdef0123456789';

const makeGroup = (overrides: Record<string, unknown> = {}) => ({
  id: GROUP_ID,
  version: 'GROUP',
  send: jest.fn(async () => 'sent-id'),
  name: jest.fn(async () => 'Поход'),
  members: jest.fn(async () => [
    {
      inboxId: 'me-inbox',
      identities: [{ kind: 'ETHEREUM', identifier: ME }],
    },
    {
      inboxId: 'alice-inbox',
      identities: [{ kind: 'ETHEREUM', identifier: ALICE }],
    },
    {
      inboxId: 'passkey-inbox',
      identities: [{ kind: 'PASSKEY', identifier: 'abc' }],
    },
  ]),
  messages: jest.fn(async () => []),
  ...overrides,
});

const makeClient = (reachable: Record<string, boolean> = {}) => {
  const group = makeGroup();
  const dm = { id: 'dm-1', version: 'DM', send: jest.fn(async () => 'dm-id') };
  const client = {
    inboxId: 'me-inbox',
    installationId: 'installation-1',
    publicIdentity: { identifier: ME, kind: 'ETHEREUM' },
    canMessage: jest.fn(async (ids: { identifier: string }[]) =>
      Object.fromEntries(
        ids.map(id => [id.identifier, reachable[id.identifier] ?? true]),
      ),
    ),
    conversations: {
      newGroupWithIdentities: jest.fn(
        async (
          _identities: { identifier: string; kind: string }[],
          _options: unknown,
        ) => group,
      ),
      findGroup: jest.fn(async (id: string) =>
        id === GROUP_ID ? group : undefined,
      ),
      sync: jest.fn(async () => {}),
      findOrCreateDmWithIdentity: jest.fn(async () => dm),
      findConversationByTopic: jest.fn(async (topic: string) =>
        topic === 'group-topic' ? group : topic === 'dm-topic' ? dm : undefined,
      ),
      streamAllMessages: jest.fn(async (..._args: unknown[]) => {}),
      cancelStreamAllMessages: jest.fn(),
      syncAllConversations: jest.fn(async () => 0),
      listDms: jest.fn(async () => []),
      listGroups: jest.fn(async () => [group]),
    },
  };
  return { client, group, dm };
};

beforeEach(() => {
  jest.resetModules();
  mockInboxStates.mockReset();
  mockInboxStates.mockResolvedValue([
    { identities: [{ kind: 'ETHEREUM', identifier: ALICE }] },
  ]);
});

describe('createGroupConversation', () => {
  it('creates an admin-only XMTP group with the name and the members', async () => {
    const { createGroupConversation } = loadService();
    const { client } = makeClient();

    const info = await createGroupConversation(
      client as never,
      [ALICE, BOB],
      '  Поход  ',
    );

    const [identities, options] =
      client.conversations.newGroupWithIdentities.mock.calls[0];
    expect(
      identities.map((identity: { identifier: string; kind: string }) => [
        identity.identifier,
        identity.kind,
      ]),
    ).toEqual([
      [ALICE, 'ETHEREUM'],
      [BOB, 'ETHEREUM'],
    ]);
    expect(options).toEqual({ name: 'Поход', permissionLevel: 'admin_only' });
    expect(info).toEqual({
      groupId: GROUP_ID,
      name: 'Поход',
      members: [getAddress(ALICE), getAddress(BOB)],
    });
  });

  it('drops duplicates and this wallet itself', async () => {
    const { createGroupConversation } = loadService();
    const { client } = makeClient();

    const info = await createGroupConversation(
      client as never,
      [ALICE, getAddress(ALICE), ME],
      'G',
    );

    expect(info.members).toEqual([getAddress(ALICE)]);
  });

  it('creates nothing when someone is not on XMTP, and says who', async () => {
    const { createGroupConversation, GroupMembersUnreachableError } =
      loadService();
    const { client } = makeClient({ [BOB]: false });

    const failure = createGroupConversation(client as never, [ALICE, BOB], 'G');

    await expect(failure).rejects.toBeInstanceOf(GroupMembersUnreachableError);
    await expect(failure).rejects.toMatchObject({
      addresses: [getAddress(BOB)],
    });
    expect(client.conversations.newGroupWithIdentities).not.toHaveBeenCalled();
  });

  it.each([
    ['an empty name', [ALICE], ' \n '],
    ['nobody else', [ME], 'G'],
    ['a bad address', ['0x123'], 'G'],
  ])('refuses %s', async (_label, people, name) => {
    const { createGroupConversation } = loadService();
    const { client } = makeClient();

    await expect(
      createGroupConversation(client as never, people as string[], name),
    ).rejects.toThrow();
    expect(client.conversations.newGroupWithIdentities).not.toHaveBeenCalled();
  });

  it('refuses more than MAX_GROUP_MEMBERS people', async () => {
    const { createGroupConversation, MAX_GROUP_MEMBERS } = loadService();
    const { client } = makeClient();
    const many = Array.from(
      { length: MAX_GROUP_MEMBERS + 1 },
      (_, i) => `0x${(i + 1).toString(16).padStart(40, '0')}`,
    );

    await expect(
      createGroupConversation(client as never, many, 'G'),
    ).rejects.toThrow('Too many participants');
  });

  it('cleans control and bidi characters out of names and cuts them', () => {
    const { cleanGroupName, MAX_GROUP_NAME } = loadService();

    expect(cleanGroupName('a\u0000b\u202e\nc')).toBe('a b c');
    expect(cleanGroupName('x'.repeat(200))).toHaveLength(MAX_GROUP_NAME);
    expect(cleanGroupName(42)).toBe('');
  });
});

describe('getGroupInfo', () => {
  it('lists the other members with an Ethereum identity', async () => {
    const { getGroupInfo } = loadService();
    const { client } = makeClient();

    expect(await getGroupInfo(client as never, GROUP_ID)).toEqual({
      groupId: GROUP_ID,
      name: 'Поход',
      members: [getAddress(ALICE)],
    });
  });

  it('syncs once when the group is not in the local database yet', async () => {
    const { getGroupInfo } = loadService();
    const { client } = makeClient();

    await expect(getGroupInfo(client as never, 'unknown0')).rejects.toThrow(
      'Group not found',
    );
    expect(client.conversations.sync).toHaveBeenCalledTimes(1);
  });

  it('refuses a malformed group id before calling XMTP', async () => {
    const { getGroupInfo } = loadService();
    const { client } = makeClient();

    await expect(
      getGroupInfo(client as never, '../../etc/passwd'),
    ).rejects.toThrow('Invalid group id');
    expect(client.conversations.findGroup).not.toHaveBeenCalled();
  });
});

describe('sending to groups', () => {
  it('sends text to the group as a HybridText with the app id', async () => {
    const { sendGroupMessage } = loadService();
    const { client, group } = makeClient();

    await sendGroupMessage(client as never, GROUP_ID, ' hi ', 'msg-1');

    expect(group.send).toHaveBeenCalledWith(
      { id: 'msg-1', text: 'hi' },
      { contentType: expect.objectContaining({ typeId: 'text' }) },
    );
  });

  it('sends small files inline to the group', async () => {
    const { sendGroupMediaMessage } = loadService();
    const { client, group } = makeClient();

    await sendGroupMediaMessage(client as never, GROUP_ID, {
      uri: 'file:///a.png',
      name: 'a.png',
      mime: 'image/png',
      size: 3,
    });

    expect(group.send).toHaveBeenCalledWith({
      attachment: { filename: 'a.png', mimeType: 'image/png', data: 'QUJD' },
    });
  });

  it('sends a reaction with its own content type, to a DM or a group', async () => {
    const { sendReaction } = loadService();
    const { client, group, dm } = makeClient();
    const reaction = {
      messageId: 'msg-1',
      author: ME,
      emoji: '❤️',
      action: 'added' as const,
    };

    await sendReaction(
      client as never,
      { kind: 'group', groupId: GROUP_ID },
      reaction,
    );
    await sendReaction(
      client as never,
      { kind: 'dm', address: ALICE },
      reaction,
    );

    const reactionType = {
      contentType: expect.objectContaining({ typeId: 'reaction' }),
    };
    expect(group.send).toHaveBeenCalledWith(reaction, reactionType);
    expect(dm.send).toHaveBeenCalledWith(reaction, reactionType);
  });

  it('sends a wallet key with its own content type, only to a DM', async () => {
    const { sendWalletKey } = loadService();
    const { client, dm } = makeClient();
    const content = { publicKey: `02${'a'.repeat(64)}`, wantsKey: true };

    await sendWalletKey(client as never, ALICE, content);

    expect(dm.send).toHaveBeenCalledWith(content, {
      contentType: expect.objectContaining({ typeId: 'wallet-key' }),
    });
  });
});

describe('receiving from groups', () => {
  const decoded = (overrides: Record<string, unknown> = {}) => ({
    id: 'm1',
    topic: 'group-topic',
    senderInboxId: 'alice-inbox',
    sentNs: 1_700_000_000_000 * 1e6,
    contentTypeId: 'xmtp.org/text:1.0',
    nativeContent: { text: 'hello' },
    content: () => undefined,
    ...overrides,
  });

  it('marks a message from a group with the group id', async () => {
    const { toIncomingMessage } = loadService();
    const { client } = makeClient();

    expect(
      await toIncomingMessage(client as never, decoded() as never),
    ).toMatchObject({
      groupId: GROUP_ID,
      from: getAddress(ALICE),
      text: 'hello',
    });
  });

  it('a 1:1 message has no group id, and the lookup is cached per topic', async () => {
    const { toIncomingMessage } = loadService();
    const { client } = makeClient();

    const first = await toIncomingMessage(
      client as never,
      decoded({ topic: 'dm-topic' }) as never,
    );
    await toIncomingMessage(
      client as never,
      decoded({ topic: 'dm-topic', id: 'm2' }) as never,
    );

    expect(first?.groupId).toBeUndefined();
    expect(client.conversations.findConversationByTopic).toHaveBeenCalledTimes(
      1,
    );
  });

  it('reads our reactions', async () => {
    const { toIncomingMessage } = loadService();
    const { client } = makeClient();
    const reaction = {
      messageId: 'msg-1',
      author: ME,
      emoji: '🔥',
      action: 'added',
    };

    const incoming = await toIncomingMessage(
      client as never,
      decoded({
        contentTypeId: 'hybridmessenger.app/reaction:1.0',
        nativeContent: {},
        content: () => reaction,
      }) as never,
    );

    expect(incoming).toMatchObject({ groupId: GROUP_ID, reaction });
    expect(incoming?.text).toBeUndefined();
  });

  it('reads a wallet key', async () => {
    const { toIncomingMessage } = loadService();
    const { client } = makeClient();
    const walletKey = { publicKey: `02${'a'.repeat(64)}`, wantsKey: false };

    const incoming = await toIncomingMessage(
      client as never,
      decoded({
        topic: 'dm-topic',
        contentTypeId: 'hybridmessenger.app/wallet-key:1.0',
        nativeContent: {},
        content: () => walletKey,
      }) as never,
    );

    expect(incoming).toMatchObject({ walletKey, from: getAddress(ALICE) });
    expect(incoming?.text).toBeUndefined();
  });

  it('turns a group change into a groupUpdate, but only inside a group', async () => {
    const { toIncomingMessage } = loadService();
    const { client } = makeClient();
    const change = { nativeContent: { groupUpdated: { addedInboxes: [] } } };

    expect(
      await toIncomingMessage(client as never, decoded(change) as never),
    ).toMatchObject({ groupId: GROUP_ID, groupUpdate: true });
    expect(
      await toIncomingMessage(
        client as never,
        decoded({ ...change, topic: 'dm-topic' }) as never,
      ),
    ).toBeNull();
  });

  it('an unknown topic is synced once, then skipped, never treated as 1:1 (review)', async () => {
    const { toIncomingMessage } = loadService();
    const { client } = makeClient();

    await expect(
      toIncomingMessage(
        client as never,
        decoded({ topic: 'new-group-topic' }) as never,
      ),
    ).rejects.toThrow('unknown conversation');
    expect(client.conversations.sync).toHaveBeenCalledTimes(1);
  });

  it('a group found after the sync is recognised', async () => {
    const { toIncomingMessage } = loadService();
    const { client, group } = makeClient();
    client.conversations.findConversationByTopic
      .mockResolvedValueOnce(undefined as never)
      .mockResolvedValueOnce(group as never);

    expect(
      await toIncomingMessage(
        client as never,
        decoded({ topic: 'late-topic' }) as never,
      ),
    ).toMatchObject({ groupId: GROUP_ID });
  });

  it('streams DMs and groups, and catches up on both', async () => {
    const { listenForMessages } = loadService();
    const { client, group } = makeClient();
    group.messages.mockResolvedValue([decoded({ id: 'missed' })] as never);
    const received = jest.fn();

    await listenForMessages(client as never, received, 0);

    expect(client.conversations.streamAllMessages.mock.calls[0][1]).toBe('all');
    expect(received).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'missed', groupId: GROUP_ID }),
    );
  });
});
