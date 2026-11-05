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
  type PickedMedia,
} from '../src/services/MediaService';

const fs = FileSystem as unknown as {
  files: Map<string, { size: number; base64: string }>;
};

const video: PickedMedia = {
  uri: 'file:///picker/clip.mov',
  name: 'clip.mov',
  mime: 'video/quicktime',
  size: 12 * 1024 * 1024,
  kind: 'video',
};
const photo: PickedMedia = {
  uri: 'file:///picker/a.png',
  name: 'a.png',
  mime: 'image/png',
  size: 5 * 1024 * 1024,
  kind: 'image',
};

beforeEach(() => {
  fs.files.clear();
  (ImageCompressor.compress as jest.Mock).mockClear();
  (VideoCompressor.compress as jest.Mock).mockClear();
});

const LIMIT = 700 * 1024;

const compressedTo = (size: number) => async () => {
  const uri = `file:///data/cache/out-${size}.mp4`;
  fs.files.set(uri, { size, base64: '' });
  return uri;
};

describe('compressForSending', () => {
  it('shrinks a video to 480p at 300 kbps', async () => {
    const result = await compressForSending(video, LIMIT);

    expect(VideoCompressor.compress).toHaveBeenCalledTimes(1);
    expect(VideoCompressor.compress).toHaveBeenCalledWith(
      video.uri,
      expect.objectContaining({
        compressionMethod: 'manual',
        maxSize: 854,
        bitrate: 300_000,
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

  it('tries a lower bitrate when the video slightly misses the limit', async () => {
    (VideoCompressor.compress as jest.Mock)
      .mockImplementationOnce(compressedTo(LIMIT + 100_000))
      .mockImplementationOnce(compressedTo(LIMIT - 100_000));

    const result = await compressForSending(video, LIMIT);

    expect(
      (VideoCompressor.compress as jest.Mock).mock.calls.map(
        call => call[1].bitrate,
      ),
    ).toEqual([300_000, 180_000]);
    expect(result?.size).toBe(LIMIT - 100_000);
    // Первая попытка не остаётся в кэше.
    expect(fs.files.has(`file:///data/cache/out-${LIMIT + 100_000}.mp4`)).toBe(
      false,
    );
  });

  it('does not make you wait twice for a hopelessly long video', async () => {
    (VideoCompressor.compress as jest.Mock).mockImplementationOnce(
      compressedTo(LIMIT * 3),
    );

    const result = await compressForSending(video, LIMIT);

    expect(VideoCompressor.compress).toHaveBeenCalledTimes(1);
    expect(result?.size).toBe(LIMIT * 3);
  });

  it('recompresses a photo to JPEG', async () => {
    const result = await compressForSending(photo, LIMIT);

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

  it('uses the re-encoded file even if it is bigger: the source keeps its metadata', async () => {
    const small = { ...video, size: 500 };

    const result = await compressForSending(small, LIMIT);

    expect(result?.uri).toBe('file:///data/cache/compressed-video.mp4');
  });

  it('adds file:// to a bare path from the library', async () => {
    fs.files.set('file:///cache/out.mp4', { size: 10, base64: '' });
    (VideoCompressor.compress as jest.Mock).mockResolvedValueOnce(
      '/cache/out.mp4',
    );

    const result = await compressForSending(video, LIMIT);

    expect(result?.uri).toBe('file:///cache/out.mp4');
  });

  it('copies a content:// file first and removes the copy', async () => {
    const shared = { ...photo, uri: 'content://docs/1' };

    await compressForSending(shared, LIMIT);

    const [source] = (ImageCompressor.compress as jest.Mock).mock.calls[0];
    expect(source).toMatch(/^file:\/\/\/data\/cache\/source-/);
    expect(fs.files.has(source)).toBe(false);
  });

  it('leaves a document alone', async () => {
    const document = {
      ...photo,
      kind: 'file' as const,
      mime: 'application/pdf',
    };

    expect(await compressForSending(document, LIMIT)).toBe(document);
    expect(ImageCompressor.compress).not.toHaveBeenCalled();
  });

  it('leaves an animated GIF alone', async () => {
    const gif = { ...photo, mime: 'image/gif', name: 'a.gif' };

    expect(await compressForSending(gif, LIMIT)).toBe(gif);
    expect(ImageCompressor.compress).not.toHaveBeenCalled();
  });

  it('refuses instead of falling back to the source when compression fails', async () => {
    (VideoCompressor.compress as jest.Mock).mockRejectedValueOnce(
      new Error('codec'),
    );

    expect(await compressForSending(video, LIMIT)).toBeNull();
  });

  it.each([
    ['the same URI', 'file:///picker/a.png'],
    ['the same path in another form', '/picker/a.png'],
  ])(
    'refuses and keeps the source when the library returns %s',
    async (_case, output) => {
      fs.files.set(photo.uri, { size: photo.size, base64: '' });
      (ImageCompressor.compress as jest.Mock).mockResolvedValueOnce(output);

      expect(await compressForSending(photo, LIMIT)).toBeNull();
      expect(fs.files.has(photo.uri)).toBe(true);
    },
  );

  it('refuses an empty result', async () => {
    fs.files.set('file:///cache/empty.mp4', { size: 0, base64: '' });
    (VideoCompressor.compress as jest.Mock).mockResolvedValueOnce(
      'file:///cache/empty.mp4',
    );

    expect(await compressForSending(video, LIMIT)).toBeNull();
  });
});

describe('the compressor patch', () => {
  const patch = readFileSync(
    join(__dirname, '../patches/react-native-compressor+1.19.4.patch'),
    'utf8',
  );

  it('keeps the encoder to the bitrate: VBR overshoots on MediaTek', () => {
    expect(patch).toContain(
      '+          MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR',
    );
  });

  it.each([
    [
      'photos on Android',
      '-                copyExifInfo(imagePath!!, outputUri)',
    ],
    ['the source fallback', '-          return slashifyFilePath(imagePath)'],
    [
      'video location on Android',
      '-      LocationExtractor.extract(context, srcUri)',
    ],
    ['photos on iOS', '-            data = copyExifInfo('],
    ['video metadata on iOS', '-        exporter.metadata = preservedMetadata'],
  ])('removes metadata copying: %s', (_case, line) => {
    expect(patch).toContain(line);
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
