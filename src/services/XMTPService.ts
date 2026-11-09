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
  type ConversationId,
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
import {
  HYBRID_REACTION_TYPE,
  HYBRID_REACTION_TYPE_ID,
  HybridReactionCodec,
  type HybridReaction,
} from './HybridReactionCodec';
import {
  WALLET_KEY_TYPE,
  WALLET_KEY_TYPE_ID,
  WalletKeyCodec,
  type WalletKeyMessage,
} from './WalletKeyCodec';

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
// 2. Сообщения отправляются в 1:1 DM (findOrCreateDmWithIdentity) только
//    после canMessage: адрес, никогда не заходивший в XMTP, не получит
//    сообщение, и лучше узнать это сразу (статус failed → mesh/повтор).
//    Группы — встроенные MLS-группы XMTP (newGroupWithIdentities): ключи
//    группы, состав и название хранит сама сеть, своего сервера нет.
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

// `dev` — бесплатная тестовая сеть XMTP. Её берут отладочные сборки, а
// релизные (где __DEV__ = false) ходят в настоящую `production`, так что
// выпущенное приложение не окажется в тестовой сети по ошибке.
export const XMTP_ENV: XMTPEnvironment = __DEV__ ? 'dev' : 'production';

// Ключ шифрования локальной базы XMTP (SQLCipher внутри SDK). Генерируется
// один раз и живёт в keychain рядом с кошельком: потеряв его, мы теряем и
// базу (историю, ключи групп), и получаем новую installation (см. п.1 выше),
// а их число на inbox ограничено. Как и ключ кошелька, хранится только в
// keychain и никогда не логируется.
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
  // Обычный EOA-аккаунт: ни chain ID, ни номер блока не нужны.
  signerType: () => 'EOA',
  getChainId: () => undefined,
  getBlockNumber: () => undefined,
  signMessage: async (message: string) => ({
    signature: await wallet.signMessage(message),
  }),
});

/**
 * Загружает кошелёк устройства и подключает его к XMTP. Каждый вызов
 * возвращает одну и ту же сессию, чтобы приложение не регистрировало больше
 * одной installation.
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
        codecs: [
          new HybridTextCodec(),
          new IPFSFileCodec(),
          new HybridReactionCodec(),
          new WalletKeyCodec(),
        ],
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

// id групп в XMTP — hex. Проверяем перед передачей в SDK: id берётся из
// SQLite, а там лежит то, что когда-то сказала сеть.
const GROUP_ID_FORMAT = /^[0-9a-zA-Z_-]{1,128}$/;

const findGroupConversation = async (client: Client, groupId: string) => {
  if (!GROUP_ID_FORMAT.test(groupId)) {
    throw new Error('Invalid group id');
  }
  // В SDK id — номинальный тип, а у нас он приходит из сети строкой.
  const id = groupId as unknown as ConversationId;
  let group = await client.conversations.findGroup(id);
  if (!group) {
    // В локальной базе XMTP её ещё нет (только что добавили на другом
    // устройстве).
    await client.conversations.sync();
    group = await client.conversations.findGroup(id);
  }
  if (!group) {
    throw new Error('Group not found');
  }
  return group;
};

/** Куда идёт сообщение: личный чат с адресом или XMTP-группа. */
export type XMTPTarget =
  | { kind: 'dm'; address: string }
  | { kind: 'group'; groupId: string };

const openConversation = (client: Client, target: XMTPTarget) =>
  target.kind === 'dm'
    ? findDm(client, target.address)
    : findGroupConversation(client, target.groupId);

type Sendable = Awaited<ReturnType<typeof openConversation>>;

const sendText = (
  conversation: Sendable,
  body: string,
  messageId?: string,
): Promise<string> => {
  if (messageId) {
    const content: HybridText = { id: messageId, text: body };
    return conversation.send(content, { contentType: HYBRID_TEXT_TYPE });
  }
  return conversation.send(body);
};

