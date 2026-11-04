import { useChatStore, type Chat } from './store/useChatStore';
import * as XMTPService from './services/XMTPService';
import { isOnline } from './services/NetworkService';
import { enqueueReceive } from './receiveQueue';

// ─── Групповые чаты: оркестрация. Как устроено и почему так ──────────────
//
// Группа = XMTP-группа (MLS) + строка в chats с groupId и её участники в
// chat_participants. Источник правды о составе и названии — сеть XMTP; у нас
// копия для экрана, которая обновляется, когда из группы приходит
// «группа изменилась» (groupUpdate) или первое сообщение из неизвестной группы.
//
// Почему создание только онлайн: группа создаётся в сети XMTP (ключи MLS,
// приглашения участникам). Bluetooth-mesh группы не переносит — он 1:1, и
// рассылать каждому по Bluetooth значило бы раскрыть, кто с кем в группе,
// всем телефонам вокруг. Поэтому сообщения в группу без интернета получают
// `failed` и уходят через XMTP, когда сеть вернётся (flushPendingMessages).
//
// Почему локальная запись идёт через очередь приёма: сразу после создания
// из сети может прийти сообщение этой же группы, и оно тоже захочет создать
// для неё чат. Очередь гарантирует, что чат будет один.

const DEFAULT_GROUP_NAME = 'Группа';

/** Почему не удалось создать группу. Текст ошибки показывается пользователю. */
export class GroupCreateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GroupCreateError';
  }
}

const shortAddress = (address: string) =>
  `${address.slice(0, 6)}…${address.slice(-4)}`;

const findGroupChat = (groupId: string) =>
  useChatStore.getState().chats.find(chat => chat.groupId === groupId);

/**
 * Создаёт XMTP-группу с этими людьми и добавляет её чат. Нужен интернет.
 * Отклоняется с GroupCreateError (текст для пользователя).
 */
export const createGroup = async (
  name: string,
  participantAddresses: string[],
): Promise<Chat> => {
  const cleanName = XMTPService.cleanGroupName(name);
  if (!cleanName) {
    throw new GroupCreateError('Введите название группы.');
  }
  if (participantAddresses.length === 0) {
    throw new GroupCreateError('Выберите хотя бы одного участника.');
  }
  if (participantAddresses.length > XMTPService.MAX_GROUP_MEMBERS) {
    throw new GroupCreateError(
      `В группе может быть не больше ${XMTPService.MAX_GROUP_MEMBERS} участников.`,
    );
  }
  if (!(await isOnline())) {
    throw new GroupCreateError(
      'Группу можно создать только при подключении к интернету.',
    );
  }

  let info: XMTPService.GroupInfo;
  try {
    const { client } = await XMTPService.initializeXMTP();
    info = await XMTPService.createGroupConversation(
      client,
      participantAddresses,
      cleanName,
    );
  } catch (error) {
    if (error instanceof XMTPService.GroupMembersUnreachableError) {
      throw new GroupCreateError(
        `Эти контакты ещё не пользовались XMTP, их нельзя добавить: ${error.addresses
          .map(shortAddress)
          .join(', ')}`,
      );
    }
    // Только причина, без адресов и имён.
    console.warn(
      'Could not create a group:',
      error instanceof Error ? error.message : 'unknown error',
    );
    throw new GroupCreateError(
      'Не удалось создать группу. Проверьте подключение и попробуйте ещё раз.',
    );
  }

  let chat: Chat | undefined;
  let failure: unknown;
  await enqueueReceive(async () => {
    try {
      chat =
        findGroupChat(info.groupId) ??
        (await useChatStore
          .getState()
          .createGroupChat(info.name, info.groupId, info.members));
    } catch (error) {
      failure = error;
    }
  });
  if (!chat) {
    console.warn(
      'Could not save a new group:',
      failure instanceof Error ? failure.message : 'unknown error',
    );
    // В XMTP группа уже есть; её чат появится с первым сообщением.
    throw new GroupCreateError(
      'Группа создана, но не сохранилась на телефоне. Она появится с первым сообщением.',
    );
  }
  return chat;
};

const sameMembers = (a: string[] = [], b: string[] = []) =>
  a.length === b.length &&
  a.every(
    (address, index) => address.toLowerCase() === b[index]?.toLowerCase(),
  );

/**
 * Чат XMTP-группы; создаётся по данным из сети, когда из группы впервые что-то
 * приходит. С `refresh` название и состав перечитываются (группа изменилась).
 * Вызывать только изнутри очереди приёма.
 */
export const ensureGroupChat = async (
  groupId: string,
  options: { refresh?: boolean } = {},
): Promise<Chat> => {
  const existing = findGroupChat(groupId);
  // Чат, созданный без данных из сети (см. ниже), получит их со следующим
  // сообщением; в остальных случаях перечитываем только по groupUpdate.
  const refresh =
    options.refresh || (existing && existing.participants?.length === 0);
  if (existing && !refresh) {
    return existing;
  }
  let info: XMTPService.GroupInfo;
  try {
    const { client } = await XMTPService.initializeXMTP();
    info = await XMTPService.getGroupInfo(client, groupId);
  } catch (error) {
    console.warn(
      'Could not read a group from XMTP:',
      error instanceof Error ? error.message : 'unknown error',
    );
    if (existing) {
      return existing;
    }
    // Не теряем сообщение: догон XMTP начинается после самого нового
    // входящего, и выброшенное здесь сообщение уже не вернулось бы. Чат
    // создаётся с именем по умолчанию, состав подтянется позже.
    return useChatStore
      .getState()
      .createGroupChat(DEFAULT_GROUP_NAME, groupId, []);
  }
  const name = info.name || DEFAULT_GROUP_NAME;
  if (!existing) {
    return useChatStore.getState().createGroupChat(name, groupId, info.members);
  }
  if (
    existing.name !== name ||
    !sameMembers(existing.participants, info.members)
  ) {
    await useChatStore
      .getState()
      .updateGroupChat(existing.id, name, info.members);
  }
  return findGroupChat(groupId) ?? existing;
};
