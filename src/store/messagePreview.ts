import type { Message } from './useChatStore';

/** What the chat list shows for a message: its text, or a label for media. */
export const previewText = (
  message: Pick<Message, 'text' | 'mediaKind' | 'mediaName'>,
): string => {
  if (message.text) {
    return message.text;
  }
  switch (message.mediaKind) {
    case 'image':
      return 'Фото';
    case 'video':
      return 'Видео';
    case 'audio':
      return 'Голосовое сообщение';
    case 'file':
      return message.mediaName || 'Файл';
    default:
      return '';
  }
};