/**
 * Отправляет `text` на `recipientAddress` в личный диалог, при первом
 * контакте создаёт его. Возвращает id сообщения в XMTP.
 * С `messageId` (наш собственный id сообщения) текст уходит как HybridText,
 * чтобы получатель понял, что это копия уже имеющегося у него сообщения.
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

  return sendText(await findDm(client, recipientAddress), body, messageId);
};

/**
 * Отправляет `text` в XMTP-группу (как HybridText, если передан `messageId`).
 */
export const sendGroupMessage = async (
  client: Client,
  groupId: string,
  text: string,
  messageId?: string,
): Promise<string> => {
  const body = text.trim();
  if (!body) {
    throw new Error('Cannot send an empty message');
  }
  return sendText(
    await findGroupConversation(client, groupId),
    body,
    messageId,
  );
};

/**
 * Отправляет реакцию (HybridReaction) в чат, где лежит сообщение. Реакции
 * маленькие и пуша не стоят; собственного id у них нет.
 */
export const sendReaction = async (
  client: Client,
  target: XMTPTarget,
  reaction: HybridReaction,
): Promise<string> => {
  const conversation = await openConversation(client, target);
  return conversation.send(reaction, { contentType: HYBRID_REACTION_TYPE });
};

/** Передаёт публичный ключ кошелька в личный чат (см. MessengerKeyExchange). */
export const sendWalletKey = async (
  client: Client,
  recipientAddress: string,
  content: WalletKeyMessage,
): Promise<string> => {
  const dm = await findDm(client, recipientAddress);
  return dm.send(content, { contentType: WALLET_KEY_TYPE });
};

// XMTP-сообщение ограничено примерно 1 МБ, а base64 добавляет ещё треть.
export const MAX_INLINE_ATTACHMENT_BYTES = 700 * 1024;

export type OutgoingMedia = {
  uri: string;
  name: string;
  mime: string;
  size: number;
};

/**
 * Загружает зашифрованный файл на какой-то хост и возвращает его https://-URL.
 * Он нужен для remote attachment в XMTP, но хоста в приложении нет: это был
 * бы сетевой запрос не к XMTP.
 */
export type AttachmentUploader = (encryptedFileUri: string) => Promise<string>;

/**
 * Отправляет файл в личный диалог. Файлы до MAX_INLINE_ATTACHMENT_BYTES едут
 * внутри самого XMTP-сообщения (тип контента `attachment`). Крупнее (до
 * IPFSService.MAX_IPFS_FILE_BYTES) шифруются на телефоне и загружаются в IPFS,
 * а через XMTP идут только CID и ключ (IPFSFileCodec). Если передана функция
 * `upload`, они уходят как XMTP `remoteAttachment` на её хост.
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
  return sendMediaTo(
    client,
    { kind: 'dm', address: recipientAddress },
    media,
    upload,
  );
};

/** Отправляет файл в XMTP-группу по тем же правилам, что и sendMediaMessage. */
export const sendGroupMediaMessage = (
  client: Client,
  groupId: string,
  media: OutgoingMedia,
): Promise<string> => sendMediaTo(client, { kind: 'group', groupId }, media);

