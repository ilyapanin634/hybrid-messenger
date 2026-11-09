import * as Keychain from 'react-native-keychain';
import { getAddress, verifyMessage } from 'ethers';

// Объявлено вне фабрики, чтобы переживать jest.resetModules().
const mockCreate = jest.fn();
const mockEncryptAttachment = jest.fn();
const mockInboxStates = jest.fn();

jest.mock('../src/services/MediaService', () => ({
  readBase64: jest.fn(async () => 'BASE64DATA'),
}));

const mockUploadEncryptedFile = jest.fn();
jest.mock('../src/services/IPFSService', () => ({
  ...jest.requireActual('../src/services/IPFSService'),
  uploadEncryptedFile: (...args: unknown[]) => mockUploadEncryptedFile(...args),
}));

jest.mock('@xmtp/react-native-sdk', () => ({
  Client: { create: mockCreate, inboxStatesForInboxIds: mockInboxStates },
  encryptAttachment: mockEncryptAttachment,
  PublicIdentity: class {
    identifier: string;
    kind: string;
    constructor(identifier: string, kind: string) {
      this.identifier = identifier.toLowerCase();
      this.kind = kind;
    }
  },
}));

const keychainMock = Keychain as typeof Keychain & { __resetStore: () => void };
const createMock = mockCreate;

const RECIPIENT = '0x1111111111111111111111111111111111111111';

// Сервис кеширует сессию, поэтому каждый тест загружает свежую копию модуля.
const loadService = () =>
  require('../src/services/XMTPService') as typeof import('../src/services/XMTPService');

const makeClient = (canMessage = true) => {
  const dm = { send: jest.fn(async () => 'message-id') };
  return {
    dm,
    client: {
      canMessage: jest.fn(async (ids: { identifier: string }[]) =>
        Object.fromEntries(ids.map(id => [id.identifier, canMessage])),
      ),
      installationId: 'installation-1',
      conversations: {
        findOrCreateDmWithIdentity: jest.fn(async () => dm),
      },
    },
  };
};

beforeEach(() => {
  jest.resetModules();
  keychainMock.__resetStore();
  createMock.mockReset();
  createMock.mockResolvedValue(makeClient().client);
});

