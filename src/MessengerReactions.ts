import { useChatStore, type Chat, type Message } from './store/useChatStore';
import * as XMTPService from './services/XMTPService';
import { isOnline } from './services/NetworkService';
import { isReactionEmoji } from './store/reactions';
import { SAVED_CHAT_ID } from './store/savedMessages';
import { OWN_SENDER_ID, senderMessageId, xmtpMessageId } from './messageIds';
import type { HybridReaction } from './services/HybridReactionCodec';

// ─── Реакции: отправка и приём. Как устроено и почему так ────────────────
//
// Своя реакция ставится сразу (SQLite, потом экран) и затем уходит в XMTP —
// так же, как оптимистичная отправка текста, только без статуса: реакция —
// мелочь, ради неё не держим очередь повторов. Нет интернета или XMTP не
// ответил → реакция остаётся у нас, собеседник её не увидит (это записано
// в ARCHITECTURE.md как ограничение). По Bluetooth реакции не ходят.
//
// Нажатие на ту же реакцию снимает её («removed»), на другую — заменяет
// («added» с новым эмодзи: у получателя одна реакция на человека).
//
// Приём: реакция применяется только к сообщению ТОГО чата, откуда она
// пришла (личного с отправителем или группы). Иначе собеседник из одного
// чата мог бы, угадав id, ставить реакции на сообщения в чужих чатах.
// Реакция не создаёт чат и не даёт уведомления.

/**
 * Как собеседник найдёт это сообщение: по автору и id от приложения автора
 * (см. HybridReactionCodec) или по XMTP id. null для сообщений, которые есть
 * только у нас (демо-данные).
 */
export const reactionReference = (
  message: Pick<Message, 'id' | 'senderId'>,
  ownAddress: string,
): Pick<HybridReaction, 'messageId' | 'author'> | null => {
  if (message.id.startsWith('xmtp-')) {
    return { messageId: message.id.slice('xmtp-'.length) };
  }
  if (message.senderId === OWN_SENDER_ID) {
    return { messageId: message.id, author: ownAddress.toLowerCase() };
  }
  const prefix = senderMessageId(message.senderId, '');
  if (message.id.startsWith(prefix) && message.id.length > prefix.length) {
    return {
      messageId: message.id.slice(prefix.length),
      author: message.senderId.toLowerCase(),
    };
  }
  return null;
};

const targetOf = (chat: Chat): XMTPService.XMTPTarget | null =>
  chat.groupId
    ? { kind: 'group', groupId: chat.groupId }
    : chat.peerAddress
    ? { kind: 'dm', address: chat.peerAddress }
    : null;

// Свои нажатия выполняются строго по очереди: поставить или снять, решается
// по реакции после сохранения предыдущего нажатия, поэтому быстрый двойной
// тап — это «поставить и снять», а не две постановки.
let ownQueue: Promise<unknown> = Promise.resolve();

/**
 * Ставит реакцию (или снимает, если это тот же эмодзи) и, если есть сеть,
 * отправляет её в чат через XMTP. Локальное изменение остаётся, даже если
 * отправка не удалась. Отклоняется, только если не удалось сохранить локально.
 */

export const reactToMessage = (
  chatId: string,
  messageId: string,
  emoji: string,
): Promise<void> => {
  const run = () => react(chatId, messageId, emoji);
  const result = ownQueue.then(run, run);
  ownQueue = result.catch(() => {});
  return result;
};

const react = async (
  chatId: string,
  messageId: string,
  emoji: string,
): Promise<void> => {
  if (!isReactionEmoji(emoji)) {
    throw new Error('Unknown reaction');
  }
  const state = useChatStore.getState();
  const chat = state.chats.find(item => item.id === chatId);
  const message = (state.messages[chatId] ?? []).find(
    item => item.id === messageId,
  );
  if (!chat || !message) {
    return;
  }
  const previous = message.reactions?.[OWN_SENDER_ID];
  const removing = previous === emoji;
  const found = await state.applyReaction(
    chatId,
    messageId,
    OWN_SENDER_ID,
    removing ? null : emoji,
  );
  const target = targetOf(chat);
  if (!found || chat.id === SAVED_CHAT_ID || !target) {
    // Заметки себе и чаты без адреса остаются локальными.
    return;
  }
  if (!(await isOnline())) {
    console.warn('Offline: the reaction is kept on this phone only');
    return;
  }
  try {
    const { client, address } = await XMTPService.initializeXMTP();
    const reference = reactionReference(message, address);
    if (!reference) {
      return;
    }
    await XMTPService.sendReaction(client, target, {
      ...reference,
      emoji,
      action: removing ? 'removed' : 'added',
    });
  } catch (error) {
    // Только причина, без того, на что ставили реакцию.
    console.warn(
      'Reaction not sent:',
      error instanceof Error ? error.message : 'unknown error',
    );
  }
};

/**
 * Применяет реакцию, пришедшую по XMTP. `chat` — чат, откуда она пришла
 * (личный с отправителем или группа); `ownAddress` — адрес нашего кошелька.
 * Вызывать только изнутри очереди приёма.
 */
export const receiveReaction = async (
  chat: Chat,
  incoming: XMTPService.IncomingXMTPMessage,
  ownAddress: string,
  own = false,
): Promise<void> => {
  const reaction = incoming.reaction;
  if (!reaction) {
    return;
  }
  let localId: string;
  if (!reaction.author) {
    localId = xmtpMessageId(reaction.messageId);
  } else if (reaction.author === ownAddress.toLowerCase()) {
    localId = reaction.messageId;
  } else {
    localId = senderMessageId(reaction.author, reaction.messageId);
  }
  await useChatStore
    .getState()
    .applyReaction(
      chat.id,
      localId,
      own ? OWN_SENDER_ID : incoming.from,
      reaction.action === 'added' ? reaction.emoji : null,
    );
};
