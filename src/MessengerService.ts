import { AppState, Platform } from 'react-native';
import {
  useChatStore,
  type Chat,
  type Message,
  type MessageStatus,
} from './store/useChatStore';
import { enqueueReceive } from './receiveQueue';
import { OWN_SENDER_ID, senderMessageId, xmtpMessageId } from './messageIds';
import { ensureGroupChat } from './MessengerGroups';
import { receiveReaction } from './MessengerReactions';
import { announceWalletKey, receiveWalletKey } from './MessengerKeyExchange';
import * as XMTPService from './services/XMTPService';
import { DatabaseService } from './services/DatabaseService';
import * as MeshService from './services/MeshService';
import { initPush, stopPush } from './services/PushService';
import {
  deleteMedia,
  kindFromMime,
  compressForSending,
  discardCompressed,
  persistMedia,
  safeFileName,
  saveBase64,
  type PickedMedia,
} from './services/MediaService';
import { isOnline, subscribeToOnline } from './services/NetworkService';
import * as IPFSService from './services/IPFSService';
import {
  initNotifications,
  notifyNewMessage,
} from './services/NotificationService';
import {
  isHistorySynced,
  markHistorySynced,
} from './services/HistorySyncState';
import { SAVED_CHAT_ID } from './store/savedMessages';
import { retentionCutoff } from './services/RetentionService';
import {
  recordReceived,
  recordSent,
  utf8Bytes,
} from './services/TrafficService';
import { removeExportFile } from './services/ExportService';
import { shortAddress } from './store/shortAddress';

// ─── MessengerService: оркестратор. Как устроено и почему так ─────────────
//
// Единственная точка, через которую экран отправляет сообщения. Экраны
// никогда не зовут XMTP/Bluetooth напрямую — так вся логика выбора канала,
// повторов и статусов живёт в одном месте и тестируется без UI.
//
// Путь исходящего текста (sendMessage):
//   1. Сообщение сразу появляется на экране со статусом `pending`
//      (оптимистичный UI), затем сохраняется в SQLite. Если запись в базу
//      не удалась, пузырь убирается и НИЧЕГО не отправляется: отправить то,
//      чего нет на диске, значит потерять его при перезапуске.
//   2. Есть интернет → XMTP. Не вышло (ошибка или 10 с без ответа) → пробуем
//      Bluetooth: собеседник может сидеть рядом, а интернет — лежать.
//   3. Нет интернета → сразу Bluetooth; если собеседника нет рядом, mesh
//      кладёт сообщение в очередь ретрансляции (статус `mesh`).
//   4. Статус `sent` ставится ТОЛЬКО после того, как XMTP принял сообщение.
//      Всё, что `failed` или `mesh`, повторно уходит через XMTP при каждом
//      появлении сети (flushPendingMessages) — получатель отбрасывает
//      дубли по id.
//
// Путь входящего (receiveMeshMessage / receiveXMTPMessage): строго по одному
// через общую очередь (enqueueReceive). Причина — первые два сообщения от
// нового собеседника, пришедшие почти одновременно, иначе создали бы ДВА
// чата с ним. Очередь также ждёт загрузки стора из SQLite (storeReady).
//
// Группы и реакции (MessengerGroups.ts, MessengerReactions.ts): сообщение в
// группу идёт только через XMTP (mesh — 1:1), без интернета — `failed` и
// повтор через XMTP. Входящее из группы находит свой чат по groupId, а не по
// отправителю. Реакции не создают чатов и применяются только к сообщениям
// того чата, откуда пришли.

// Почему 10 секунд: вызовы XMTP SDK не имеют своего таймаута, и при
// «полуживой» сети (Wi-Fi без интернета, вход в метро) отправка висела бы
// бесконечно. 10 с — дольше обычной отправки (доли секунды–2 с), но ещё
// терпимо для пользователя, после чего пробуем Bluetooth. Таймаут лишь
// перестаёт ЖДАТЬ: сам вызов может завершиться позже, тогда у получателя
// окажутся две копии — и одна отбросится по id.
export const XMTP_SEND_TIMEOUT_MS = 10_000;

