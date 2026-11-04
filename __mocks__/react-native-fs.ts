// Замена react-native-fs (нативный модуль): файлы в памяти, `files` можно
// читать в тестах.
export const files = new Map<string, string>();

export const CachesDirectoryPath = '/data/cache';
export const DocumentDirectoryPath = '/data/documents';

export const writeFile = jest.fn(
  async (path: string, contents: string, _encoding?: string) => {
    files.set(path, contents);
  },
);
export const readFile = jest.fn(async (path: string) => {
  const contents = files.get(path);
  if (contents === undefined) {
    throw new Error('ENOENT');
  }
  return contents;
});
export const exists = jest.fn(async (path: string) => files.has(path));
export const unlink = jest.fn(async (path: string) => {
  if (!files.delete(path)) {
    throw new Error('ENOENT');
  }
});

export default {
  CachesDirectoryPath,
  DocumentDirectoryPath,
  writeFile,
  readFile,
  exists,
  unlink,
};