describe('initializeXMTP', () => {
  it('calls Client.create on the dev network with a 32-byte DB key', async () => {
    const { initializeXMTP } = loadService();

    const { client, address } = await initializeXMTP();

    expect(createMock).toHaveBeenCalledTimes(1);
    const [, options] = createMock.mock.calls[0];
    expect(options.env).toBe('dev');
    expect(options.dbEncryptionKey).toBeInstanceOf(Uint8Array);
    expect(options.dbEncryptionKey).toHaveLength(32);
    expect(client).toBe(await createMock.mock.results[0].value);
    expect(address).toMatch(/^0x[0-9a-fA-F]{40}$/);
  });

  it('passes a signer backed by the stored wallet', async () => {
    const { initializeXMTP } = loadService();

    const { address } = await initializeXMTP();

    const [signer] = createMock.mock.calls[0];
    expect((await signer.getIdentifier()).identifier).toBe(
      address.toLowerCase(),
    );
    expect(signer.signerType()).toBe('EOA');
    const { signature } = await signer.signMessage('hello xmtp');
    expect(verifyMessage('hello xmtp', signature)).toBe(address);
  });

  it('reuses the DB key across launches', async () => {
    await loadService().initializeXMTP();
    jest.resetModules();
    await loadService().initializeXMTP();

    const [first, second] = createMock.mock.calls.map(
      ([, options]) => options.dbEncryptionKey,
    );
    expect(second).toEqual(first);
  });

  it('creates only one client when called concurrently', async () => {
    const { initializeXMTP } = loadService();

    await Promise.all([initializeXMTP(), initializeXMTP()]);

    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it('retries after a failed connection', async () => {
    const { initializeXMTP } = loadService();
    createMock.mockRejectedValueOnce(new Error('network down'));

    await expect(initializeXMTP()).rejects.toThrow('network down');
    await expect(initializeXMTP()).resolves.toBeDefined();
    expect(createMock).toHaveBeenCalledTimes(2);
  });
});

describe('sendMessage', () => {
  it('finds or creates a DM and sends the text', async () => {
    const { sendMessage } = loadService();
    const { client, dm } = makeClient();

    const id = await sendMessage(client as never, RECIPIENT, '  Hi!  ');

    expect(id).toBe('message-id');
    expect(
      client.conversations.findOrCreateDmWithIdentity,
    ).toHaveBeenCalledWith(
      expect.objectContaining({ identifier: RECIPIENT, kind: 'ETHEREUM' }),
    );
    expect(dm.send).toHaveBeenCalledWith('Hi!');
  });

  it('rejects an invalid address without touching the network', async () => {
    const { sendMessage } = loadService();
    const { client } = makeClient();

    await expect(
      sendMessage(client as never, 'not-an-address', 'Hi'),
    ).rejects.toThrow('not a valid Ethereum address');
    expect(client.canMessage).not.toHaveBeenCalled();
  });

  it('rejects a recipient who is not on XMTP', async () => {
    const { sendMessage } = loadService();
    const { client } = makeClient(false);

    await expect(sendMessage(client as never, RECIPIENT, 'Hi')).rejects.toThrow(
      'not registered on XMTP',
    );
    expect(
      client.conversations.findOrCreateDmWithIdentity,
    ).not.toHaveBeenCalled();
  });
});

describe('sendMediaMessage', () => {
  const media = {
    uri: 'file:///data/documents/media/a.pdf',
    name: 'a.pdf',
    mime: 'application/pdf',
    size: 2048,
  };

  it('sends a small file inline as an attachment', async () => {
    const { sendMediaMessage } = loadService();
    const { client, dm } = makeClient();

    const id = await sendMediaMessage(client as never, RECIPIENT, media);

    expect(id).toBe('message-id');
    expect(dm.send).toHaveBeenCalledWith({
      attachment: {
        filename: 'a.pdf',
        mimeType: 'application/pdf',
        data: 'BASE64DATA',
      },
    });
    expect(mockEncryptAttachment).not.toHaveBeenCalled();
  });

  it('refuses a file over the IPFS limit, before any network call', async () => {
    const { sendMediaMessage } = loadService();
    const { client } = makeClient();

    await expect(
      sendMediaMessage(client as never, RECIPIENT, {
        ...media,
        size: 10 * 1024 * 1024 + 1,
      }),
    ).rejects.toThrow('too large');
    expect(client.canMessage).not.toHaveBeenCalled();
  });

  it('sends a large file as an encrypted remote attachment', async () => {
    const { sendMediaMessage, MAX_INLINE_ATTACHMENT_BYTES } = loadService();
    const { client, dm } = makeClient();
    const metadata = {
      filename: 'a.pdf',
      secret: 's',
      salt: 'l',
      nonce: 'n',
      contentDigest: 'd',
      contentLength: '9',
    };
    mockEncryptAttachment.mockResolvedValue({
      encryptedLocalFileUri: 'file:///cache/enc',
      metadata,
    });
    const upload = jest.fn(async () => 'https://files.example/enc');

    await sendMediaMessage(
      client as never,
      RECIPIENT,
      { ...media, size: MAX_INLINE_ATTACHMENT_BYTES + 1 },
      upload,
    );

    expect(mockEncryptAttachment).toHaveBeenCalledWith('installation-1', {
      fileUri: media.uri,
      mimeType: 'application/pdf',
      filename: 'a.pdf',
    });
    // Загружается только шифротекст.
    expect(upload).toHaveBeenCalledWith('file:///cache/enc');
    expect(dm.send).toHaveBeenCalledWith({
      remoteAttachment: {
        ...metadata,
        scheme: 'https://',
        url: 'https://files.example/enc',
      },
    });
  });

  it('rejects a host that does not return https', async () => {
    const { sendMediaMessage, MAX_INLINE_ATTACHMENT_BYTES } = loadService();
    const { client, dm } = makeClient();
    mockEncryptAttachment.mockResolvedValue({
      encryptedLocalFileUri: 'file:///cache/enc',
      metadata: {},
    });

    await expect(
      sendMediaMessage(
        client as never,
        RECIPIENT,
        { ...media, size: MAX_INLINE_ATTACHMENT_BYTES + 1 },
        async () => 'http://insecure.example/enc',
      ),
    ).rejects.toThrow('https');
    expect(dm.send).not.toHaveBeenCalled();
  });

  it('rejects a bad address and an unregistered recipient', async () => {
    const { sendMediaMessage } = loadService();
    await expect(
      sendMediaMessage(makeClient().client as never, 'nope', media),
    ).rejects.toThrow('valid Ethereum address');
    await expect(
      sendMediaMessage(makeClient(false).client as never, RECIPIENT, media),
    ).rejects.toThrow('not registered');
  });
});

describe('receiving messages', () => {
  const ALICE = '0xd8da6bf26964af9d7eed9e10c3c4a5f7b0e1f1a3';
  const ALICE_CHECKSUM = getAddress(ALICE);

  const decoded = (overrides: Record<string, unknown> = {}) => ({
    id: 'm1',
    senderInboxId: 'alice-inbox',
    sentNs: 1_700_000_000_000 * 1e6,
    nativeContent: { text: 'hello' },
    ...overrides,
  });

  const makeListeningClient = (dms: { messages: jest.Mock }[] = []) => {
    const streamed: {
      callback?: (m: unknown) => Promise<void>;
      onClose?: () => void;
    } = {};
    const client = {
      inboxId: 'me-inbox',
      conversations: {
        streamAllMessages: jest.fn(
          async (callback, _type, _consent, onClose) => {
            streamed.callback = callback;
            streamed.onClose = onClose;
          },
        ),
        cancelStreamAllMessages: jest.fn(),
        syncAllConversations: jest.fn(async () => 0),
        listDms: jest.fn(async () => dms),
      },
      deleteLocalDatabase: jest.fn(async () => {}),
    };
    return { client, streamed };
  };

  beforeEach(() => {
    mockInboxStates.mockReset();
    mockInboxStates.mockResolvedValue([
      { identities: [{ kind: 'ETHEREUM', identifier: ALICE }] },
    ]);
  });

  describe('toIncomingMessage', () => {
    it('turns a text message into a plain object with the sender address', async () => {
      const { toIncomingMessage } = loadService();
      const { client } = makeListeningClient();

      const incoming = await toIncomingMessage(
        client as never,
        decoded() as never,
      );

      expect(incoming).toEqual({
        id: 'm1',
        from: ALICE_CHECKSUM,
        sentAt: 1_700_000_000_000,
        text: 'hello',
      });
      expect(mockInboxStates).toHaveBeenCalledWith('dev', ['alice-inbox']);
    });

    it('asks XMTP for an inbox only once', async () => {
      const { toIncomingMessage } = loadService();
      const { client } = makeListeningClient();

      await toIncomingMessage(client as never, decoded() as never);
      await toIncomingMessage(client as never, decoded({ id: 'm2' }) as never);

      expect(mockInboxStates).toHaveBeenCalledTimes(1);
    });

    it('carries inline attachments and notes external ones without fetching', async () => {
      const { toIncomingMessage } = loadService();
      const { client } = makeListeningClient();

      const inline = await toIncomingMessage(
        client as never,
        decoded({
          nativeContent: {
            attachment: {
              filename: 'a.png',
              mimeType: 'image/png',
              data: 'QUJD',
            },
          },
        }) as never,
      );
      const external = await toIncomingMessage(
        client as never,
        decoded({
          nativeContent: {
            remoteAttachment: {
              filename: 'big.zip',
              url: 'https://x.example/f',
            },
          },
        }) as never,
      );

      expect(inline?.attachment).toEqual({
        filename: 'a.png',
        mimeType: 'image/png',
        data: 'QUJD',
      });
      expect(external).toMatchObject({
        externalAttachment: { filename: 'big.zip' },
      });
      expect(JSON.stringify(external)).not.toContain('x.example');
    });

    it('ignores our own messages, other content types and unknown senders', async () => {
      const { toIncomingMessage } = loadService();
      const { client } = makeListeningClient();

      expect(
        await toIncomingMessage(
          client as never,
          decoded({ senderInboxId: 'me-inbox' }) as never,
        ),
      ).toBeNull();
      expect(
        await toIncomingMessage(
          client as never,
          decoded({ nativeContent: { reaction: { content: '👍' } } }) as never,
        ),
      ).toBeNull();

      mockInboxStates.mockResolvedValue([{ identities: [] }]);
      expect(
        await toIncomingMessage(
          client as never,
          decoded({ senderInboxId: 'stranger' }) as never,
        ),
      ).toBeNull();
    });
  });

  describe('listenForMessages', () => {
    it('streams direct messages and passes each to the callback', async () => {
      const { listenForMessages } = loadService();
      const { client, streamed } = makeListeningClient();
      const received = jest.fn();

      await listenForMessages(client as never, received);
      expect(client.conversations.streamAllMessages).toHaveBeenCalledWith(
        expect.any(Function),
        'all',
        undefined,
        expect.any(Function),
      );

      await streamed.callback!(decoded());
      await streamed.callback!(
        decoded({ id: 'mine', senderInboxId: 'me-inbox' }),
      );

      expect(received).toHaveBeenCalledTimes(1);
      expect(received).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'm1', text: 'hello' }),
      );
    });

    it('keeps going when the callback throws', async () => {
      const { listenForMessages } = loadService();
      const { client, streamed } = makeListeningClient();
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const received = jest
        .fn()
        .mockRejectedValueOnce(new Error('disk full'))
        .mockResolvedValue(undefined);

      await listenForMessages(client as never, received);
      await streamed.callback!(decoded({ id: 'a' }));
      await streamed.callback!(decoded({ id: 'b' }));

      expect(received).toHaveBeenCalledTimes(2);
      // В лог попадает только причина, текст сообщения никогда.
      expect(warn.mock.calls.flat().join(' ')).not.toContain('hello');
      warn.mockRestore();
    });

    it('replays messages missed while offline, oldest first', async () => {
      const { listenForMessages } = loadService();
      const dmA = {
        messages: jest.fn(async () => [
          decoded({ id: 'late', sentNs: 3e15 }),
          decoded({ id: 'early', sentNs: 1e15 }),
        ]),
      };
      const dmB = {
        messages: jest.fn(async () => [decoded({ id: 'mid', sentNs: 2e15 })]),
      };
      const { client } = makeListeningClient([dmA, dmB]);
      const received = jest.fn();

      await listenForMessages(client as never, received, 5000);

      expect(client.conversations.syncAllConversations).toHaveBeenCalled();
      expect(dmA.messages).toHaveBeenCalledWith(
        expect.objectContaining({
          afterNs: 5000 * 1e6,
          excludeSenderInboxIds: ['me-inbox'],
        }),
      );
      expect(received.mock.calls.map(call => call[0].id)).toEqual([
        'early',
        'mid',
        'late',
      ]);
    });

    it('still listens when catching up fails', async () => {
      const { listenForMessages } = loadService();
      const { client } = makeListeningClient();
      client.conversations.syncAllConversations.mockRejectedValue(
        new Error('x'),
      );
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

      await expect(
        listenForMessages(client as never, jest.fn()),
      ).resolves.toEqual(expect.any(Function));
      warn.mockRestore();
    });

    it('reopens a stream that closes, and stops for good when told to', async () => {
      jest.useFakeTimers();
      const { listenForMessages } = loadService();
      const { client, streamed } = makeListeningClient();

      const stop = await listenForMessages(client as never, jest.fn());
      streamed.onClose!();
      expect(
        client.conversations.cancelStreamAllMessages,
      ).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(5000);
      expect(client.conversations.streamAllMessages).toHaveBeenCalledTimes(2);

      stop();
      expect(
        client.conversations.cancelStreamAllMessages,
      ).toHaveBeenCalledTimes(2);
      streamed.onClose!();
      await jest.advanceTimersByTimeAsync(10000);
      expect(client.conversations.streamAllMessages).toHaveBeenCalledTimes(2);
      jest.useRealTimers();
    });
    it('keeps retrying when a reopen attempt fails', async () => {
      jest.useFakeTimers();
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const { listenForMessages } = loadService();
      const { client, streamed } = makeListeningClient();

      const stop = await listenForMessages(client as never, jest.fn());
      client.conversations.streamAllMessages.mockRejectedValueOnce(
        new Error('offline'),
      );
      streamed.onClose!();
      await jest.advanceTimersByTimeAsync(5000); // переоткрытие не удалось
      await jest.advanceTimersByTimeAsync(5000); // и пробуем снова
      expect(client.conversations.streamAllMessages).toHaveBeenCalledTimes(3);

      stop();
      await jest.advanceTimersByTimeAsync(20000);
      expect(client.conversations.streamAllMessages).toHaveBeenCalledTimes(3);
      warn.mockRestore();
      jest.useRealTimers();
    });
  });

  describe('resetXMTP', () => {
    it('deletes the local database and forgets the session', async () => {
      const { initializeXMTP, resetXMTP } = loadService();
      const { client } = makeListeningClient();
      createMock.mockResolvedValue(client);
      await initializeXMTP();

      await resetXMTP();

      expect(client.conversations.cancelStreamAllMessages).toHaveBeenCalled();
      expect(client.deleteLocalDatabase).toHaveBeenCalled();
      await initializeXMTP();
      expect(createMock).toHaveBeenCalledTimes(2);
    });

    it('does nothing when there is no session, and can delete the DB key', async () => {
      const { resetXMTP, clearXMTPKey } = loadService();
      await expect(resetXMTP()).resolves.toBeUndefined();
      const keychain = require('react-native-keychain');
      await keychain.setGenericPassword('xmtp-db', '0x00', {
        service: 'com.hybridmessenger.xmtp-db-key',
      });

      await clearXMTPKey();

      expect(
        await keychain.getGenericPassword({
          service: 'com.hybridmessenger.xmtp-db-key',
        }),
      ).toBe(false);
    });
  });
});

