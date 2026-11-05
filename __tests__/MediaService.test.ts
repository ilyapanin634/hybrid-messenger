import { launchImageLibrary } from 'react-native-image-picker';
import { pick } from '@react-native-documents/picker';
import * as FileSystem from 'expo-file-system/legacy';
import {
  deleteMedia,
  formatFileSize,
  kindFromMime,
  persistMedia,
  pickMedia,
  clearAllMedia,
  readBase64,
  saveBase64,
  safeFileName,
} from '../src/services/MediaService';
import { previewText } from '../src/store/messagePreview';

const fsFiles = (FileSystem as unknown as { files: Map<string, unknown> })
  .files;
const gallery = launchImageLibrary as jest.Mock;
const documentPick = pick as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  fsFiles.clear();
});

describe('formatFileSize', () => {
  it.each([
    [0, '0 B'],
    [999, '999 B'],
    [1024, '1.0 KB'],
    [3500, '3.4 KB'],
    [150 * 1024, '150 KB'],
    [1.5 * 1024 * 1024, '1.5 MB'],
    [3 * 1024 * 1024 * 1024, '3.0 GB'],
  ])('%d bytes -> %s', (bytes, label) => {
    expect(formatFileSize(bytes)).toBe(label);
  });
});

describe('kindFromMime', () => {
  it.each([
    ['image/png', 'image'],
    ['video/mp4', 'video'],
    ['audio/mp4', 'audio'],
    ['application/pdf', 'file'],
    ['', 'file'],
  ])('%s -> %s', (mime, kind) => {
    expect(kindFromMime(mime)).toBe(kind);
  });
});

describe('safeFileName', () => {
  it('drops directories, leading dots and odd characters', () => {
    expect(safeFileName('../../etc/passwd')).toBe('passwd');
    expect(safeFileName('..\\..\\secret.txt')).toBe('secret.txt');
    expect(safeFileName('.hidden')).toBe('hidden');
    expect(safeFileName('a<b>:c?.png')).toBe('a_b_c_.png');
  });

  it('keeps names short and never empty', () => {
    expect(safeFileName('x'.repeat(300) + '.pdf').length).toBeLessThanOrEqual(
      80,
    );
    expect(safeFileName('')).toBe('file');
    expect(safeFileName('///')).toBe('file');
  });
});

describe('previewText', () => {
  it('prefers the caption, then a label for the media', () => {
    expect(previewText({ text: 'hi', mediaKind: 'image' })).toBe('hi');
    expect(previewText({ text: '', mediaKind: 'image' })).toBe('Фото');
    expect(previewText({ text: '', mediaKind: 'video' })).toBe('Видео');
    expect(
      previewText({ text: '', mediaKind: 'file', mediaName: 'a.pdf' }),
    ).toBe('a.pdf');
    expect(previewText({ text: '', mediaKind: 'audio' })).toBe(
      'Голосовое сообщение',
    );
    expect(previewText({ text: '' })).toBe('');
  });
});

describe('pickMedia', () => {
  it('picks a photo scaled down, with its details', async () => {
    gallery.mockResolvedValue({
      assets: [
        {
          uri: 'file:///cache/img.jpg',
          fileName: 'img.jpg',
          type: 'image/jpeg',
          fileSize: 54321,
        },
      ],
    });

    const media = await pickMedia('photo');

    expect(gallery).toHaveBeenCalledWith(
      expect.objectContaining({
        mediaType: 'photo',
        selectionLimit: 1,
        maxWidth: 1600,
        maxHeight: 1600,
      }),
    );
    expect(media).toEqual({
      compressible: true,
      uri: 'file:///cache/img.jpg',
      name: 'img.jpg',
      mime: 'image/jpeg',
      size: 54321,
      kind: 'image',
    });
  });

  it('picks a video without scaling options', async () => {
    gallery.mockResolvedValue({
      assets: [{ uri: 'file:///cache/v.mp4', type: 'video/mp4', fileSize: 9 }],
    });

    const media = await pickMedia('video');

    expect(gallery.mock.calls[0][0]).not.toHaveProperty('maxWidth');
    expect(media).toMatchObject({
      kind: 'video',
      mime: 'video/mp4',
      name: 'video.mp4',
    });
  });

  it('returns null when the user cancels', async () => {
    gallery.mockResolvedValue({ didCancel: true });
    expect(await pickMedia('photo')).toBeNull();

    documentPick.mockRejectedValue({ code: 'OPERATION_CANCELED' });
    expect(await pickMedia('file')).toBeNull();
  });

  it('throws picker errors', async () => {
    gallery.mockResolvedValue({ errorCode: 'others', errorMessage: 'boom' });
    await expect(pickMedia('photo')).rejects.toThrow('boom');

    documentPick.mockRejectedValue(new Error('nope'));
    await expect(pickMedia('file')).rejects.toThrow('nope');
  });

  it('picks any file and reads its size when the picker has none', async () => {
    fsFiles.set('file:///docs/a.pdf', { size: 2048, base64: '' });
    documentPick.mockResolvedValue([
      {
        uri: 'file:///docs/a.pdf',
        name: 'a.pdf',
        type: 'application/pdf',
        size: null,
      },
    ]);

    expect(await pickMedia('file')).toEqual({
      uri: 'file:///docs/a.pdf',
      name: 'a.pdf',
      mime: 'application/pdf',
      size: 2048,
      kind: 'file',
    });
  });
});

describe('stored files', () => {
  const picked = {
    uri: 'file:///cache/img.jpg',
    name: '../evil/img.jpg',
    mime: 'image/jpeg',
    size: 10,
    kind: 'image' as const,
  };

  it('copies a picked file into the app media folder', async () => {
    fsFiles.set(picked.uri, { size: 777, base64: 'AAAA' });

    const stored = await persistMedia(picked);

    expect(FileSystem.makeDirectoryAsync).toHaveBeenCalled();
    expect(stored.uri).toMatch(
      /^file:\/\/\/data\/documents\/media\/\d+-[a-z0-9]+-img\.jpg$/,
    );
    expect(stored.size).toBe(777);
    expect(fsFiles.has(stored.uri)).toBe(true);
    expect(await readBase64(stored.uri)).toBe('AAAA');
  });

  it('deletes only files inside the media folder', async () => {
    fsFiles.set('file:///data/documents/media/a.png', {});
    fsFiles.set('file:///data/documents/other.db', {});

    await deleteMedia('file:///data/documents/media/a.png');
    await deleteMedia('file:///data/documents/other.db');

    expect(fsFiles.has('file:///data/documents/media/a.png')).toBe(false);
    expect(fsFiles.has('file:///data/documents/other.db')).toBe(true);
  });
});

describe('received files', () => {
  it('saves base64 data under a sanitised name inside the media folder', async () => {
    const uri = await saveBase64('../../x/evil.sh', 'QUJD');

    expect(uri).toMatch(
      /^file:\/\/\/data\/documents\/media\/\d+-[a-z0-9]+-evil\.sh$/,
    );
    expect(FileSystem.writeAsStringAsync).toHaveBeenCalledWith(uri, 'QUJD', {
      encoding: 'base64',
    });
    expect(await readBase64(uri)).toBe('QUJD');
  });

  it('removes every stored file at once', async () => {
    const uri = await saveBase64('a.txt', 'QUJD');

    await clearAllMedia();

    expect(fsFiles.has(uri)).toBe(false);
    expect(FileSystem.deleteAsync).toHaveBeenCalledWith(
      'file:///data/documents/media/',
      { idempotent: true },
    );
  });
});
