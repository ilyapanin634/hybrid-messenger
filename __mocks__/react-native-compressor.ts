// Замена react-native-compressor (нативные кодеки). По умолчанию «сжатый»
// файл появляется в кэше и занимает 1000 байт; тесты меняют это через
// mockImplementationOnce.
import * as FileSystem from 'expo-file-system/legacy';

const fs = FileSystem as unknown as {
  files: Map<string, { size: number; base64: string }>;
};

const output = async (name: string) => {
  const uri = `file:///data/cache/compressed-${name}`;
  fs.files.set(uri, { size: 1000, base64: '' });
  return uri;
};

export const Image = {
  compress: jest.fn(async (_uri: string, _options?: unknown) =>
    output('photo.jpg'),
  ),
};

export const Video = {
  compress: jest.fn(async (_uri: string, _options?: unknown) =>
    output('video.mp4'),
  ),
};
