import RNFS from 'react-native-fs';
import Share from 'react-native-share';
import { DatabaseService } from './DatabaseService';
import type { Chat, Message } from '../store/useChatStore';

// ─── Экспорт истории в JSON. Как устроено и почему так ───────────────────
//
// Всё происходит на телефоне: читаем чаты и сообщения из SQLite, собираем
// один JSON-файл во временной папке кэша и открываем системное меню
// «Поделиться» (Android Sharesheet / iOS UIActivityViewController). Куда
// отправить файл — решает пользователь; приложение само никуда его не шлёт.
//
// Что попадает в файл: чаты (имя, адрес, группа и её участники, архив) и
// все их сообщения (текст, отправитель, время, статус, реакции, имя и тип
// вложения). Что НЕ попадает:
//   • ключи кошелька, seed-фраза, ключ базы XMTP — они живут только в
//     keychain, и экспорт к нему не обращается;
//   • содержимое вложений и пути к ним на телефоне (`mediaUrl`) — путь на
//     другом устройстве бессмыслен, а сами файлы раздули бы JSON;
//   • очередь ретрансляции Bluetooth и ключи собеседников mesh.
//
// Файл НЕ зашифрован — экран предупреждает об этом перед экспортом.
//
// Когда удаляется файл. Не сразу после закрытия меню «Поделиться»: на
// Android меню закрывается, как только выбрано приложение-получатель, а оно
// (почта, мессенджер) может прочитать файл позже — удалив его сразу, мы
// отправили бы пустое вложение. Поэтому копия в кэше живёт до следующего
// экспорта (он перезаписывает её) или до следующего запуска приложения
// (removeExportFile в startServices). Кэш недоступен другим приложениям,
// а система может очистить его и сама.
//
// Вся история собирается в памяти. Для переписки на десятки тысяч сообщений
// это несколько мегабайт — приемлемо для одноразовой операции.

export const EXPORT_FORMAT = 'hybrid-messenger-export';
export const EXPORT_VERSION = 1;
export const EXPORT_FILE_NAME = 'hybrid-messenger-export.json';

export type ExportedMessage = Omit<Message, 'mediaUrl' | 'chatId'>;
export type ExportedChat = Omit<Chat, 'unreadCount'> & {
  messages: ExportedMessage[];
};
export type HistoryExport = {
  format: typeof EXPORT_FORMAT;
  version: typeof EXPORT_VERSION;
  exportedAt: string;
  chats: ExportedChat[];
};

const exportMessage = ({
  mediaUrl: _path,
  chatId: _chat,
  ...rest
}: Message): ExportedMessage => rest;

// Счётчик непрочитанных — состояние этого телефона, а не переписки.
const exportChat = ({
  unreadCount: _unread,
  ...rest
}: Chat): Omit<Chat, 'unreadCount'> => rest;

/** Все чаты и их сообщения из SQLite (от старых к новым) в одном объекте. */
export const buildHistoryExport = async (
  now: number = Date.now(),
): Promise<HistoryExport> => {
  const chats = await DatabaseService.getAllChats();
  const exported: ExportedChat[] = [];
  // По одному чату: getMessagesForChat читает всю историю чата, и делать
  // это параллельно для всех чатов незачем — нагрузка на SQLite та же.
  for (const chat of chats) {
    const messages = await DatabaseService.getMessagesForChat(chat.id);
    exported.push({
      ...exportChat(chat),
      messages: messages.map(exportMessage),
    });
  }
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: new Date(now).toISOString(),
    chats: exported,
  };
};

export const exportFilePath = (): string =>
  `${RNFS.CachesDirectoryPath}/${EXPORT_FILE_NAME}`;

/** Удаляет файл прошлого экспорта, если он остался. Никогда не бросает. */
export const removeExportFile = async (): Promise<void> => {
  try {
    const path = exportFilePath();
    if (await RNFS.exists(path)) {
      await RNFS.unlink(path);
    }
  } catch {
    // Не страшно: следующий экспорт перезапишет файл.
  }
};

/**
 * Собирает JSON, кладёт его в кэш и открывает меню «Поделиться». Резолвится,
 * когда меню закрыто (отправил пользователь файл или отменил — неважно).
 * Ошибки сборки, записи и показа меню пробрасываются.
 */
export const exportHistory = async (): Promise<void> => {
  const data = await buildHistoryExport();
  const path = exportFilePath();
  await RNFS.writeFile(path, JSON.stringify(data, null, 2), 'utf8');
  await Share.open({
    url: `file://${path}`,
    type: 'application/json',
    filename: EXPORT_FILE_NAME,
    title: 'Экспорт истории Hybrid Messenger',
    // Отмена пользователем — не ошибка.
    failOnCancel: false,
  });
};
