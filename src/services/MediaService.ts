import { launchImageLibrary } from 'react-native-image-picker';
import {
  errorCodes,
  isErrorWithCode,
  pick,
  types,
} from '@react-native-documents/picker';
import * as FileSystem from 'expo-file-system/legacy';
import type { MediaKind } from '../store/useChatStore';

export type MediaSource = 'photo' | 'video' | 'file';

export type PickedMedia = {
  // file:// path. Right after picking it may be a temporary copy; call
  // persistMedia() before storing it on a message.
  uri: string;
  name: string;
  mime: string;
  // Size in bytes.
  size: number;
  kind: MediaKind;
};

// Photos are scaled down when picked: XMTP carries small attachments inline.
const PHOTO_MAX_SIDE = 1600;
const PHOTO_QUALITY = 0.8;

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

// File names come from other apps: keep only a plain, short, visible name.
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

/** Opens the system picker. Resolves to null when the user cancels. */
export const pickMedia = (source: MediaSource): Promise<PickedMedia | null> =>
  source === 'file' ? pickDocument() : pickFromGallery(source);

export const ensureMediaDir = (): Promise<void> =>
  FileSystem.makeDirectoryAsync(MEDIA_DIR, { intermediates: true });

/**
 * Copies a picked file into the app's own storage, so the chat can still show
 * it after the picker's temporary copy is gone.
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

/** Stores bytes received from a peer (base64) as a file in the media folder. */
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

/** Removes every stored attachment (used when signing out). */
export const clearAllMedia = (): Promise<void> =>
  FileSystem.deleteAsync(MEDIA_DIR, { idempotent: true });

export const readBase64 = (uri: string): Promise<string> =>
  FileSystem.readAsStringAsync(uri, { encoding: 'base64' });

/** Removes a stored attachment. Only touches files inside the media folder. */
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