const sendMediaTo = async (
  client: Client,
  target: XMTPTarget,
  media: OutgoingMedia,
  upload?: AttachmentUploader,
): Promise<string> => {
  const inline = media.size <= MAX_INLINE_ATTACHMENT_BYTES;
  if (!inline && !upload && media.size > IPFSService.MAX_IPFS_FILE_BYTES) {
    throw new Error('Attachment is too large to send');
  }

  const dm = await openConversation(client, target);

  if (inline) {
    const data = await readBase64(media.uri);
    return dm.send({
      attachment: { filename: media.name, mimeType: media.mime, data },
    });
  }

  if (!upload) {
    // Загрузка в IPFS — ПОСЛЕ openConversation (для DM это findDm с
    // canMessage): если получатель недоступен в XMTP, файл вообще не покидает
    // телефон (ни байта на чужой узел).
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

// ---------------------------------------------------------------------------
// Группы

// Группы: почему так.
//   • Создаём через newGroupWithIdentities — встроенные MLS-группы XMTP. Ключи
//     группы и её состав живут в сети, любой участник видит то же самое, а
//     сообщения шифруются для всех участников сразу.
//   • Права 'admin_only': добавлять/удалять людей и переименовывать может
//     только создатель. С 'all_members' любой участник мог бы привести в
//     группу кого угодно — у нас нет интерфейса, чтобы это заметить.
//   • Перед созданием — canMessage для каждого: адреса, которых нет в XMTP,
//     не добавить, и лучше сказать об этом сразу, а не создать полупустую
//     группу.
//   • Название группы приходит из сети и пишется любым её админом — чистим его
//     (cleanGroupName) так же, как всё входящее.

// XMTP допускает до 250 участников; интерфейсу с галочками на телефоне нужно
// гораздо меньше.
export const MAX_GROUP_MEMBERS = 50;
export const MAX_GROUP_NAME = 64;
// Сколько участников храним из чужой группы (её размер решает создатель).
const MAX_STORED_MEMBERS = 250;

// Управляющие bidi-символы (RLO, изоляторы, метки): с ними название может
// отображаться иначе, например задом наперёд, и выдавать себя за другую группу.
const BIDI_CONTROLS = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * Убирает управляющие и bidi-символы, схлопывает пробелы, режет до
 * MAX_GROUP_NAME.
 */
export const cleanGroupName = (name: unknown): string =>
  typeof name === 'string'
    ? name
        .replace(BIDI_CONTROLS, '')
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, MAX_GROUP_NAME)
    : '';

/** Кого-то из выбранных людей нет в XMTP: группа не создана. */
export class GroupMembersUnreachableError extends Error {
  addresses: string[];
  constructor(addresses: string[]) {
    super('Some members are not registered on XMTP');
    this.name = 'GroupMembersUnreachableError';
    this.addresses = addresses;
  }
}

export type GroupInfo = {
  groupId: string;
  name: string;
  // Адреса ДРУГИХ участников с контрольной суммой (этого кошелька нет).
  members: string[];
};

/**
 * Создаёт XMTP-группу с `participantAddresses` (этот кошелёк XMTP добавляет
 * сам) и названием `groupName`. Каждый участник должен быть доступен в XMTP,
 * иначе ничего не создаётся, а GroupMembersUnreachableError перечисляет, кто
 * недоступен.
 */
export const createGroupConversation = async (
  client: Client,
  participantAddresses: string[],
  groupName: string,
): Promise<GroupInfo> => {
  const name = cleanGroupName(groupName);
  if (!name) {
    throw new Error('Group name is empty');
  }
  const own = client.publicIdentity?.identifier?.toLowerCase();
  const unique = new Map<string, string>();
  for (const address of participantAddresses) {
    if (!isAddress(address)) {
      throw new Error('Participant is not a valid Ethereum address');
    }
    const lower = address.toLowerCase();
    if (lower !== own) {
      unique.set(lower, getAddress(address));
    }
  }
  if (unique.size === 0) {
    throw new Error('A group needs at least one other participant');
  }
  if (unique.size > MAX_GROUP_MEMBERS) {
    throw new Error('Too many participants');
  }

  const identities = [...unique.values()].map(
    address => new PublicIdentity(address, 'ETHEREUM'),
  );
  const reachable = await client.canMessage(identities);
  const unreachable = identities
    .filter(identity => !reachable[identity.identifier])
    .map(identity => unique.get(identity.identifier.toLowerCase())!);
  if (unreachable.length > 0) {
    throw new GroupMembersUnreachableError(unreachable);
  }

  const group = await client.conversations.newGroupWithIdentities(identities, {
    name,
    permissionLevel: 'admin_only',
  });
  return { groupId: group.id, name, members: [...unique.values()] };
};

/**
 * Название и остальные участники группы из локальной базы XMTP (если группы
 * там ещё нет, она подтягивается из сети).
 */
export const getGroupInfo = async (
  client: Client,
  groupId: string,
): Promise<GroupInfo> => {
  const group = await findGroupConversation(client, groupId);
  const name = cleanGroupName(await group.name());
  const members: string[] = [];
  for (const member of await group.members()) {
    if (member.inboxId === client.inboxId) {
      continue;
    }
    const identity = member.identities.find(
      candidate => candidate.kind === 'ETHEREUM',
    );
    if (identity && isAddress(identity.identifier)) {
      members.push(getAddress(identity.identifier));
    }
    if (members.length >= MAX_STORED_MEMBERS) {
      break;
    }
  }
  return { groupId: group.id, name, members };
};

export type IncomingXMTPMessage = {
  // id сообщения в самом XMTP.
  id: string;
  // id группы, если сообщение отправлено в XMTP-группу.
  groupId?: string;
  // Реакция на прежнее сообщение (текста нет, пузыря не будет).
  reaction?: HybridReaction;
  // Публичный ключ кошелька собеседника (служебное, в чате не показывается).
  walletKey?: WalletKeyMessage;
  // Изменилось название или состав группы (в том числе нас в неё добавили).
  groupUpdate?: boolean;
  // id, который дало сообщению приложение отправителя (HybridText), если есть.
  senderMessageId?: string;
  // Ethereum-адрес отправителя, полученный через XMTP.
  from: string;
  // Когда отправитель его отправил, в мс.
  sentAt: number;
  text?: string;
  // Файл, пришедший внутри сообщения (данные в base64).
  attachment?: { filename: string; mimeType: string; data: string };
  // Файл на чьём-то сервере. Его НЕ скачиваем: это был бы запрос не к XMTP.
  externalAttachment?: { filename: string };
  // Зашифрованный файл в IPFS (CID + ключ), его скачивает получатель.
  ipfsFile?: IPFSFile;
  // Только из syncHistory(): сообщение, которое отправил этот аккаунт (с этой
  // или другой installation). Тогда `from` — адрес СОБЕСЕДНИКА, то есть чат,
  // к которому оно относится, а не отправитель.
  own?: boolean;
};

// Кэш inboxId → адрес. Запрос личности — сетевой вызов; без кэша каждый
// входящий от одного собеседника стоил бы лишний запрос. Первая
// Ethereum-личность inbox не меняется, поэтому кэш не устаревает.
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

type MessageBody = Omit<IncomingXMTPMessage, 'id' | 'from' | 'sentAt'>;

/**
 * Что несёт сообщение, или null для контента, который приложение не показывает.
 */
const readBody = (message: DecodedMessage): MessageBody | null => {
  const content = message.nativeContent;
  if (message.contentTypeId === HYBRID_TEXT_TYPE_ID) {
    const { id, text } = message.content() as unknown as HybridText;
    return { senderMessageId: id, text };
  }
  if (message.contentTypeId === IPFS_FILE_TYPE_ID) {
    return { ipfsFile: message.content() as unknown as IPFSFile };
  }
  if (message.contentTypeId === HYBRID_REACTION_TYPE_ID) {
    return { reaction: message.content() as unknown as HybridReaction };
  }
  if (message.contentTypeId === WALLET_KEY_TYPE_ID) {
    return { walletKey: message.content() as unknown as WalletKeyMessage };
  }
  if (content.groupUpdated) {
    return { groupUpdate: true };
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

// topic -> id группы (null для DM). Вид беседы никогда не меняется.
const groupIdByTopic = new Map<string, string | null>();

const groupIdOf = async (
  client: Client,
  message: DecodedMessage,
): Promise<string | null> => {
  const topic = message.topic;
  if (!topic) {
    return null;
  }
  const known = groupIdByTopic.get(topic);
  if (known !== undefined) {
    return known;
  }
  let conversation = await client.conversations.findConversationByTopic(topic);
  if (!conversation) {
    // Не знаем беседу — возможно, нас только что добавили в группу и её ещё
    // нет в локальной базе XMTP. Считать такое сообщение личным нельзя: оно
    // легло бы в чат 1:1 с отправителем, а дубль-проверка потом не пустила бы
    // его в группу. Поэтому одна синхронизация, и если беседа так и не
    // нашлась — сообщение пропускается (его вернёт догон).
    await client.conversations.sync();
    conversation = await client.conversations.findConversationByTopic(topic);
  }
  if (!conversation) {
    throw new Error('Message from an unknown conversation');
  }
  const groupId = conversation.version === 'GROUP' ? conversation.id : null;
  groupIdByTopic.set(topic, groupId);
  return groupId;
};

/**
 * Превращает XMTP-сообщение в простой объект или null для всего, что
 * приложению не нужно (квитанции, родные реакции XMTP, наши собственные
 * сообщения). Тексты, файлы, наши реакции и изменения групп остаются;
 * `groupId` говорит, пришло ли сообщение из группы.
 */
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
  const groupId = await groupIdOf(client, message);
  if (body.groupUpdate && !groupId) {
    return null;
  }
  const from = await resolveAddress(message.senderInboxId);
  return from
    ? { ...baseOf(message), ...body, from, ...(groupId ? { groupId } : {}) }
    : null;
};

// 5 с между попытками переоткрыть стрим: достаточно, чтобы не долбить сеть
// в цикле при её отсутствии, и достаточно мало, чтобы пользователь не
// заметил паузы после кратковременного обрыва.
const RECONNECT_DELAY_MS = 5000;
// Сколько последних сообщений каждой беседы смотрим при догоне.
const CATCH_UP_LIMIT = 50;

/**
 * Вызывает `onMessageReceived` на каждое новое сообщение от других людей в
 * личных чатах и группах через стрим XMTP. Заодно догоняет то, что пришло,
 * пока приложение было закрыто или без сети: сообщения после `sinceMs`, до
 * CATCH_UP_LIMIT на беседу, старые сначала (одно и то же сообщение может
 * прийти больше одного раза, дубли отсекает вызывающий по id).
 * Переоткрывает стрим при обрыве. Возвращает функцию, которая останавливает
 * приём.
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
      // В лог только причину, никогда не содержимое сообщения.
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
        // Пробуем дальше: одна неудачная попытка не должна насовсем
        // остановить живой приём.
        scheduleReopen();
      });
    }, RECONNECT_DELAY_MS);
  };

  const open = async (): Promise<void> => {
    // 'all': личные чаты и группы (группа, куда нас добавили, тоже придёт).
    await client.conversations.streamAllMessages(
      handle,
      'all',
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
    const groups = client.conversations.listGroups
      ? await client.conversations.listGroups()
      : [];
    const missed: DecodedMessage[] = [];
    for (const dm of [...dms, ...groups]) {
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

// Синхронизация истории читает каждый DM от новых к старым постранично и
// останавливается на HISTORY_MAX_PER_DM, чтобы огромная переписка не
// подвесила приложение.
export const HISTORY_PAGE_SIZE = 100;
export const HISTORY_MAX_PER_DM = 2000;
// Перед сортировкой всё собирается в памяти, а написать тебе в DM может кто
// угодно, поэтому ограничиваем и общее число.
export const HISTORY_MAX_TOTAL = 10_000;

/**
 * Забирает из сети XMTP всю историю личных чатов аккаунта: то, что отправили
 * и получили другие installation того же кошелька. Это нужно кошельку,
 * восстановленному из seed-фразы. Вызывает `onMessage` на каждое сообщение
 * (в обе стороны; у своих `own: true` и `from` = собеседник), старые сначала
 * по всем беседам, по одному. Если обработчик падает, пропускается только это
 * сообщение. Возвращает число переданных сообщений.
 *
 * XMTP отдаёт новой installation только ту историю, что ещё есть у других
 * её installation (history sync), или то, что ещё хранит сеть.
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
          // Не декодируется — пропускаем.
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
 * Забывает кэшированную сессию (и удаляет локальную базу XMTP, если сессия
 * была открыта), чтобы следующий initializeXMTP() начал с текущего кошелька.
 * Используется при выходе из аккаунта.
 */
export const resetXMTP = async (): Promise<void> => {
  const current = session;
  session = null;
  addressByInbox.clear();
  groupIdByTopic.clear();
  if (!current) {
    return;
  }
  try {
    const { client } = await current;
    client.conversations.cancelStreamAllMessages();
    await client.deleteLocalDatabase();
  } catch {
    // Сессия так и не стартовала или базы уже нет.
  }
};

/** Удаляет ключ базы XMTP из keychain (нужно при выходе из аккаунта). */
export const clearXMTPKey = (): Promise<boolean> =>
  Keychain.resetGenericPassword({ service: DB_KEY_SERVICE });