describe('message ids (HybridText)', () => {
  it('registers the codec when creating the client', async () => {
    const { initializeXMTP } = loadService();

    await initializeXMTP();

    const [, options] = createMock.mock.calls[0];
    expect(
      options.codecs.map(
        (codec: { contentType: { typeId: string } }) =>
          codec.contentType.typeId,
      ),
    ).toEqual(['text', 'ipfs-file', 'reaction', 'wallet-key']);
  });

  it('sends plain text as before when there is no message id', async () => {
    const { sendMessage } = loadService();
    const { client, dm } = makeClient();

    await sendMessage(client as never, RECIPIENT, 'Hi');

    expect(dm.send).toHaveBeenCalledWith('Hi');
  });

  it('sends the app message id along when it has one', async () => {
    const { sendMessage } = loadService();
    const { client, dm } = makeClient();

    await sendMessage(client as never, RECIPIENT, ' Hi ', 'msg-1-abc');

    expect(dm.send).toHaveBeenCalledWith(
      { id: 'msg-1-abc', text: 'Hi' },
      {
        contentType: {
          authorityId: 'hybridmessenger.app',
          typeId: 'text',
          versionMajor: 1,
          versionMinor: 0,
        },
      },
    );
  });

  it('reads the sender message id from an incoming message', async () => {
    const { toIncomingMessage } = loadService();
    mockInboxStates.mockResolvedValue([
      {
        identities: [
          {
            kind: 'ETHEREUM',
            identifier: '0xd8da6bf26964af9d7eed9e10c3c4a5f7b0e1f1a3',
          },
        ],
      },
    ]);
    const content = jest.fn(() => ({ id: 'msg-1-abc', text: 'Hi' }));

    const incoming = await toIncomingMessage(
      { inboxId: 'me' } as never,
      {
        id: 'xmtp-id',
        senderInboxId: 'alice',
        sentNs: 1e15,
        contentTypeId: 'hybridmessenger.app/text:1.0',
        nativeContent: { encoded: '{}' },
        content,
      } as never,
    );

    expect(incoming).toMatchObject({
      id: 'xmtp-id',
      senderMessageId: 'msg-1-abc',
      text: 'Hi',
    });
  });
});

