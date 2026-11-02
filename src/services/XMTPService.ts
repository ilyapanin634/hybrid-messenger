import * as Keychain from 'react-native-keychain';
import {
  getAddress,
  getBytes,
  hexlify,
  isAddress,
  randomBytes,
  type BaseWallet,
} from 'ethers';
import {
  Client,
  PublicIdentity,
  encryptAttachment,
  type DecodedMessage,
  type Signer,
  type XMTPEnvironment,
} from '@xmtp/react-native-sdk';
import { loadWallet } from './WalletService';
import { readBase64 } from './MediaService';
import {
  HYBRID_TEXT_TYPE,
  HYBRID_TEXT_TYPE_ID,
  HybridTextCodec,
  type HybridText,
} from './HybridTextCodec';

// `dev` is XMTP's free test network. Debug builds use it; release builds
// (where __DEV__ is false) talk to the real `production` network, so a shipped
// app can never end up on the test network by accident.
export const XMTP_ENV: XMTPEnvironment = __DEV__ ? 'dev' : 'production';

// XMTP encrypts its local database with this key. It must stay the same across
// launches: a new key makes the old database unreadable and registers a new
// installation, and XMTP limits installations per inbox. Like the wallet key,
// it is kept only in secure storage and never logged.
const DB_KEY_SERVICE = 'com.hybridmessenger.xmtp-db-key';
const DB_KEY_LENGTH = 32;

export type XMTPSession = {
  client: Client;
  address: string;
};

let session: Promise<XMTPSession> | null = null;

const loadDbEncryptionKey = async (): Promise<Uint8Array> => {
  const stored = await Keychain.getGenericPassword({
    service: DB_KEY_SERVICE,
  });
  if (stored) {
    const key = getBytes(stored.password);
    if (key.length !== DB_KEY_LENGTH) {
      throw new Error('Stored XMTP database key is invalid');
    }
    return key;
  }

  const key = randomBytes(DB_KEY_LENGTH);
  const saved = await Keychain.setGenericPassword('xmtp-db', hexlify(key), {
    service: DB_KEY_SERVICE,
    accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    storage: Keychain.STORAGE_TYPE.AES_GCM_NO_AUTH,
  });
  if (!saved) {
    throw new Error('Failed to save XMTP database key to secure storage');
  }
  return key;
};

const createSigner = (wallet: BaseWallet): Signer => ({
  getIdentifier: async () => new PublicIdentity(wallet.address, 'ETHEREUM'),
  // A plain externally owned account: no chain ID or block number needed.
  signerType: () => 'EOA',
  getChainId: () => undefined,
  getBlockNumber: () => undefined,
  signMessage: async (message: string) => ({
    signature: await wallet.signMessage(message),
  }),
});

/**
 * Loads the device wallet and connects it to XMTP. Returns the same session on
 * every call, so the app never registers more than one installation at a time.
 */
export const initializeXMTP = (): Promise<XMTPSession> => {
  if (!session) {
    session = (async () => {
      const wallet = await loadWallet();
      const dbEncryptionKey = await loadDbEncryptionKey();
      const client = await Client.create(createSigner(wallet), {
        env: XMTP_ENV,
        dbEncryptionKey,
        codecs: [new HybridTextCodec()],
      });
      return { client, address: wallet.address };
    })();
    session.catch(() => {
      session = null;
    });
  }
  return session;
};

const findDm = async (client: Client, recipientAddress: string) => {
  if (!isAddress(recipientAddress)) {
    throw new Error('Recipient is not a valid Ethereum address');
  }
  const recipient = new PublicIdentity(recipientAddress, 'ETHEREUM');
  const reachable = await client.canMessage([recipient]);
  if (!reachable[recipient.identifier]) {
    throw new Error('Recipient is not registered on XMTP');
  }
  return client.conversations.findOrCreateDmWithIdentity(recipient);
};

/**
 * Sends `text` to `recipientAddress` in a 1:1 conversation, creating the
 * conversation on first contact. Returns the XMTP message ID.
 * With `messageId` (the app's own id for the message) the text goes out as a
 * HybridText, so the receiver can tell it is a copy of one it already has.
 */