const newMessageId = () =>
  `msg-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

const MAX_INCOMING_TEXT = 4096;

// По Bluetooth файл режется на крошечные BLE-записи: больше этого предела
// передача шла бы слишком долго (да и медиа по mesh пока не реализованы).
export const MAX_MESH_MEDIA_BYTES = 100 * 1024;

export const VIDEO_TOO_LARGE =
  'Видео слишком большое для передачи по сети. Попробуйте более короткий ролик';
// Не отправляем исходник: в нём могут быть координаты съёмки.
const MEDIA_NOT_PREPARED =
  'Не удалось подготовить файл к отправке. Попробуйте другой файл.';

export const MESH_MEDIA_TOO_LARGE =
  'Файл слишком большой для передачи по Bluetooth. Подключитесь к интернету или Wi-Fi Direct';

/** Файл нельзя отправить. Текст ошибки показывается пользователю. */
export class MediaSendError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MediaSendError';
  }
}

const MEDIA_UNREADABLE =
  'Не удалось прочитать файл. Возможно, он был удалён или повреждён.';

const describeError = (error: unknown) =>
  error instanceof Error ? error.message : 'unknown error';

// Записывает, чем кончилась отправка. Ошибку записи статуса глушим, а не
// пробрасываем: к этому моменту сообщение УЖЕ ушло в сеть (или не ушло).
// Если пробросить, ChatScreen решит, что отправка не удалась, вернёт текст в
// поле ввода — и пользователь отправит дубль. Ошибка идёт в лог, а статус в
// памяти остаётся верным.
const settleStatus = async (
  chatId: string,
  messageId: string,
  status: MessageStatus,
): Promise<void> => {
  try {
    await useChatStore
      .getState()
      .updateMessageStatus(chatId, messageId, status);
  } catch (error) {
    console.warn('Could not save the delivery status:', describeError(error));
  }
};

const sendViaMesh = async (
  message: Message,
  peerAddress: string | undefined,
  reason: 'offline' | 'xmtp-failed' = 'offline',
): Promise<MessageStatus> => {
  console.warn(
    reason === 'offline'
      ? 'Нет интернета, переключаюсь на Mesh'
      : 'XMTP недоступен, переключаюсь на Mesh',
  );
  if (!peerAddress) {
    console.warn('Chat has no wallet address; cannot send over mesh');
    return 'failed';
  }
  try {
    // 'queued' — собеседника рядом нет, сообщение ждёт в relay_queue курьера
    // или встречи с ним («Вышка»); статус станет `sent`, когда его заберут (см.
    // markRelayed). Очередь повторов всё равно попробует отправить через XMTP.
    const result = await MeshService.sendMessage(peerAddress, {
      id: message.id,
      text: message.text,
      timestamp: message.timestamp,
    });
    return result === 'queued' ? 'searching' : 'mesh';
  } catch (error) {
    // В лог только причина: ни текста сообщения, ни ключей.
    console.warn('Mesh send failed:', describeError(error));
    return 'failed';
  }
};

/** Отклоняется, если `work` дольше `ms` (сама работа не прерывается). */
const withTimeout = <T>(work: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('XMTP timeout')), ms);
    work.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });

const xmtpTargetOf = (
  chat: Pick<Chat, 'groupId' | 'peerAddress'> | undefined,
): XMTPService.XMTPTarget | null =>
  chat?.groupId
    ? { kind: 'group', groupId: chat.groupId }
    : chat?.peerAddress
    ? { kind: 'dm', address: chat.peerAddress }
    : null;

const sendViaXMTP = async (
  message: Message,
  target: XMTPService.XMTPTarget | null,
  timeoutMs?: number,
): Promise<MessageStatus> => {
  if (!target) {
    console.warn('Chat has no XMTP address; message kept locally');
    return 'failed';
  }
  try {
    const send = async () => {
      const { client } = await XMTPService.initializeXMTP();
      // Id сообщения едет вместе с ним, чтобы получатель мог отбросить эту
      // копию, если то же сообщение уже пришло по Bluetooth (или по XMTP
      // позже, когда отправка после таймаута всё-таки прошла).
      if (target.kind === 'group') {
        await XMTPService.sendGroupMessage(
          client,
          target.groupId,
          message.text,
          message.id,
        );
      } else {
        await XMTPService.sendMessage(
          client,
          target.address,
          message.text,
          message.id,
        );
      }
    };
    await (timeoutMs ? withTimeout(send(), timeoutMs) : send());
    recordSent(utf8Bytes(message.text));
    if (target.kind === 'dm') {
      // Заранее, пока есть интернет: пригодится «Вышке». Не отклоняется.
      announceWalletKey(target.address);
    }
    return 'sent';
  } catch (error) {
    // В лог только причина: ни текста сообщения, ни ключей.
    console.warn('XMTP send failed:', describeError(error));
    return 'failed';
  }
};

/**
 * Сохраняет исходящее, показывает его в чате и отправляет: онлайн — через
 * XMTP (с откатом на mesh, если XMTP не справился), офлайн — через mesh.
 * Возвращает итоговый статус, который заодно записан в стор и SQLite.
 */
export const sendMessage = async (
  chatId: string,
  text: string,
): Promise<MessageStatus> => {
  const body = text.trim();
  if (!body) {
    throw new Error('Cannot send an empty message');
  }

  const store = useChatStore.getState();
  const message: Message = {
    id: newMessageId(),
    chatId,
    text: body,
    senderId: OWN_SENDER_ID,
    timestamp: Date.now(),
    status: 'pending',
  };

  if (chatId === SAVED_CHAT_ID) {
    // Заметки себе: только на устройстве, отправлять некуда.
    await store.addMessage(
      chatId,
      { ...message, status: 'sent' },
      { optimistic: true },
    );
    return 'sent';
  }

  await store.addMessage(chatId, message, { optimistic: true });

  const chat = store.chats.find(item => item.id === chatId);
  const peerAddress = chat?.peerAddress;
  let status: MessageStatus;
  if (chat?.groupId) {
    // Группы живут только в XMTP: mesh — 1:1. Без сети сообщение ждёт как
    // `failed` и уйдёт с flushPendingMessages.
    status = (await isOnline())
      ? await sendViaXMTP(message, xmtpTargetOf(chat), XMTP_SEND_TIMEOUT_MS)
      : 'failed';
  } else if (await isOnline()) {
    status = await sendViaXMTP(
      message,
      xmtpTargetOf(chat),
      XMTP_SEND_TIMEOUT_MS,
    );
    if (status === 'failed' && peerAddress) {
      // XMTP недоступен — пробуем телефон рядом. Рядом ли собеседник, решает
      // MeshService (пишет только устройству, чей подписанный hello доказывает
      // владение адресом); не нашёл — бросает ошибку.
      status = await sendViaMesh(message, peerAddress, 'xmtp-failed');
    }
  } else {
    status = await sendViaMesh(message, peerAddress);
  }

  await settleStatus(chatId, message.id, status);
  return status;
};

const sendMediaViaXMTP = async (
  media: XMTPService.OutgoingMedia,
  target: XMTPService.XMTPTarget | null,
): Promise<MessageStatus> => {
  if (!target) {
    console.warn('Chat has no XMTP address; file kept locally');
    return 'failed';
  }
  try {
    const { client } = await XMTPService.initializeXMTP();
    if (target.kind === 'group') {
      await XMTPService.sendGroupMediaMessage(client, target.groupId, media);
    } else {
      await XMTPService.sendMediaMessage(client, target.address, media);
    }
    recordSent(media.size);
    return 'sent';
  } catch (error) {
    // В лог только причина: ни имён файлов, ни содержимого.
    console.warn('XMTP media send failed:', describeError(error));
    return 'failed';
  }
};

/**
 * Отправляет выбранный файл. Если по текущему соединению файл уйти не может,
 * отклоняется с MediaSendError ещё до сохранения:
 * онлайн -> XMTP (вложение в сообщении или через IPFS, с лимитом размера);
 * офлайн -> только до MAX_MESH_MEDIA_BYTES, но mesh пока не возит файлы, так
 * что маленький файл сохраняется и получает `failed`.
 */
export const sendMediaMessage = async (
  chatId: string,
  picked: PickedMedia,
): Promise<MessageStatus> => {
  const isSaved = chatId === SAVED_CHAT_ID;
  const online = isSaved ? true : await isOnline();
  // Сжимаем до проверок размера: лимиты относятся к тому, что уйдёт в сеть.
  // И без сети тоже: такой файл позже отправит очередь повторов, а исходник
  // унёс бы метаданные с GPS. Только Избранное никуда не уходит и хранит
  // оригинал.
  const media = isSaved
    ? picked
    : await compressForSending(picked, XMTPService.MAX_INLINE_ATTACHMENT_BYTES);
  if (!media) {
    throw new MediaSendError(MEDIA_NOT_PREPARED);
  }
  try {
    // Видео больше лимита XMTP отправить нечем: IPFS мы не используем.
    if (
      !isSaved &&
      online &&
      media.kind === 'video' &&
      media.size > XMTPService.MAX_INLINE_ATTACHMENT_BYTES
    ) {
      throw new MediaSendError(VIDEO_TOO_LARGE);
    }
    return await saveAndSendMedia(chatId, media, isSaved, online);
  } finally {
    if (media !== picked) {
      discardCompressed(media);
    }
  }
};

const saveAndSendMedia = async (
  chatId: string,
  picked: PickedMedia,
  isSaved: boolean,
  online: boolean,
): Promise<MessageStatus> => {
  if (!online && picked.size > MAX_MESH_MEDIA_BYTES) {
    throw new MediaSendError(MESH_MEDIA_TOO_LARGE);
  }
  // Сверх лимита вложения XMTP файл идёт зашифрованным через IPFS.
  if (!isSaved && online && picked.size > IPFSService.MAX_IPFS_FILE_BYTES) {
    throw new MediaSendError(
      `Файл слишком большой для отправки (максимум ${Math.floor(
        IPFSService.MAX_IPFS_FILE_BYTES / (1024 * 1024),
      )} МБ).`,
    );
  }

  let media: PickedMedia;
  try {
    media = await persistMedia(picked);
  } catch {
    // Исходника уже нет (удалён из галереи) или он не читается.
    throw new MediaSendError(MEDIA_UNREADABLE);
  }
  if (media.size <= 0) {
    // Копия пустого или битого файла: отправлять нечего, не храним.
    deleteMedia(media.uri).catch(() => {});
    throw new MediaSendError(MEDIA_UNREADABLE);
  }
  const store = useChatStore.getState();
  const message: Message = {
    id: newMessageId(),
    chatId,
    text: '',
    senderId: OWN_SENDER_ID,
    timestamp: Date.now(),
    status: isSaved ? 'sent' : 'pending',
    mediaUrl: media.uri,
    mediaKind: media.kind,
    mediaName: media.name,
    mediaMime: media.mime,
    mediaSize: media.size,
  };

  try {
    await store.addMessage(chatId, message, { optimistic: true });
  } catch (error) {
    // На копию никто не ссылается — не оставляем её на диске.
    deleteMedia(media.uri).catch(() => {});
    throw error;
  }
  if (isSaved) {
    return 'sent';
  }

  const target = xmtpTargetOf(store.chats.find(chat => chat.id === chatId));
  let status: MessageStatus;
  if (online) {
    status = await sendMediaViaXMTP(
      {
        uri: media.uri,
        name: media.name,
        mime: media.mime,
        size: media.size,
      },
      target,
    );
  } else {
    console.warn('Sending files over the mesh is not supported yet');
    status = 'failed';
  }

  await settleStatus(chatId, message.id, status);
  return status;
};

// Реэкспорт: вызывающий код и тесты берут его отсюда.
export { senderMessageId };

/** true, если сообщение уже сохранено (в памяти или в SQLite). */
const isStored = async (chatId: string | undefined, id: string) => {
  if (
    chatId &&
    (useChatStore.getState().messages[chatId] ?? []).some(m => m.id === id)
  ) {
    return true;
  }
  return DatabaseService.messageExists(id);
};

/** Личный чат с `address` (групповой никогда не подходит). */
const findDirectChat = (address: string) =>
  useChatStore
    .getState()
    .chats.find(
      item =>
        !item.groupId &&
        item.peerAddress?.toLowerCase() === address.toLowerCase(),
    );

/**
 * Сохраняет сообщение, пришедшее по mesh. Адрес отправителя берётся из
 * проверенной подписи, а не из того, что он заявляет в самом пакете.
 */
export const receiveMeshMessage = async (
  incoming: MeshService.IncomingMeshMessage,
): Promise<void> => {
  if (
    !incoming.id ||
    incoming.id.length > 128 ||
    !incoming.text.trim() ||
    incoming.text.length > MAX_INCOMING_TEXT
  ) {
    return;
  }
  // С адресом отправителя в id, чтобы собеседник не перезаписал чужое сообщение.
  const id = senderMessageId(incoming.from, incoming.id);

  let chat = findDirectChat(incoming.from);
  if (!chat) {
    chat = await useChatStore
      .getState()
      .createChat(shortAddress(incoming.from), incoming.from);
  }

  if (await isStored(chat.id, id)) {
    // Дубль или повтор кадра, либо то же сообщение уже пришло по XMTP.
    return;
  }

  await useChatStore.getState().addMessage(chat.id, {
    id,
    chatId: chat.id,
    text: incoming.text,
    senderId: incoming.from,
    // Время — НАШЕ, а не из пакета: по Bluetooth нет доверенного времени, и
    // собеседник мог бы «задним числом» вставить сообщение в середину
    // истории или поднять его наверх.
    timestamp: Date.now(),
    status: 'mesh',
  });
  // Без await: долгий запрос разрешения не должен держать очередь приёма.
  notifyNewMessage(chat.id, chat.name).catch(() => {});
};

/** Запускает рекламу и приём по Bluetooth. Вызывать один раз при старте. */
export const startMesh = (): Promise<void> =>
  MeshService.start(message => {
    let stored = false;
    return enqueueReceive(async () => {
      await receiveMeshMessage(message);
      stored = true;
    }).then(() => stored);
  }, markRelayed);

/** Наше сообщение из relay_queue забрал курьер или сам адресат. */
const markRelayed = (messageId: string, recipient: string): void => {
  const chat = findDirectChat(recipient);
  if (chat) {
    settleStatus(chat.id, messageId, 'sent').catch(() => {});
  }
};

// ---------------------------------------------------------------------------
// Входящие XMTP

const MAX_XMTP_TEXT = 16384;
// base64 самого большого вложения, которое мы сами могли бы отправить, с запасом.
const MAX_INCOMING_ATTACHMENT_BASE64 =
  Math.ceil((XMTPService.MAX_INLINE_ATTACHMENT_BYTES * 4) / 3) + 8;

// MIME-тип задаёт отправитель; оставляем только то, что на него похоже.
const MIME_FORMAT = /^[\w.+-]{1,64}\/[\w.+-]{1,64}$/;
const safeMime = (mime: string) =>
  MIME_FORMAT.test(mime) ? mime : 'application/octet-stream';

const base64Bytes = (data: string) =>
  Math.floor((data.length * 3) / 4) -
  (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);

/** Сохраняет файл из IPFS; при неудаче вместо него остаётся текстовая пометка. */
const fetchIPFSFile = async (
  message: Message,
  file: NonNullable<XMTPService.IncomingXMTPMessage['ipfsFile']>,
): Promise<void> => {
  const name = safeFileName(file.name);
  if (file.size > IPFSService.MAX_IPFS_FILE_BYTES) {
    message.text = `Вложение «${name}» слишком большое и не загружено`;
    return;
  }
  try {
    const data = await IPFSService.downloadDecryptedFile(
      { cid: file.cid, key: file.key },
      file.size,
    );
    const mime = safeMime(file.mime);
    message.mediaUrl = await saveBase64(name, data);
    message.mediaKind = kindFromMime(mime);
    message.mediaName = name;
    message.mediaMime = mime;
    message.mediaSize = base64Bytes(data);
  } catch (error) {
    console.warn('Could not fetch an IPFS attachment:', describeError(error));
    message.text = `Вложение «${name}» не удалось загрузить из IPFS`;
  }
};

export type ReceiveOptions = {
  // Из syncHistory(): без уведомления и без счётчика непрочитанных.
  history?: boolean;
};

/**
 * Сохраняет сообщение, пришедшее по XMTP. Адрес отправителя — из данных
 * идентичности самого XMTP. При первом контакте создаёт чат, дубли отбрасывает
 * (после перезапуска XMTP может доставить сообщение повторно). Вложения в
 * сообщении сохраняются как пришли; файлы IPFS скачиваются со шлюза по CID и
 * расшифровываются; прочие удалённые вложения не скачиваются. Сообщения из
 * истории могут быть нашими собственными (`incoming.own`).
 */
export const receiveXMTPMessage = async (
  incoming: XMTPService.IncomingXMTPMessage,
  options: ReceiveOptions = {},
): Promise<void> => {
  if (!incoming.id || incoming.id.length > 128) {
    return;
  }
  if (incoming.senderMessageId && incoming.senderMessageId.length > 128) {
    return;
  }
  const own = options.history === true && incoming.own === true;

  // Группа: чат ищем по id группы, а не по отправителю. Чат группы создаётся
  // (или обновляется — название, участники) из данных самой сети XMTP.
  if (incoming.groupUpdate) {
    if (incoming.groupId) {
      await ensureGroupChat(incoming.groupId, { refresh: true });
    }
    return;
  }
  if (incoming.reaction) {
    // Реакция никогда не создаёт чат: ей нужно сообщение, к которому она относится.
    const target = incoming.groupId
      ? useChatStore
          .getState()
          .chats.find(item => item.groupId === incoming.groupId)
      : findDirectChat(incoming.from);
    if (target) {
      const { address } = await XMTPService.initializeXMTP();
      await receiveReaction(target, incoming, address, own);
    }
    return;
  }
  if (incoming.walletKey) {
    // Ключ кошелька нужен только для личных чатов и сам чат не создаёт.
    if (!incoming.groupId && !own) {
      await receiveWalletKey(incoming, {
        chatExists: findDirectChat(incoming.from) !== undefined,
        history: options.history === true,
      });
    }
    return;
  }

  // Автоудаление: сообщение старше срока хранения не сохраняем. Иначе догон
  // XMTP и синхронизация истории возвращали бы то, что уже удалено.
  if (incoming.sentAt < retentionCutoff()) {
    return;
  }

  // Сообщение с id от отправителя хранится под этим id, чтобы узнать копию,
  // пришедшую (или которая придёт) по Bluetooth. Наши собственные сохраняют
  // id, выданный этим приложением, — под ним они и лежат локально.
  const id = incoming.senderMessageId
    ? own
      ? incoming.senderMessageId
      : senderMessageId(incoming.from, incoming.senderMessageId)
    : xmtpMessageId(incoming.id);

  let chat = incoming.groupId
    ? useChatStore
        .getState()
        .chats.find(item => item.groupId === incoming.groupId)
    : findDirectChat(incoming.from);
  if (await isStored(chat?.id, id)) {
    return;
  }

  const message: Message = {
    id,
    text: '',
    senderId: own ? OWN_SENDER_ID : incoming.from,
    // Время отправки из сети, но не из будущего.
    timestamp: Math.min(incoming.sentAt, Date.now()),
    status: 'sent',
  };

  if (incoming.text !== undefined) {
    if (!incoming.text.trim()) {
      return;
    }
    message.text = incoming.text.slice(0, MAX_XMTP_TEXT);
  } else if (incoming.attachment) {
    const { filename, mimeType, data } = incoming.attachment;
    const name = safeFileName(filename);
    if (data.length > MAX_INCOMING_ATTACHMENT_BASE64) {
      message.text = `Вложение «${name}» слишком большое и не сохранено`;
    } else {
      try {
        const mime = safeMime(mimeType);
        message.mediaUrl = await saveBase64(name, data);
        message.mediaKind = kindFromMime(mime);
        message.mediaName = name;
        message.mediaMime = mime;
        message.mediaSize = base64Bytes(data);
      } catch (error) {
        console.warn('Could not save an attachment:', describeError(error));
        message.text = `Вложение «${name}» не удалось сохранить`;
      }
    }
  } else if (incoming.ipfsFile) {
    if (options.history) {
      // В истории могут быть тысячи файлов — массово ничего не качаем.
      message.text = `Вложение «${safeFileName(
        incoming.ipfsFile.name,
      )}» из истории не загружено`;
    } else {
      await fetchIPFSFile(message, incoming.ipfsFile);
    }
  } else if (incoming.externalAttachment) {
    message.text = `Вложение «${safeFileName(
      incoming.externalAttachment.filename,
    )}» лежит на внешнем сервере и не загружено`;
  } else {
    return;
  }

  if (incoming.groupId) {
    // Заодно дозаполняет групповой чат, созданный без данных из сети.
    chat = await ensureGroupChat(incoming.groupId);
  } else if (!chat) {
    chat = await useChatStore
      .getState()
      .createChat(shortAddress(incoming.from), incoming.from);
  }
  try {
    await useChatStore
      .getState()
      .addMessage(
        chat.id,
        { ...message, chatId: chat.id },
        options.history ? { countUnread: false } : undefined,
      );
  } catch (error) {
    if (message.mediaUrl) {
      deleteMedia(message.mediaUrl).catch(() => {});
    }
    throw error;
  }
  recordReceived(message.mediaSize ?? utf8Bytes(message.text));
  if (!options.history) {
    // Без await: долгий запрос разрешения не должен держать очередь приёма.
    notifyNewMessage(chat.id, chat.name).catch(() => {});
  }
};

let stopXMTPStream: (() => void) | null = null;
let startingXMTPStream = false;
// «Эпоха» вместо флага: старт стрима асинхронный (инициализация, сеть), и
// пока он идёт, телефон мог уйти офлайн или в фон. Каждая остановка
// увеличивает эпоху; запуск, обнаружив, что эпоха сменилась, сам закрывает
// только что открытый стрим, а не оставляет его работать «в никуда».
let xmtpStreamEpoch = 0;

// Догон после перерыва начинается с самого нового ВХОДЯЩЕГО сообщения со
// статусом sent (так помечаются пришедшие по XMTP). Свои и mesh-сообщения
// сюда не годятся: свои — с нашим временем, а mesh — с временем получения,
// и по ним догон пропустил бы реально пропущенное в XMTP.
const newestXMTPTimestamp = (): number => {
  // Не раньше границы автоудаления: удалённое при догоне не запрашиваем.
  let newest = retentionCutoff();
  for (const list of Object.values(useChatStore.getState().messages)) {
    for (const message of list) {
      if (
        message.senderId !== OWN_SENDER_ID &&
        message.status === 'sent' &&
        message.timestamp > newest
      ) {
        newest = message.timestamp;
      }
    }
  }
  return newest;
};

/** Запускает приём XMTP. Нужен интернет; повторный вызов безопасен. */
export const startReceivingXMTP = async (): Promise<void> => {
  if (stopXMTPStream || startingXMTPStream) {
    return;
  }
  startingXMTPStream = true;
  const epoch = xmtpStreamEpoch;
  try {
    const { client } = await XMTPService.initializeXMTP();
    const stop = await XMTPService.listenForMessages(
      client,
      incoming => enqueueReceive(() => receiveXMTPMessage(incoming)),
      newestXMTPTimestamp(),
    );
    if (epoch !== xmtpStreamEpoch) {
      // Остановили во время старта (пропала сеть, приложение ушло в фон).
      stop();
    } else {
      stopXMTPStream = stop;
    }
  } catch (error) {
    console.warn('Could not start receiving over XMTP:', describeError(error));
    if (epoch === xmtpStreamEpoch) {
      // Приём всё ещё нужен (его никто не остановил). Без повтора приложение
      // оглохло бы до следующей смены сети или выхода на передний план,
      // например после короткого сбоя XMTP прямо на старте.
      scheduleXMTPRetry();
    }
  } finally {
    startingXMTPStream = false;
  }
};

export const XMTP_RETRY_MS = 15_000;
let xmtpRetryTimer: ReturnType<typeof setTimeout> | null = null;

const scheduleXMTPRetry = () => {
  if (xmtpRetryTimer) {
    return;
  }
  xmtpRetryTimer = setTimeout(() => {
    xmtpRetryTimer = null;
    // Заново проверяет сеть и передний план: офлайн или в фоне — останавливает.
    applyConnectivity();
  }, XMTP_RETRY_MS);
  // Только для Node (тесты): этот таймер не должен держать процесс.
  (xmtpRetryTimer as { unref?: () => void }).unref?.();
};

export const stopReceivingXMTP = (): void => {
  xmtpStreamEpoch += 1;
  if (xmtpRetryTimer) {
    clearTimeout(xmtpRetryTimer);
    xmtpRetryTimer = null;
  }
  stopXMTPStream?.();
  stopXMTPStream = null;
};

// ---------------------------------------------------------------------------
// Синхронизация истории (кошелёк, восстановленный из seed-фразы)

// Признаки того, что у устройства уже есть своя история. Демо-чаты
// (отправители "user-…", id "msg-1…3") не в счёт.
const hasLocalHistory = (): boolean =>
  Object.values(useChatStore.getState().messages).some(list =>
    list.some(
      message =>
        message.senderId === OWN_SENDER_ID ||
        message.id.startsWith('mesh-') ||
        message.id.startsWith('xmtp-'),
    ),
  );

let syncingHistory: Promise<void> | null = null;

/**
 * Затягивает всю XMTP-историю кошелька в SQLite и стор — один раз на кошелёк
 * на этом устройстве. Это случай кошелька, восстановленного из seed-фразы в
 * пустое приложение. Устройство, где уже есть свои сообщения, только
 * помечается как синхронизированное: история добавила бы копии отправленных
 * с него файлов (у них нет нашего id для сверки). Сообщения идут через ту же
 * очередь приёма и проверку дублей, что и живые, но без уведомлений и
 * счётчика непрочитанных. Неудачная синхронизация повторится при следующем
 * подключении.
 */
export const syncHistoryIfNeeded = (): Promise<void> => {
  syncingHistory ??= (async () => {
    try {
      const { client, address } = await XMTPService.initializeXMTP();
      if (await isHistorySynced(address)) {
        return;
      }
      if (!hasLocalHistory()) {
        await XMTPService.syncHistory(client, incoming =>
          enqueueReceive(() => receiveXMTPMessage(incoming, { history: true })),
        );
      }
      await markHistorySynced(address);
    } catch (error) {
      console.warn('XMTP history sync failed:', describeError(error));
    }
  })().finally(() => {
    syncingHistory = null;
  });
  return syncingHistory;
};

// ---------------------------------------------------------------------------
// Повтор неотправленного, когда возвращается интернет

// Файлы больше лимита IPFS не уйдут никогда — пропускаем их.
// Повторяем и `failed`, и `mesh`: у Bluetooth нет подтверждения доставки,
// так что `mesh` значит лишь «отдали в радио/в очередь». XMTP-копия
// гарантирует доставку, а дубль получатель отбросит.
// `sent` у сообщения, которое ещё лежит в relay_queue, значит лишь «забрал
// курьер»: он может и не встретить адресата, поэтому XMTP остаётся страховкой.
const canRetry = (message: Message, inRelayQueue: Set<string>) =>
  message.senderId === OWN_SENDER_ID &&
  (message.status === 'failed' ||
    message.status === 'mesh' ||
    message.status === 'searching' ||
    (message.status === 'sent' && inRelayQueue.has(message.id))) &&
  // Файл уже удалён: без него ушла бы только подпись.
  (message.mediaUrl || !message.mediaKind) &&
  (message.mediaUrl
    ? (message.mediaSize ?? 0) <= IPFSService.MAX_IPFS_FILE_BYTES
    : message.text.trim().length > 0);

const flushOnce = async (): Promise<void> => {
  if (!(await isOnline())) {
    return;
  }
  const { chats, messages } = useChatStore.getState();
  const inRelayQueue = new Set(
    await DatabaseService.getOwnRelayMessageIds().catch(() => []),
  );
  const queue: {
    chatId: string;
    target: XMTPService.XMTPTarget;
    message: Message;
  }[] = [];
  for (const chat of chats) {
    const target = xmtpTargetOf(chat);
    if (chat.id === SAVED_CHAT_ID || !target) {
      continue;
    }
    for (const message of messages[chat.id] ?? []) {
      if (canRetry(message, inRelayQueue)) {
        queue.push({ chatId: chat.id, target, message });
      }
    }
  }
  queue.sort((a, b) => a.message.timestamp - b.message.timestamp);

  for (const { chatId, target, message } of queue) {
    const status = message.mediaUrl
      ? await sendMediaViaXMTP(
          {
            uri: message.mediaUrl,
            name: message.mediaName ?? 'file',
            mime: message.mediaMime ?? 'application/octet-stream',
            size: message.mediaSize ?? 0,
          },
          target,
        )
      : await sendViaXMTP(message, target);
    // Уже `sent` (у курьера): неудачная страховка не должна краснеть.
    if (status !== message.status && message.status !== 'sent') {
      await settleStatus(chatId, message.id, status);
    }
    if (status === 'sent' && !message.mediaUrl && target.kind === 'dm') {
      // Ушло через XMTP — в очереди ретрансляции Bluetooth больше не нужно.
      try {
        await MeshService.forgetQueuedMessage(message.id);
      } catch {
        // По возможности: опоздавшую mesh-копию получатель всё равно отбросит по id.
      }
    }
    if (status === 'failed' && !(await isOnline())) {
      // Сеть снова пропала — остальное оставляем на следующий раз.
      return;
    }
  }
};

let flushing: Promise<void> | null = null;
let flushAgain = false;

/**
 * Отправляет через XMTP, от старых к новым, свои сообщения со статусом
 * `failed` или только отданные в Bluetooth (`mesh`, у которого нет
 * подтверждения доставки). Офлайн ничего не делает. Вызовы во время идущего
 * прогона разделяют его; если вызов пришёл посреди прогона (сеть снова
 * вернулась), после него будет ещё один, потому что очередь собрана раньше.
 */
export const flushPendingMessages = (): Promise<void> => {
  if (flushing) {
    flushAgain = true;
    return flushing;
  }
  flushing = (async () => {
    do {
      flushAgain = false;
      try {
        await flushOnce();
      } catch (error) {
        console.warn('Retrying unsent messages failed:', describeError(error));
      }
    } while (flushAgain);
  })().finally(() => {
    flushing = null;
  });
  return flushing;
};

let unsubscribeNetwork: (() => void) | null = null;
let appStateSubscription: { remove: () => void } | null = null;
let networkOnline = false;
let inForeground = true;

// Приём XMTP работает только на переднем плане: держать стрим без пользователя
// — расход батареи. При возврате догон XMTP восстановит пропущенное (см.
// listenForMessages). Bluetooth в фоне остаётся только на Android, под
// foreground service (см. MeshService); iOS всё равно приостановит процесс.
const applyConnectivity = () => {
  if (networkOnline && inForeground) {
    // Здесь, а не при старте: без сети токен не получить, а приложение часто
    // запускают именно офлайн. Успешная регистрация повторно не выполняется.
    initNotifications()
      .then(() => initPush())
      .catch(() => {});
    startReceivingXMTP()
      .then(syncHistoryIfNeeded)
      .then(flushPendingMessages)
      .catch(() => {});
  } else {
    stopReceivingXMTP();
  }
};

/**
 * Запускает всё фоновое: Bluetooth и наблюдение за сетью, которое при
 * появлении интернета включает приём XMTP и повтор неотправленного (а при
 * пропаже — выключает приём). И то и другое на паузе, пока приложение не на
 * переднем плане.
 */
export const startServices = (): void => {
  // Незашифрованная копия истории от прошлого экспорта не должна жить
  // в кэше дольше одного запуска (см. ExportService).
  removeExportFile().catch(() => {});
  inForeground = AppState.currentState !== 'background';
  if (inForeground) {
    startMesh().catch(() => console.warn('Mesh networking is unavailable'));
    // Спрашиваем сейчас, на переднем плане: позже системный диалог не покажется.
    initNotifications().catch(() => {});
  }
  unsubscribeNetwork ??= subscribeToOnline(state => {
    networkOnline = state;
    applyConnectivity();
  });
  appStateSubscription ??= AppState.addEventListener('change', next => {
    const foreground = next !== 'background';
    if (foreground === inForeground) {
      return;
    }
    inForeground = foreground;
    if (foreground) {
      startMesh().catch(() => console.warn('Mesh networking is unavailable'));
    } else if (Platform.OS !== 'android') {
      MeshService.stop().catch(() => {});
    }
    applyConnectivity();
  });
};

export const stopServices = async (): Promise<void> => {
  unsubscribeNetwork?.();
  unsubscribeNetwork = null;
  appStateSubscription?.remove();
  appStateSubscription = null;
  networkOnline = false;
  stopPush();
  stopReceivingXMTP();
  await MeshService.stop();
};