describe('large files over IPFS', () => {
  const CID = 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy';
  const KEY = 'c'.repeat(64);
  const big = {
    uri: 'file:///data/documents/media/film.mp4',
    name: 'film.mp4',
    mime: 'video/mp4',
    size: 3 * 1024 * 1024,
  };

  beforeEach(() => {
    mockUploadEncryptedFile.mockReset();
    mockUploadEncryptedFile.mockResolvedValue({ cid: CID, key: KEY });
    mockEncryptAttachment.mockClear();
  });

  it('uploads the encrypted file and sends only the CID and key over XMTP', async () => {
    const { sendMediaMessage } = loadService();
    const { client, dm } = makeClient();

    await sendMediaMessage(client as never, RECIPIENT, big);

    expect(mockUploadEncryptedFile).toHaveBeenCalledWith(big.uri, big.size);
    expect(dm.send).toHaveBeenCalledWith(
      {
        cid: CID,
        key: KEY,
        name: 'film.mp4',
        mime: 'video/mp4',
        size: big.size,
      },
      {
        contentType: expect.objectContaining({
          authorityId: 'hybridmessenger.app',
          typeId: 'ipfs-file',
        }),
      },
    );
    expect(mockEncryptAttachment).not.toHaveBeenCalled();
  });

  it('uploads nothing for a recipient who is not on XMTP', async () => {
    const { sendMediaMessage } = loadService();

    await expect(
      sendMediaMessage(makeClient(false).client as never, RECIPIENT, big),
    ).rejects.toThrow('not registered');
    expect(mockUploadEncryptedFile).not.toHaveBeenCalled();
  });

  it('fails when the upload fails, and sends nothing', async () => {
    const { sendMediaMessage } = loadService();
    const { client, dm } = makeClient();
    mockUploadEncryptedFile.mockRejectedValue(
      new Error('IPFS upload failed (HTTP 401)'),
    );

    await expect(
      sendMediaMessage(client as never, RECIPIENT, big),
    ).rejects.toThrow('HTTP 401');
    expect(dm.send).not.toHaveBeenCalled();
  });

  it('reads an incoming IPFS file reference', async () => {
    const { toIncomingMessage } = loadService();
    mockInboxStates.mockResolvedValue([
      { identities: [{ kind: 'ETHEREUM', identifier: RECIPIENT }] },
    ]);
    const file = { cid: CID, key: KEY, name: 'a.zip', mime: 'x/y', size: 9 };

    const incoming = await toIncomingMessage(
      { inboxId: 'me-inbox' } as never,
      {
        id: 'm9',
        senderInboxId: 'peer-inbox',
        sentNs: 5e15,
        contentTypeId: 'hybridmessenger.app/ipfs-file:1.0',
        nativeContent: {},
        content: () => file,
      } as never,
    );

    expect(incoming).toEqual({
      id: 'm9',
      from: getAddress(RECIPIENT),
      sentAt: 5e9,
      ipfsFile: file,
    });
  });
});

