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
import * as IPFSService from './IPFSService';
import {
  IPFS_FILE_TYPE,
  IPFS_FILE_TYPE_ID,
  IPFSFileCodec,
  type IPFSFile,
} from './IPFSFileCodec';
import {
  HYBRID_TEXT_TYPE,
  HYBRID_TEXT_TYPE_ID,
  HybridTextCodec,
  type HybridText,
} from './HybridTextCodec';

// ─── XMTP: онлайн-транспорт. Как устроено и почему так ────────────────────
//
// XMTP — децентрализованная сеть сообщений поверх MLS (тот же протокол
// сквозного шифрования, что у современных мессенджеров). Мы выбрали её,
// потому что она не требует своего сервера и логинится обычным
// Ethereum-кошельком: та же личность, что и в Bluetooth-mesh.
//
// Ключевые решения в этом файле:
//
// 1. Одна сессия на запуск (initializeXMTP кэширует промис). Каждый
//    Client.create() без старой базы регистрирует новую «installation», а
//    XMTP ограничивает их число на inbox. Поэтому и ключ локальной базы XMTP
//    (DB_KEY_SERVICE) обязан быть постоянным: новый ключ = новая база =
//    новая installation.
//
// 2. Сообщения отправляются только в 1:1 DM (findOrCreateDmWithIdentity) и
//    только после canMessage: адрес, никогда не заходивший в XMTP, не
//    получит сообщение, и лучше узнать это сразу (статус failed → mesh/повтор).
//
// 3. Свой тип контента HybridText ({id, text}) вместо обычного текста: XMTP
//    даёт сообщению СВОЙ id, а получателю нужно узнать копию сообщения, уже
//    пришедшего по Bluetooth. Поэтому наш id едет внутри. У других
//    XMTP-клиентов есть fallback — они покажут просто текст.
//
// 4. Файлы до 700 КБ — внутри сообщения (attachment): лимит XMTP-сообщения
//    около 1 МБ, а base64 раздувает данные на треть. Больше — через IPFS
//    (IPFSService): файл шифруется на телефоне, в XMTP уходят только CID и
//    ключ. Свой файловый сервер мы не держим принципиально.
//
// 5. Приём: стрим + догон. Стрим XMTP иногда обрывается молча, поэтому при
//    закрытии мы открываем его заново через 5 с (и повторяем, пока не
//    выйдет), а при каждом старте догоняем пропущенное (syncAllConversations +
//    по 50 сообщений на DM после последнего известного). Дубли при этом
//    неизбежны — их отсекает MessengerService по id.
//
// 6. Адрес отправителя берём из данных личности XMTP (inboxStatesForInboxIds),
//    а не из содержимого сообщения: содержимое пишет отправитель, и он мог бы
//    назваться кем угодно.

// `dev` is XMTP's free test network. Debug builds use it; release builds
// (where __DEV__ is false) talk to the real `production` network, so a shipped
// app can never end up on the test network by accident.
export const XMTP_ENV: XMTPEnvironment = __DEV__ ? 'dev' : 'production';