export const sendMessage = async (
  client: Client,
  recipientAddress: string,
  text: string,
  messageId?: string,
): Promise<string> => {
  if (!isAddress(recipientAddress)) {
    throw new Error('Recipient is not a valid Ethereum address');
  }
  const body = text.trim();
  if (!body) {
    throw new Error('Cannot send an empty message');
  }

  const dm = await findDm(client, recipientAddress);
  if (messageId) {
    const content: HybridText = { id: messageId, text: body };
    return dm.send(content, { contentType: HYBRID_TEXT_TYPE });
  }
  return dm.send(body);
};

// An XMTP message is limited to about 1 MB; base64 adds a third on top.
export const MAX_INLINE_ATTACHMENT_BYTES = 700 * 1024;

export type OutgoingMedia = {
  uri: string;
  name: string;
  mime: string;
  size: number;
};

/**
 * Uploads an encrypted file to some host and resolves to its https:// URL.
 * XMTP remote attachments need one, but the app has no host configured: it
 * would be a network request to something other than XMTP.
 */
export type AttachmentUploader = (encryptedFileUri: string) => Promise<string>;

/**
 * Sends a file in a 1:1 conversation. Files up to MAX_INLINE_ATTACHMENT_BYTES
 * travel inside the XMTP message itself (the `attachment` content type).
 * Larger files go as a `remoteAttachment`: encrypted locally, uploaded with
 * `upload`, and only the URL and decryption keys go through XMTP. Without an
 * `upload` function, a large file is refused.
 */
export const sendMediaMessage = async (
  client: Client,
  recipientAddress: string,
  media: OutgoingMedia,
  upload?: AttachmentUploader,
): Promise<string> => {
  if (!isAddress(recipientAddress)) {
    throw new Error('Recipient is not a valid Ethereum address');
  }
  const inline = media.size <= MAX_INLINE_ATTACHMENT_BYTES;
  if (!inline && !upload) {
    throw new Error('Attachment is too large to send without file hosting');
  }

  const dm = await findDm(client, recipientAddress);

  if (inline) {
    const data = await readBase64(media.uri);
    return dm.send({
      attachment: { filename: media.name, mimeType: media.mime, data },
    });
  }

  const encrypted = await encryptAttachment(client.installationId, {
    fileUri: media.uri,
    mimeType: media.mime,
    filename: media.name,
  });
  const url = await upload!(encrypted.encryptedLocalFileUri);
  if (!url.startsWith('https://')) {
    throw new Error('Attachment host must return an https:// URL');
  }
  return dm.send({
    remoteAttachment: { ...encrypted.metadata, scheme: 'https://', url },
  });
};

export type IncomingXMTPMessage = {
  // XMTP's own message id.
  id: string;
  // The id the sender's app gave this message (HybridText), when it has one.
  senderMessageId?: string;
  // The sender's Ethereum address, resolved through XMTP.
  from: string;
  // When the sender sent it, in ms.
  sentAt: number;
  text?: string;
  // A file that arrived inside the message (base64 data).
  attachment?: { filename: string; mimeType: string; data: string };
  // A file that sits on somebody's server. It is NOT downloaded: that would be
  // a request to something other than XMTP.
  externalAttachment?: { filename: string };
};

// inboxId -> address. An inbox's first Ethereum identity does not change.
const addressByInbox = new Map<string, string>();

const resolveAddress = async (inboxId: string): Promise<string | null> => {
  const known = addressByInbox.get(inboxId);
  if (known) {
    return known;
  }
  const [state] = await Client.inboxStatesForInboxIds(XMTP_ENV, [inboxId]);
  const identity = state?.identities.find(
    candidate => candidate.kind === 'ETHEREUM',
  );
  if (!identity || !isAddress(identity.identifier)) {
    return null;
  }
  const address = getAddress(identity.identifier);
  addressByInbox.set(inboxId, address);
  return address;
};

/**
 * Turns an XMTP message into a plain object, or null for anything that is not
 * a text or a file from someone else (reactions, receipts, group updates, our
 * own messages).
 */