describe('syncHistory', () => {
  const PEER_A = '0x2222222222222222222222222222222222222222';
  const PEER_B = '0x3333333333333333333333333333333333333333';

  const msg = (
    id: string,
    sentMs: number,
    sender = 'peer',
    extra: Record<string, unknown> = {},
  ) => ({
    id,
    senderInboxId: sender === 'me' ? 'me-inbox' : `${sender}-inbox`,
    sentNs: sentMs * 1e6,
    nativeContent: { text: `text ${id}` },
    ...extra,
  });

  // Отдаёт `all` от новых к старым с учётом limit и beforeNs.
  const dmWith = (peerInbox: string, all: ReturnType<typeof msg>[]) => ({
    peerInboxId: jest.fn(async () => peerInbox),
    messages: jest.fn(
      async (opts: { limit: number; beforeNs?: number; direction: string }) =>
        [...all]
          .sort((a, b) => b.sentNs - a.sentNs)
          .filter(m => opts.beforeNs === undefined || m.sentNs < opts.beforeNs)
          .slice(0, opts.limit),
    ),
  });

  const clientWith = (dms: unknown[]) => ({
    inboxId: 'me-inbox',
    conversations: {
      syncAllConversations: jest.fn(async () => ({})),
      listDms: jest.fn(async () => dms),
    },
  });

  beforeEach(() => {
    mockInboxStates.mockReset();
    mockInboxStates.mockImplementation(async (_env, [inboxId]) => [
      {
        identities: [
          {
            kind: 'ETHEREUM',
            identifier:
              inboxId === 'a-inbox'
                ? PEER_A
                : inboxId === 'b-inbox'
                ? PEER_B
                : 'not-an-address',
          },
        ],
      },
    ]);
  });

  it('pulls both directions from every DM, oldest first', async () => {
    const { syncHistory } = loadService();
    const client = clientWith([
      dmWith('a-inbox', [msg('a1', 1000, 'a'), msg('a2', 3000, 'me')]),
      dmWith('b-inbox', [msg('b1', 2000, 'b')]),
    ]);
    const received: unknown[] = [];

    const count = await syncHistory(client as never, m => {
      received.push(m);
    });

    expect(client.conversations.syncAllConversations).toHaveBeenCalled();
    expect(count).toBe(3);
    expect(received).toEqual([
      { id: 'a1', sentAt: 1000, text: 'text a1', from: getAddress(PEER_A) },
      { id: 'b1', sentAt: 2000, text: 'text b1', from: getAddress(PEER_B) },
      // Своё сообщение: в `from` собеседник (то есть чат), стоит флаг `own`.
      {
        id: 'a2',
        sentAt: 3000,
        text: 'text a2',
        from: getAddress(PEER_A),
        own: true,
      },
    ]);
  });

  it('pages back through long conversations and stops at the cap', async () => {
    const { syncHistory, HISTORY_PAGE_SIZE } = loadService();
    const all = Array.from({ length: 250 }, (_, i) =>
      msg(`m${i}`, 10_000 + i, 'a'),
    );
    const dm = dmWith('a-inbox', all);
    const received: { id: string }[] = [];

    await syncHistory(
      clientWith([dm]) as never,
      m => {
        received.push(m);
      },
      220,
    );

    expect(received).toHaveLength(220);
    // Последние 220, выдаются от старых к новым.
    expect(received[0].id).toBe('m30');
    expect(received[219].id).toBe('m249');
    expect(dm.messages).toHaveBeenCalledTimes(3);
    expect(dm.messages.mock.calls[0][0]).toMatchObject({
      limit: HISTORY_PAGE_SIZE,
      direction: 'DESCENDING',
    });
    expect(dm.messages.mock.calls[1][0].beforeNs).toBe((10_000 + 150) * 1e6);
    expect(dm.messages.mock.calls[2][0].limit).toBe(20);
  });

  it('skips DMs whose peer has no Ethereum address, and unknown content', async () => {
    const { syncHistory } = loadService();
    const received: unknown[] = [];

    await syncHistory(
      clientWith([
        dmWith('x-inbox', [msg('x1', 1, 'x')]),
        dmWith('a-inbox', [
          msg('reaction', 2, 'a', { nativeContent: { reaction: {} } }),
          msg('ok', 3, 'a'),
        ]),
      ]) as never,
      m => {
        received.push(m);
      },
    );

    expect(received).toEqual([expect.objectContaining({ id: 'ok' })]);
  });

  it('carries on when the handler fails for one message', async () => {
    const { syncHistory } = loadService();
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const seen: string[] = [];

    const count = await syncHistory(
      clientWith([
        dmWith('a-inbox', [msg('bad', 1, 'a'), msg('good', 2, 'a')]),
      ]) as never,
      async m => {
        seen.push(m.id);
        if (m.id === 'bad') {
          throw new Error('db full');
        }
      },
    );

    expect(seen).toEqual(['bad', 'good']);
    expect(count).toBe(2);
  });

  it('fails as a whole when XMTP cannot sync', async () => {
    const { syncHistory } = loadService();
    const client = clientWith([]);
    client.conversations.syncAllConversations.mockRejectedValue(
      new Error('network down'),
    );

    await expect(syncHistory(client as never, () => {})).rejects.toThrow(
      'network down',
    );
  });
});
