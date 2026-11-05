import { launchImageLibrary } from 'react-native-image-picker';
import {
  errorCodes,
  isErrorWithCode,
  pick,
  types,
} from '@react-native-documents/picker';
import * as FileSystem from 'expo-file-system/legacy';
import {
  Image as ImageCompressor,
  Video as VideoCompressor,
} from 'react-native-compressor';
import type { MediaKind } from '../store/useChatStore';

export type MediaSource = 'photo' | 'video' | 'file';

export type PickedMedia = {
  // Путь file://. Сразу после выбора это может быть временная копия:
  // прежде чем привязывать к сообщению, вызовите persistMedia().
  uri: string;
  name: string;
  mime: string;
  // Байты.
  size: number;
  kind: MediaKind;
  // Фото и видео из галереи можно пережать. Документ — нет: «Файл» человек
  // выбирает, когда нужен именно этот файл без изменений.
  compressible?: boolean;
};

// Фото уменьшаются ещё при выборе: XMTP передаёт небольшие вложения прямо в сообщении.
const PHOTO_MAX_SIDE = 1600;
const PHOTO_QUALITY = 0.8;

// Сжатие перед отправкой. Работает только на телефоне, файл никуда не уходит.
// 720p при 1.5 Мбит/с: пять секунд видео — около 1 МБ.
const VIDEO_MAX_SIDE = 1280;
const VIDEO_BITRATE = 1_500_000;
const SEND_PHOTO_MAX_SIDE = 1280;
const SEND_PHOTO_QUALITY = 0.75;

export const MEDIA_DIR = `${FileSystem.documentDirectory ?? ''}media/`;

export const kindFromMime = (mime: string): MediaKind => {
  if (mime.startsWith('image/')) {
    return 'image';
  }
  if (mime.startsWith('video/')) {
    return 'video';
  }
  if (mime.startsWith('audio/')) {
    return 'audio';
  }
  return 'file';
};

