import { AppState } from 'react-native';
import {
  useChatStore,
  type Message,
  type MessageStatus,
} from './store/useChatStore';
import * as XMTPService from './services/XMTPService';
import { DatabaseService } from './services/DatabaseService';
import * as MeshService from './services/MeshService';
import {
  deleteMedia,
  kindFromMime,
  persistMedia,
  safeFileName,
  saveBase64,
  type PickedMedia,
} from './services/MediaService';
import { isOnline, subscribeToOnline } from './services/NetworkService';
import { SAVED_CHAT_ID } from './store/savedMessages';

// Every message is saved to SQLite and shown in the UI first, then routed:
// online  -> XMTP, and if XMTP fails (servers down, timeout) -> Bluetooth mesh
// offline -> Bluetooth mesh (MeshService, end-to-end encrypted)
// If the mesh fails too (the peer is not nearby), the message is `failed` and
// goes out over XMTP again when the retry queue runs.

// How long one XMTP send may take before we give up and try the mesh. XMTP's
// own calls have no deadline, so a dead connection would otherwise hang.
export const XMTP_SEND_TIMEOUT_MS = 10_000;

const OWN_SENDER_ID = 'me';

const newMessageId = () =>
  `msg-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

const MAX_INCOMING_TEXT = 4096;

// Over Bluetooth a file is split into tiny BLE writes: above this it would
// take far too long (and media over the mesh is not implemented yet anyway).
export const MAX_MESH_MEDIA_BYTES = 100 * 1024;

export const MESH_MEDIA_TOO_LARGE =
  'Файл слишком большой для передачи по Bluetooth. Подключитесь к интернету или Wi-Fi Direct';

/** A file that can't be sent. The message is meant to be shown to the user. */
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

/**
 * Records how a send ended. By now the message has already gone out (or
 * failed), so a database error here must not look like a failed send to the
 * caller: it is logged and the in-memory status stays correct.
 */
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
    await MeshService.sendMessage(peerAddress, {
      id: message.id,
      text: message.text,
      timestamp: message.timestamp,
    });
    return 'mesh';
  } catch (error) {
    // Log only the reason: never the message text or key material.
    console.warn('Mesh send failed:', describeError(error));
    return 'failed';
  }
};

/** Rejects if `work` takes longer than `ms` (the work itself is not stopped). */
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

const sendViaXMTP = async (
  message: Message,
  peerAddress: string | undefined,
  timeoutMs?: number,
): Promise<MessageStatus> => {
  if (!peerAddress) {
    console.warn('Chat has no XMTP address; message kept locally');
    return 'failed';
  }
  try {
    const send = async () => {
      const { client } = await XMTPService.initializeXMTP();
      // The message id travels along, so the receiver can drop this copy if
      // the same message already reached it over Bluetooth (or over XMTP
      // later, if a timed-out send still goes through).
      await XMTPService.sendMessage(
        client,
        peerAddress,
        message.text,
        message.id,
      );
    };
    await (timeoutMs ? withTimeout(send(), timeoutMs) : send());
    return 'sent';
  } catch (error) {
    // Log only the reason: never the message text or key material.
    console.warn('XMTP send failed:', describeError(error));
    return 'failed';
  }
};

/**
 * Saves an outgoing message, shows it in the chat, then sends it over XMTP
 * when online (falling back to the mesh if XMTP fails) or hands it to the
 * mesh when offline. Resolves to the final
 * delivery status, which is also written to the store and SQLite.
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
    // Notes to yourself: stored on the device only, nothing to send.
    await store.addMessage(chatId, { ...message, status: 'sent' });
    return 'sent';
  }

  await store.addMessage(chatId, message);

  const peerAddress = store.chats.find(chat => chat.id === chatId)?.peerAddress;
  let status: MessageStatus;
  if (await isOnline()) {
    status = await sendViaXMTP(message, peerAddress, XMTP_SEND_TIMEOUT_MS);
    if (status === 'failed' && peerAddress) {
      // XMTP is unreachable: try the phone next to us. MeshService finds out
      // whether the peer is in range (it only writes to the device whose
      // signed hello proves it owns the address) and throws if it is not.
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
  peerAddress: string | undefined,
): Promise<MessageStatus> => {
  if (!peerAddress) {
    console.warn('Chat has no XMTP address; file kept locally');
    return 'failed';
  }
  try {
    const { client } = await XMTPService.initializeXMTP();
    await XMTPService.sendMediaMessage(client, peerAddress, media);
    return 'sent';
  } catch (error) {
    // Log only the reason: never file names or contents.
    console.warn('XMTP media send failed:', describeError(error));
    return 'failed';
  }
};

/**
 * Sends a picked file. Rejects with a MediaSendError, before anything is
 * saved, when the file can't go out over the current connection:
 * online -> XMTP (inline attachment, size-limited)
 * offline -> only up to MAX_MESH_MEDIA_BYTES, and the mesh does not carry
 * files yet, so a small file is saved and ends as `failed`.
 */
export const sendMediaMessage = async (
  chatId: string,
  picked: PickedMedia,
): Promise<MessageStatus> => {
  const isSaved = chatId === SAVED_CHAT_ID;
  const online = isSaved ? true : await isOnline();

  if (!online && picked.size > MAX_MESH_MEDIA_BYTES) {
    throw new MediaSendError(MESH_MEDIA_TOO_LARGE);
  }
  if (
    !isSaved &&
    online &&
    picked.size > XMTPService.MAX_INLINE_ATTACHMENT_BYTES
  ) {
    throw new MediaSendError(
      `Файл слишком большой для отправки через XMTP (максимум ${Math.floor(
        XMTPService.MAX_INLINE_ATTACHMENT_BYTES / 1024,
      )} КБ).`,
    );
  }

  let media: PickedMedia;
  try {
    media = await persistMedia(picked);
  } catch {
    // The source is gone (deleted from the gallery) or unreadable.
    throw new MediaSendError(MEDIA_UNREADABLE);
  }
  if (media.size <= 0) {
    // A copy of an empty or broken file: nothing to send, don't keep it.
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
    await store.addMessage(chatId, message);
  } catch (error) {
    // Nothing references the copy, so don't leave it on disk.
    deleteMedia(media.uri).catch(() => {});
    throw error;
  }
  if (isSaved) {
    return 'sent';
  }

  const peerAddress = store.chats.find(chat => chat.id === chatId)?.peerAddress;
  let status: MessageStatus;
  if (online) {
    status = await sendMediaViaXMTP(
      {
        uri: media.uri,
        name: media.name,
        mime: media.mime,
        size: media.size,
      },
      peerAddress,
    );
  } else {
    console.warn('Sending files over the mesh is not supported yet');
    status = 'failed';
  }

  await settleStatus(chatId, message.id, status);
  return status;
};

/**
 * The id under which a message is stored when it carries the id its sender's
 * app gave it, whichever way it arrived (Bluetooth or XMTP). The "mesh-"
 * prefix is historical. The sender's address is part of it, so one peer can't
 * overwrite another's messages by reusing an id.
 */
export const senderMessageId = (from: string, id: string) =>
  `mesh-${from.toLowerCase()}-${id}`;

/** True if this message is already stored (in memory or in SQLite). */
const isStored = async (chatId: string | undefined, id: string) => {
  if (
    chatId &&
    (useChatStore.getState().messages[chatId] ?? []).some(m => m.id === id)
  ) {
    return true;
  }
  return DatabaseService.messageExists(id);
};

const shortAddress = (address: string) =>
  `${address.slice(0, 6)}…${address.slice(-4)}`;

/**
 * Stores a message that arrived over the mesh. The sender's address comes
 * from their verified signature, not from anything they claim in the payload.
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
  // Namespaced by sender so a peer can't overwrite someone else's message.
  const id = senderMessageId(incoming.from, incoming.id);

  let chat = useChatStore
    .getState()
    .chats.find(
      item => item.peerAddress?.toLowerCase() === incoming.from.toLowerCase(),
    );
  if (!chat) {
    chat = await useChatStore
      .getState()
      .createChat(shortAddress(incoming.from), incoming.from);
  }

  if (await isStored(chat.id, id)) {
    // Duplicate or replayed frame, or the same message already arrived by XMTP.
    return;
  }

  await useChatStore.getState().addMessage(chat.id, {
    id,
    chatId: chat.id,
    text: incoming.text,
    senderId: incoming.from,
    // Our clock, not the sender's: a peer can't backdate or reorder history.
    timestamp: Date.now(),
    status: 'mesh',
  });
};

// Incoming messages (mesh and XMTP) are stored one at a time, so two messages
// from a new sender can't create two chats.
let receiveQueue: Promise<void> = Promise.resolve();

const enqueueReceive = (job: () => Promise<void>) => {
  receiveQueue = receiveQueue.then(job).catch(error => {
    console.warn('Failed to store an incoming message:', describeError(error));
  });
};

/** Starts advertising and receiving over Bluetooth. Call once at startup. */
export const startMesh = (): Promise<void> =>
  MeshService.start(message => {
    enqueueReceive(() => receiveMeshMessage(message));
  });

// ---------------------------------------------------------------------------
// Incoming XMTP messages

const MAX_XMTP_TEXT = 16384;
// base64 of the largest inline attachment we would ever send, with slack.
const MAX_INCOMING_ATTACHMENT_BASE64 =
  Math.ceil((XMTPService.MAX_INLINE_ATTACHMENT_BYTES * 4) / 3) + 8;

// A sender controls the MIME type; keep only something that looks like one.
const MIME_FORMAT = /^[\w.+-]{1,64}\/[\w.+-]{1,64}$/;
const safeMime = (mime: string) =>
  MIME_FORMAT.test(mime) ? mime : 'application/octet-stream';

const base64Bytes = (data: string) =>
  Math.floor((data.length * 3) / 4) -
  (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);

/**
 * Stores a message that arrived over XMTP. The sender's address comes from
 * XMTP's own identity data. Creates the chat on first contact, drops
 * duplicates (XMTP can deliver a message again after a restart), and never
 * downloads anything: an attachment is only kept if it came inside the message.
 */
export const receiveXMTPMessage = async (
  incoming: XMTPService.IncomingXMTPMessage,
): Promise<void> => {
  if (!incoming.id || incoming.id.length > 128) {
    return;
  }
  // A message that carries its sender's id is stored under that id, so a copy
  // that also came (or comes) over Bluetooth is recognised.
  const id = incoming.senderMessageId
    ? senderMessageId(incoming.from, incoming.senderMessageId)
    : `xmtp-${incoming.id}`;
  if (incoming.senderMessageId && incoming.senderMessageId.length > 128) {
    return;
  }

  let chat = useChatStore
    .getState()
    .chats.find(
      item => item.peerAddress?.toLowerCase() === incoming.from.toLowerCase(),
    );
  if (await isStored(chat?.id, id)) {
    return;
  }

  const message: Message = {
    id,
    text: '',
    senderId: incoming.from,
    // The network's send time, but never in the future.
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
  } else if (incoming.externalAttachment) {
    message.text = `Вложение «${safeFileName(
      incoming.externalAttachment.filename,
    )}» лежит на внешнем сервере и не загружено`;
  } else {
    return;
  }

  if (!chat) {
    chat = await useChatStore
      .getState()
      .createChat(shortAddress(incoming.from), incoming.from);
  }
  try {
    await useChatStore
      .getState()
      .addMessage(chat.id, { ...message, chatId: chat.id });
  } catch (error) {
    if (message.mediaUrl) {
      deleteMedia(message.mediaUrl).catch(() => {});
    }
    throw error;
  }
};

let stopXMTPStream: (() => void) | null = null;
let startingXMTPStream = false;
// Bumped by every stopReceivingXMTP(), so a start that was still in flight
// when the phone went offline (or to the background) can tell it was cancelled
// and shuts its stream down instead of leaving it running.
let xmtpStreamEpoch = 0;

// Where catch-up starts: just after the newest message we already have that
// arrived over XMTP (incoming, status `sent`; mesh ones are `mesh`).
const newestXMTPTimestamp = (): number => {
  let newest = 0;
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

/** Starts receiving XMTP messages. Needs internet; safe to call repeatedly. */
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
      // Stopped while starting (connection lost, app backgrounded).
      stop();
    } else {
      stopXMTPStream = stop;
    }
  } catch (error) {
    console.warn('Could not start receiving over XMTP:', describeError(error));
  } finally {
    startingXMTPStream = false;
  }
};

export const stopReceivingXMTP = (): void => {
  xmtpStreamEpoch += 1;
  stopXMTPStream?.();
  stopXMTPStream = null;
};

// ---------------------------------------------------------------------------
// Retrying unsent messages when the internet comes back

// Files too big for an inline XMTP attachment can never go out: skip them.
const canRetry = (message: Message) =>
  message.senderId === OWN_SENDER_ID &&
  (message.status === 'failed' || message.status === 'mesh') &&
  (message.mediaUrl
    ? (message.mediaSize ?? 0) <= XMTPService.MAX_INLINE_ATTACHMENT_BYTES
    : message.text.trim().length > 0);

const flushOnce = async (): Promise<void> => {
  if (!(await isOnline())) {
    return;
  }
  const { chats, messages } = useChatStore.getState();
  const queue: { chatId: string; peerAddress: string; message: Message }[] = [];
  for (const chat of chats) {
    if (chat.id === SAVED_CHAT_ID || !chat.peerAddress) {
      continue;
    }
    for (const message of messages[chat.id] ?? []) {
      if (canRetry(message)) {
        queue.push({ chatId: chat.id, peerAddress: chat.peerAddress, message });
      }
    }
  }
  queue.sort((a, b) => a.message.timestamp - b.message.timestamp);

  for (const { chatId, peerAddress, message } of queue) {
    const status = message.mediaUrl
      ? await sendMediaViaXMTP(
          {
            uri: message.mediaUrl,
            name: message.mediaName ?? 'file',
            mime: message.mediaMime ?? 'application/octet-stream',
            size: message.mediaSize ?? 0,
          },
          peerAddress,
        )
      : await sendViaXMTP(message, peerAddress);
    if (status !== message.status) {
      await settleStatus(chatId, message.id, status);
    }
    if (status === 'failed' && !(await isOnline())) {
      // The connection dropped again: keep the rest for next time.
      return;
    }
  }
};

let flushing: Promise<void> | null = null;
let flushAgain = false;

/**
 * Sends your own messages that are `failed` or only handed to Bluetooth
 * (`mesh`, which has no delivery receipt) over XMTP, oldest first. Does
 * nothing while offline. Calls made while a flush runs share it; if one
 * arrives mid-flush (the connection came back again), the flush runs once
 * more afterwards, because its queue was built before that.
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

// Receiving over XMTP and the Bluetooth radio run only while the app is in the
// foreground (the mesh has no background mode, and a stream kept open in the
// background only drains the battery). Coming back, XMTP replays what it
// missed (see listenForMessages).
const applyConnectivity = () => {
  if (networkOnline && inForeground) {
    startReceivingXMTP()
      .then(flushPendingMessages)
      .catch(() => {});
  } else {
    stopReceivingXMTP();
  }
};

/**
 * Starts everything that runs in the background: Bluetooth, and a connectivity
 * watcher that starts XMTP receiving and the retry of unsent messages whenever
 * the phone is online (and stops receiving when it goes offline). Both pause
 * while the app is not in the foreground.
 */
export const startServices = (): void => {
  inForeground = AppState.currentState !== 'background';
  if (inForeground) {
    startMesh().catch(() => console.warn('Mesh networking is unavailable'));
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
    } else {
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
  stopReceivingXMTP();
  await MeshService.stop();
};