export const toIncomingMessage = async (
  client: Client,
  message: DecodedMessage,
): Promise<IncomingXMTPMessage | null> => {
  if (message.senderInboxId === client.inboxId) {
    return null;
  }
  const content = message.nativeContent;
  const base = { id: message.id, sentAt: Math.floor(message.sentNs / 1e6) };

  let body: Partial<IncomingXMTPMessage>;
  if (message.contentTypeId === HYBRID_TEXT_TYPE_ID) {
    const { id, text } = message.content() as unknown as HybridText;
    body = { senderMessageId: id, text };
  } else if (typeof content.text === 'string') {
    body = { text: content.text };
  } else if (content.attachment) {
    const { filename, mimeType, data } = content.attachment;
    body = { attachment: { filename, mimeType, data } };
  } else if (content.remoteAttachment) {
    body = {
      externalAttachment: { filename: content.remoteAttachment.filename ?? '' },
    };
  } else {
    return null;
  }

  const from = await resolveAddress(message.senderInboxId);
  return from ? { ...base, ...body, from } : null;
};

const RECONNECT_DELAY_MS = 5000;
// How many recent messages per conversation to look at when catching up.
const CATCH_UP_LIMIT = 50;

/**
 * Calls `onMessageReceived` for every new message from other people in 1:1
 * conversations, using XMTP's message stream. Also replays what arrived while
 * the app was closed or offline: messages sent after `sinceMs`, up to
 * CATCH_UP_LIMIT per conversation, oldest first (the same message may be
 * delivered more than once: the caller drops duplicates by id).
 * Reopens the stream if it drops. Resolves to a function that stops listening.
 */
export const listenForMessages = async (
  client: Client,
  onMessageReceived: (message: IncomingXMTPMessage) => void | Promise<void>,
  sinceMs = 0,
): Promise<() => void> => {
  let stopped = false;
  let retry: ReturnType<typeof setTimeout> | null = null;

  const handle = async (message: DecodedMessage) => {
    try {
      const incoming = await toIncomingMessage(client, message);
      if (incoming) {
        await onMessageReceived(incoming);
      }
    } catch (error) {
      // Log only the reason: never message contents.
      console.warn(
        'Skipped an incoming XMTP message:',
        error instanceof Error ? error.message : 'unknown error',
      );
    }
  };

  const scheduleReopen = () => {
    if (stopped) {
      return;
    }
    retry = setTimeout(() => {
      retry = null;
      if (stopped) {
        return;
      }
      open().catch(() => {
        console.warn('XMTP stream could not reopen');
        // Keep trying: a failed reopen must not end live delivery for good.
        scheduleReopen();
      });
    }, RECONNECT_DELAY_MS);
  };

  const open = async (): Promise<void> => {
    await client.conversations.streamAllMessages(
      handle,
      'dms',
      undefined,
      () => {
        if (stopped) {
          return;
        }
        client.conversations.cancelStreamAllMessages();
        scheduleReopen();
      },
    );
  };

  await open();

  try {
    await client.conversations.syncAllConversations();
    const dms = await client.conversations.listDms();
    const missed: DecodedMessage[] = [];
    for (const dm of dms) {
      missed.push(
        ...(await dm.messages({
          limit: CATCH_UP_LIMIT,
          afterNs: sinceMs * 1e6,
          excludeSenderInboxIds: [client.inboxId],
        })),
      );
    }
    missed.sort((a, b) => a.sentNs - b.sentNs);
    for (const message of missed) {
      await handle(message);
    }
  } catch (error) {
    console.warn(
      'XMTP catch-up failed:',
      error instanceof Error ? error.message : 'unknown error',
    );
  }

  return () => {
    stopped = true;
    if (retry) {
      clearTimeout(retry);
    }
    client.conversations.cancelStreamAllMessages();
  };
};

/**
 * Forgets the cached session (and the local XMTP database when one is open),
 * so the next initializeXMTP() starts from the current wallet. Used on sign-out.
 */
export const resetXMTP = async (): Promise<void> => {
  const current = session;
  session = null;
  addressByInbox.clear();
  if (!current) {
    return;
  }
  try {
    const { client } = await current;
    client.conversations.cancelStreamAllMessages();
    await client.deleteLocalDatabase();
  } catch {
    // The session never started, or the database is already gone.
  }
};

/** Name of the key store entry; exported so sign-out can delete it. */
export const clearXMTPKey = (): Promise<boolean> =>
  Keychain.resetGenericPassword({ service: DB_KEY_SERVICE });
