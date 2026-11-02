// In-memory stand-in for the native Keychain/Keystore, keyed by service. The
// store lives on globalThis so it survives jest.resetModules(), like the real
// Keychain survives an app restart.
type Entry = { username: string; password: string };
const globalStore = globalThis as { __keychainStore?: Map<string, Entry> };
const store = (globalStore.__keychainStore ??= new Map<string, Entry>());

export const ACCESSIBLE = {
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'AccessibleWhenUnlockedThisDeviceOnly',
};

export const STORAGE_TYPE = {
  AES_GCM_NO_AUTH: 'KeystoreAESGCM_NoAuth',
};

const serviceOf = (options?: { service?: string }) =>
  options?.service ?? 'default';

export const setGenericPassword = jest.fn(
  async (
    username: string,
    password: string,
    options?: { service?: string },
  ) => {
    const service = serviceOf(options);
    store.set(service, { username, password });
    return { service, storage: STORAGE_TYPE.AES_GCM_NO_AUTH };
  },
);

export const getGenericPassword = jest.fn(
  async (options?: { service?: string }) => {
    const service = serviceOf(options);
    const entry = store.get(service);
    return entry
      ? { ...entry, service, storage: STORAGE_TYPE.AES_GCM_NO_AUTH }
      : false;
  },
);

export const resetGenericPassword = jest.fn(
  async (options?: { service?: string }) => store.delete(serviceOf(options)),
);

export const __resetStore = () => store.clear();