// Ключ шифрования локальной базы XMTP (SQLCipher внутри SDK). Генерируется
// один раз и живёт в keychain рядом с кошельком: потеряв его, мы теряем и
// базу (историю, ключи групп), и получаем новую installation (см. п.1 выше).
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
  // Кэшируем именно промис, а не готовый клиент: два одновременных вызова
  // (стрим и отправка на старте) должны дождаться ОДНОГО Client.create().
  if (!session) {
    session = (async () => {
      const wallet = await loadWallet();
      const dbEncryptionKey = await loadDbEncryptionKey();
      const client = await Client.create(createSigner(wallet), {
        env: XMTP_ENV,
        dbEncryptionKey,
        codecs: [new HybridTextCodec(), new IPFSFileCodec()],
      });
      return { client, address: wallet.address };
    })();
    // Неудачный старт (нет сети) не кэшируется навсегда: следующий вызов
    // попробует снова.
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
  // canMessage до создания DM: иначе SDK создал бы «пустой» диалог с
  // адресом, которого нет в сети, и отправка упала бы позже и непонятнее.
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
 * Larger ones (up to IPFSService.MAX_IPFS_FILE_BYTES) are encrypted locally
 * and uploaded to IPFS; only the CID and the key go through XMTP
 * (IPFSFileCodec). With an `upload` function they go as an XMTP
 * `remoteAttachment` to that host instead.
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
  if (!inline && !upload && media.size > IPFSService.MAX_IPFS_FILE_BYTES) {
    throw new Error('Attachment is too large to send');
  }

  // Checked before any upload: nothing leaves the phone for an unreachable peer.
  const dm = await findDm(client, recipientAddress);

  if (inline) {
    const data = await readBase64(media.uri);
    return dm.send({
      attachment: { filename: media.name, mimeType: media.mime, data },
    });
  }

  if (!upload) {
    // Загрузка в IPFS — ПОСЛЕ findDm: если получатель недоступен в XMTP,
    // файл вообще не покидает телефон (ни байта на чужой узел).
    const { cid, key } = await IPFSService.uploadEncryptedFile(
      media.uri,
      media.size,
    );
    const content: IPFSFile = {
      cid,
      key,
      name: media.name,
      mime: media.mime,
      size: media.size,
    };
    return dm.send(content, { contentType: IPFS_FILE_TYPE });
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
  // An encrypted file on IPFS (CID + key), downloaded by the receiver.
  ipfsFile?: IPFSFile;
  // Only from syncHistory(): a message this account sent (from this or
  // another installation). Then `from` is the PEER's address, i.e. the chat
  // it belongs to, not the sender.
  own?: boolean;
};

// Кэш inboxId → адрес. Запрос личности — сетевой вызов; без кэша каждый
// входящий от одного собеседника стоил бы лишний запрос. Первая
// Ethereum-личность inbox не меняется, поэтому кэш не устаревает.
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
type MessageBody = Omit<IncomingXMTPMessage, 'id' | 'from' | 'sentAt'>;

/** What a message carries, or null for content the app does not show. */
const readBody = (message: DecodedMessage): MessageBody | null => {
  const content = message.nativeContent;
  if (message.contentTypeId === HYBRID_TEXT_TYPE_ID) {
    const { id, text } = message.content() as unknown as HybridText;
    return { senderMessageId: id, text };
  }
  if (message.contentTypeId === IPFS_FILE_TYPE_ID) {
    return { ipfsFile: message.content() as unknown as IPFSFile };
  }
  if (typeof content.text === 'string') {
    return { text: content.text };
  }
  if (content.attachment) {
    const { filename, mimeType, data } = content.attachment;
    return { attachment: { filename, mimeType, data } };
  }
  if (content.remoteAttachment) {
    return {
      externalAttachment: { filename: content.remoteAttachment.filename ?? '' },
    };
  }
  return null;
};

const baseOf = (message: DecodedMessage) => ({
  id: message.id,
  sentAt: Math.floor(message.sentNs / 1e6),
});

export const toIncomingMessage = async (
  client: Client,
  message: DecodedMessage,
): Promise<IncomingXMTPMessage | null> => {
  // Свои сообщения (в т.ч. отправленные с другой installation этого же
  // кошелька) стрим тоже присылает — в живом приёме их пропускаем, они уже
  // есть в базе. Только syncHistory забирает их намеренно.
  if (message.senderInboxId === client.inboxId) {
    return null;
  }
  const body = readBody(message);
  if (!body) {
    return null;
  }
  const from = await resolveAddress(message.senderInboxId);
  return from ? { ...baseOf(message), ...body, from } : null;
};

// 5 с между попытками переоткрыть стрим: достаточно, чтобы не долбить сеть
// в цикле при её отсутствии, и достаточно мало, чтобы пользователь не
// заметил паузы после кратковременного обрыва.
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
        // SDK сообщает о закрытии, но сам не переподключается. Явно
        // отменяем старый стрим (иначе нативная сторона держит два) и
        // открываем заново по таймеру.
        client.conversations.cancelStreamAllMessages();
        scheduleReopen();
      },
    );
  };

  // Порядок важен: сначала стрим, потом догон. Наоборот — сообщение,
  // пришедшее между догоном и открытием стрима, потерялось бы. Так оно
  // придёт дважды, а дубль отсечётся по id.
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

// History sync reads each DM newest first, a page at a time, and stops after
// HISTORY_MAX_PER_DM messages so a huge conversation can't stall the app.
export const HISTORY_PAGE_SIZE = 100;
export const HISTORY_MAX_PER_DM = 2000;
// Everything is collected in memory before it is sorted, and anyone can open
// a DM with you: cap the total too.
export const HISTORY_MAX_TOTAL = 10_000;

/**
 * Pulls the whole 1:1 history of this account from the XMTP network: what
 * other installations of the same wallet sent and received, which is what a
 * wallet restored from its seed phrase needs. Calls `onMessage` for every
 * message (both directions; own ones have `own: true` and `from` = the peer),
 * oldest first across all conversations, one at a time. A failing handler
 * skips that message only. Resolves to the number of messages handed over.
 *
 * Note: XMTP only gives a new installation the history its other
 * installations still hold (history sync), or what the network still keeps.
 */
export const syncHistory = async (
  client: Client,
  onMessage: (message: IncomingXMTPMessage) => void | Promise<void>,
  maxPerConversation: number = HISTORY_MAX_PER_DM,
): Promise<number> => {
  await client.conversations.syncAllConversations();
  const dms = await client.conversations.listDms();
  const collected: IncomingXMTPMessage[] = [];

  for (const dm of dms) {
    if (collected.length >= HISTORY_MAX_TOTAL) {
      break;
    }
    let peer: string | null = null;
    try {
      peer = await resolveAddress(await dm.peerInboxId());
    } catch {
      peer = null;
    }
    if (!peer) {
      continue;
    }
    let beforeNs: number | undefined;
    let taken = 0;
    while (taken < maxPerConversation && collected.length < HISTORY_MAX_TOTAL) {
      const limit = Math.min(
        HISTORY_PAGE_SIZE,
        maxPerConversation - taken,
        HISTORY_MAX_TOTAL - collected.length,
      );
      const page = (await dm.messages({
        limit,
        beforeNs,
        direction: 'DESCENDING',
      })) as DecodedMessage[];
      for (const message of page) {
        try {
          const body = readBody(message);
          if (body) {
            collected.push({
              ...baseOf(message),
              ...body,
              from: peer,
              ...(message.senderInboxId === client.inboxId
                ? { own: true }
                : {}),
            });
          }
        } catch {
          // A message that does not decode: skip it.
        }
      }
      taken += page.length;
      if (page.length < limit) {
        break;
      }
      beforeNs = page[page.length - 1].sentNs;
    }
  }

  // Сортировка по времени ПО ВСЕМ диалогам и выдача по одному: так база и
  // список чатов заполняются в хронологическом порядке, а «последнее
  // сообщение» каждого чата оказывается действительно последним.
  collected.sort((a, b) => a.sentAt - b.sentAt);
  for (const message of collected) {
    try {
      await onMessage(message);
    } catch (error) {
      console.warn(
        'Skipped a message from history:',
        error instanceof Error ? error.message : 'unknown error',
      );
    }
  }
  return collected.length;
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
