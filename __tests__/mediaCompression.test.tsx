// Сжатие фото и видео перед отправкой, полифилл Buffer.
import { readFileSync } from 'fs';
import { join } from 'path';
import * as FileSystem from 'expo-file-system/legacy';
import {
  Image as ImageCompressor,
  Video as VideoCompressor,
} from 'react-native-compressor';
import {
  compressForSending,
  discardCompressed,
  pickMedia,
  type PickedMedia,
} from '../src/services/MediaService';
import { launchImageLibrary } from 'react-native-image-picker';

const fs = FileSystem as unknown as {
  files: Map<string, { size: number; base64: string }>;
};

const video: PickedMedia = {
  uri: 'file:///picker/clip.mov',
  name: 'clip.mov',
  mime: 'video/quicktime',
  size: 12 * 1024 * 1024,
  kind: 'video',
  compressible: true,
};
const photo: PickedMedia = {
  uri: 'file:///picker/a.png',
  name: 'a.png',
  mime: 'image/png',
  size: 5 * 1024 * 1024,
  kind: 'image',
  compressible: true,
};

beforeEach(() => {
  fs.files.clear();
  (ImageCompressor.compress as jest.Mock).mockClear();
  (VideoCompressor.compress as jest.Mock).mockClear();
});

describe('compressForSending', () => {
  it('shrinks a video to 720p at about 1.5 Mbps', async () => {
    const result = await compressForSending(video);

    expect(VideoCompressor.compress).toHaveBeenCalledWith(
      video.uri,
      expect.objectContaining({
        compressionMethod: 'manual',
        maxSize: 1280,
        bitrate: 1_500_000,
      }),
    );
    expect(result).toMatchObject({
      uri: 'file:///data/cache/compressed-video.mp4',
      size: 1000,
      mime: 'video/mp4',
      name: 'clip.mp4',
      kind: 'video',
    });
  });

  it('recompresses a photo to JPEG', async () => {
    const result = await compressForSending(photo);

    expect(ImageCompressor.compress).toHaveBeenCalledWith(
      photo.uri,
      expect.objectContaining({
        compressionMethod: 'manual',
        maxWidth: 1280,
        maxHeight: 1280,
        quality: 0.75,
        output: 'jpg',
      }),
    );
    expect(result).toMatchObject({ mime: 'image/jpeg', name: 'a.jpg' });
  });

  it('adds file:// to a bare path from the library', async () => {
    fs.files.set('file:///cache/out.mp4', { size: 10, base64: '' });
    (VideoCompressor.compress as jest.Mock).mockResolvedValueOnce(
      '/cache/out.mp4',
    );

    const result = await compressForSending(video);

    expect(result.uri).toBe('file:///cache/out.mp4');
  });

  it('leaves a document alone even if it is a video', async () => {
    const document = { ...video, compressible: undefined };

    expect(await compressForSending(document)).toBe(document);
    expect(VideoCompressor.compress).not.toHaveBeenCalled();
  });

  it('leaves an animated GIF alone', async () => {
    const gif = { ...photo, mime: 'image/gif', name: 'a.gif' };

    expect(await compressForSending(gif)).toBe(gif);
    expect(ImageCompressor.compress).not.toHaveBeenCalled();
  });

  it('keeps the original when compression fails', async () => {
    (VideoCompressor.compress as jest.Mock).mockRejectedValueOnce(
      new Error('codec'),
    );

    expect(await compressForSending(video)).toBe(video);
  });

  it('keeps the original when the result is not smaller, and removes the copy', async () => {
    const small = { ...video, size: 500 };

    expect(await compressForSending(small)).toBe(small);
    expect(fs.files.size).toBe(0);
  });

  it.each([
    ['the same URI', 'file:///picker/a.png'],
    ['the same path in another form', '/picker/a.png'],
  ])(
    'never deletes the source when the library returns %s',
    async (_case, output) => {
      fs.files.set(photo.uri, { size: photo.size, base64: '' });
      (ImageCompressor.compress as jest.Mock).mockResolvedValueOnce(output);

      expect(await compressForSending(photo)).toBe(photo);
      expect(fs.files.has(photo.uri)).toBe(true);
    },
  );

  it('keeps the original when the result is empty', async () => {
    fs.files.set('file:///cache/empty.mp4', { size: 0, base64: '' });
    (VideoCompressor.compress as jest.Mock).mockResolvedValueOnce(
      'file:///cache/empty.mp4',
    );

    expect(await compressForSending(video)).toBe(video);
  });
});

describe('discardCompressed', () => {
  it('removes the temporary copy and never throws', async () => {
    fs.files.set('file:///cache/x.mp4', { size: 1, base64: '' });
    await discardCompressed({ ...video, uri: 'file:///cache/x.mp4' });
    expect(fs.files.size).toBe(0);

    (FileSystem.deleteAsync as jest.Mock).mockRejectedValueOnce(new Error('x'));
    await expect(discardCompressed(video)).resolves.toBeUndefined();
  });
});

describe('what can be compressed', () => {
  it('marks photos and videos from the gallery', async () => {
    (launchImageLibrary as jest.Mock).mockResolvedValueOnce({
      assets: [{ uri: 'file:///v.mp4', fileName: 'v.mp4', fileSize: 10 }],
    });

    expect((await pickMedia('video'))?.compressible).toBe(true);
  });
});

describe('Buffer polyfill', () => {
  it('provides the global the XMTP SDK needs', () => {
    const scope = globalThis as unknown as { Buffer?: unknown };
    const saved = scope.Buffer;
    delete scope.Buffer;

    jest.isolateModules(() => {
      require('../src/polyfills');
    });

    expect(typeof (scope.Buffer as typeof Buffer).from).toBe('function');
    scope.Buffer = saved;
  });

  it('loads before anything else in index.js', () => {
    const source = readFileSync(join(__dirname, '../index.js'), 'utf8');
    const firstImport = source.match(/^import .*$/m)?.[0];

    expect(firstImport).toBe("import './src/polyfills';");
  });
});
