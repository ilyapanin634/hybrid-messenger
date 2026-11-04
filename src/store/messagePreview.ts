import type { Message } from './useChatStore';
import { parseLocation } from '../services/LocationService';

export const LOCATION_PREVIEW = '📍 Геолокация';

/** Что показывает список чатов: текст сообщения или подпись для медиа. */
export const previewText = (
  message: Pick<Message, 'text' | 'mediaKind' | 'mediaName'>,
): string => {
  if (message.text) {
    // Геолокация — это маркер в тексте; в списке вместо него подпись.
    return !message.mediaKind && parseLocation(message.text)
      ? LOCATION_PREVIEW
      : message.text;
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
