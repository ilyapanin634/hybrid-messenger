// Замена expo-file-system/legacy (нативный модуль), всё хранится в памяти.
export const documentDirectory = 'file:///data/documents/';
export const cacheDirectory = 'file:///data/cache/';

export const files = new Map<string, { size: number; base64: string }>();

export const makeDirectoryAsync = jest.fn(async () => {});
export const copyAsync = jest.fn(
  async ({ from, to }: { from: string; to: string }) => {
    files.set(to, files.get(from) ?? { size: 0, base64: '' });
  },
);
export const getInfoAsync = jest.fn(async (uri: string) => {
  const file = files.get(uri);
  return file
    ? { exists: true, size: file.size, uri, isDirectory: false }
    : { exists: false, uri, isDirectory: false };
});
export const readAsStringAsync = jest.fn(
  async (uri: string) => files.get(uri)?.base64 ?? '',
);
export const deleteAsync = jest.fn(async (uri: string) => {
  files.delete(uri);
  // Удаление папки удаляет и всё, что в ней лежит.
  for (const key of [...files.keys()]) {
    if (uri.endsWith('/') && key.startsWith(uri)) {
      files.delete(key);
    }
  }
});
export const writeAsStringAsync = jest.fn(
  async (uri: string, base64: string) => {
    files.set(uri, { size: Math.floor((base64.length * 3) / 4), base64 });
  },
);
