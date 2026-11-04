// AsyncStorage в памяти на globalThis, чтобы переживать jest.resetModules().
const holder = globalThis as { __asyncStorage?: Map<string, string> };
const store = (holder.__asyncStorage ??= new Map<string, string>());

export const __resetStore = () => store.clear();

const AsyncStorage = {
  getItem: jest.fn(async (key: string) => store.get(key) ?? null),
  setItem: jest.fn(async (key: string, value: string) => {
    store.set(key, value);
  }),
  removeItem: jest.fn(async (key: string) => {
    store.delete(key);
  }),
};

export default AsyncStorage;