// Имена файлов приходят из чужих приложений: оставляем только простое,
// короткое и видимое имя.
export const safeFileName = (name: string): string => {
  const cleaned = name
    .split(/[\\/]/)
    .pop()!
    .replace(/[^\w.\- ]+/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(-80);
  return cleaned || 'file';
};

export const sizeOf = async (uri: string): Promise<number> => {
  const info = await FileSystem.getInfoAsync(uri);
  return info.exists ? info.size : 0;
};

/** Есть ли файл на диске. Нужно, чтобы отличить удалённый файл от битого. */
export const fileExists = async (uri: string): Promise<boolean> =>
  (await FileSystem.getInfoAsync(uri)).exists;

const pickFromGallery = async (
  mediaType: 'photo' | 'video',
): Promise<PickedMedia | null> => {
  const response = await launchImageLibrary({
    mediaType,
    selectionLimit: 1,
    ...(mediaType === 'photo'
      ? {
          maxWidth: PHOTO_MAX_SIDE,
          maxHeight: PHOTO_MAX_SIDE,
          quality: PHOTO_QUALITY,
        }
      : {}),
  });
  if (response.didCancel) {
    return null;
  }
  if (response.errorCode) {
    throw new Error(response.errorMessage ?? response.errorCode);
  }
  const asset = response.assets?.[0];
  if (!asset?.uri) {
    return null;
  }
  const mime =
    asset.type || (mediaType === 'photo' ? 'image/jpeg' : 'video/mp4');
  return {
    uri: asset.uri,
    name: safeFileName(
      asset.fileName ?? (mediaType === 'photo' ? 'photo.jpg' : 'video.mp4'),
    ),
    mime,
    size: asset.fileSize ?? (await sizeOf(asset.uri)),
    kind: mediaType === 'photo' ? 'image' : 'video',
    compressible: true,
  };
};

const pickDocument = async (): Promise<PickedMedia | null> => {
  try {
    const [file] = await pick({
      type: [types.allFiles],
      allowMultiSelection: false,
    });
    const mime = file.type || 'application/octet-stream';
    return {
      uri: file.uri,
      name: safeFileName(file.name ?? 'file'),
      mime,
      size: file.size ?? (await sizeOf(file.uri)),
      kind: kindFromMime(mime),
    };
  } catch (error) {
    if (
      isErrorWithCode(error) &&
      error.code === errorCodes.OPERATION_CANCELED
    ) {
      return null;
    }
    throw error;
  }
};

/** Открывает системный выбор файла. null, если пользователь отменил. */
export const pickMedia = (source: MediaSource): Promise<PickedMedia | null> =>
  source === 'file' ? pickDocument() : pickFromGallery(source);

const withExtension = (name: string, extension: string) =>
  `${name.replace(/\.[^.]*$/, '')}.${extension}`;

/** Удаляет временную копию после сжатия. Никогда не бросает исключений. */
export const discardCompressed = async (media: PickedMedia): Promise<void> => {
  await FileSystem.deleteAsync(media.uri, { idempotent: true }).catch(() => {});
};

const samePath = (a: string, b: string) =>
  a.replace(/^file:\/+/, '/') === b.replace(/^file:\/+/, '/');

const compressFile = (media: PickedMedia): Promise<string> =>
  media.kind === 'video'
    ? VideoCompressor.compress(media.uri, {
        compressionMethod: 'manual',
        maxSize: VIDEO_MAX_SIDE,
        bitrate: VIDEO_BITRATE,
      })
    : ImageCompressor.compress(media.uri, {
        compressionMethod: 'manual',
        maxWidth: SEND_PHOTO_MAX_SIDE,
        maxHeight: SEND_PHOTO_MAX_SIDE,
        quality: SEND_PHOTO_QUALITY,
        output: 'jpg',
      });

/**
 * Пережимает фото или видео из галереи перед отправкой. Любая неудача не
 * мешает отправке: остаётся исходный файл, а лимиты размера проверяются уже
 * после этого шага. GIF не трогаем: JPEG убил бы анимацию.
 */
export const compressForSending = async (
  media: PickedMedia,
): Promise<PickedMedia> => {
  if (!media.compressible || media.mime === 'image/gif') {
    return media;
  }
  try {
    const output = await compressFile(media);
    const uri = output.startsWith('file://') ? output : `file://${output}`;
    // Если сжать не вышло, библиотека возвращает путь исходника: это не копия,
    // удалять её нельзя, иначе отправлять будет нечего.
    if (samePath(uri, media.uri)) {
      return media;
    }
    const size = await sizeOf(uri);
    if (size <= 0 || size >= media.size) {
      // Уже достаточно маленький файл сжатие могло только увеличить.
      await discardCompressed({ ...media, uri });
      return media;
    }
    const isVideo = media.kind === 'video';
    return {
      ...media,
      uri,
      size,
      mime: isVideo ? 'video/mp4' : 'image/jpeg',
      name: withExtension(media.name, isVideo ? 'mp4' : 'jpg'),
    };
  } catch {
    // Без текста ошибки: в нём может оказаться путь к файлу.
    console.warn('Media compression failed; sending the original');
    return media;
  }
};

export const ensureMediaDir = (): Promise<void> =>
  FileSystem.makeDirectoryAsync(MEDIA_DIR, { intermediates: true });

/**
 * Копирует выбранный файл в хранилище приложения, чтобы чат мог показывать
 * его и после того, как временная копия от picker'а исчезнет.
 */
export const persistMedia = async (
  media: PickedMedia,
): Promise<PickedMedia> => {
  await FileSystem.makeDirectoryAsync(MEDIA_DIR, { intermediates: true });
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const to = `${MEDIA_DIR}${id}-${safeFileName(media.name)}`;
  await FileSystem.copyAsync({ from: media.uri, to });
  return { ...media, uri: to, size: (await sizeOf(to)) || media.size };
};

/** Сохраняет полученные от собеседника байты (base64) файлом в папке медиа. */
export const saveBase64 = async (
  name: string,
  base64: string,
): Promise<string> => {
  await FileSystem.makeDirectoryAsync(MEDIA_DIR, { intermediates: true });
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const to = `${MEDIA_DIR}${id}-${safeFileName(name)}`;
  await FileSystem.writeAsStringAsync(to, base64, { encoding: 'base64' });
  return to;
};

/** Удаляет все сохранённые вложения (при выходе из аккаунта). */
export const clearAllMedia = (): Promise<void> =>
  FileSystem.deleteAsync(MEDIA_DIR, { idempotent: true });

export const readBase64 = (uri: string): Promise<string> =>
  FileSystem.readAsStringAsync(uri, { encoding: 'base64' });

/** Трогает только файлы внутри папки медиа. */
export const deleteMedia = async (uri: string): Promise<void> => {
  if (!uri.startsWith(MEDIA_DIR)) {
    return;
  }
  await FileSystem.deleteAsync(uri, { idempotent: true });
};

/** "12 B", "3.4 KB", "1.2 MB". */
export const formatFileSize = (bytes: number): string => {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
};
