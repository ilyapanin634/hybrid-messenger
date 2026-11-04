import * as Keychain from 'react-native-keychain';
import { HDNodeWallet, Wallet, type BaseWallet } from 'ethers';

// ─── Кошелёк устройства: что это и почему так ─────────────────────────────
//
// Личность пользователя = обычный Ethereum-кошелёк (секретный ключ secp256k1).
// Им подписываются: вход в XMTP (XMTP сам выводит из подписи свою личность),
// «hello» в Bluetooth-mesh (доказывает, чей это сеансовый ключ) и
// ретранслируемые сообщения. Своего сервера аккаунтов у нас нет, поэтому
// кошелёк — единственный «логин».
//
// Почему keychain, а не SQLite/AsyncStorage: это аппаратно защищённое
// хранилище ОС (iOS Keychain / Android Keystore). Ключ не попадает в бэкапы
// приложения и не читается другим приложением даже на рутованном телефоне
// без разблокировки.
//   • WHEN_UNLOCKED_THIS_DEVICE_ONLY — доступен только при разблокированном
//     экране и НИКОГДА не уезжает в iCloud/на другое устройство. Цена: при
//     сбросе или смене телефона ключ теряется, поэтому единственный бэкап —
//     seed-фраза (экран профиля).
//   • AES_GCM_NO_AUTH — шифрование ключом Keystore без запроса биометрии на
//     каждое чтение: ключ нужен фоново (сообщения приходят без участия
//     пользователя), а запрос отпечатка на каждое сообщение невозможен.
//
// Почему храним 12 слов, а не сам ключ: ключ выводится из фразы
// детерминированно (BIP-39/BIP-32), а фразу можно показать пользователю как
// резервную копию. Старые кошельки хранили «голый» 0x-ключ — они продолжают
// работать, но фразы у них нет (getSeedPhrase вернёт null).
//
// Почему кэш в памяти (cachedWallet): HDNodeWallet.fromPhrase — это
// PBKDF2-SHA512 на 2048 итераций в чистом JS, десятки-сотни миллисекунд на
// каждый вызов. loadWallet() зовут XMTP, mesh (на каждый relay-кадр) и
// подпись «hello». Ключ и так оказывается в памяти JS при каждом
// использовании, так что кэш не расширяет поверхность атаки, а сбрасывается
// при выходе из аккаунта (deleteWallet).

// The private key lives only in the platform secure storage (iOS Keychain /
// Android Keystore). Never log it, put it in an error message, or persist it
// anywhere else (SQLite, AsyncStorage, Zustand state).
//
// ethers reads `crypto.getRandomValues` when it loads, so
// `react-native-get-random-values` must be imported first (see index.js).

const KEYCHAIN_SERVICE = 'com.hybridmessenger.wallet';

const KEYCHAIN_OPTIONS: Keychain.SetOptions = {
  service: KEYCHAIN_SERVICE,
  // Never synced to iCloud or restored onto another device.
  accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  storage: Keychain.STORAGE_TYPE.AES_GCM_NO_AUTH,
};

// Either kind of wallet signs the same way.
export type DeviceWallet = BaseWallet;

let loadingWallet: Promise<DeviceWallet> | null = null;
// См. «Почему кэш в памяти» выше. Сбрасывается в deleteWallet().
let cachedWallet: DeviceWallet | null = null;

// The secret is stored as a 12-word recovery phrase (new wallets) or as a bare
// private key (wallets made before the phrase was kept, which have no phrase).
const PRIVATE_KEY_FORMAT = /^0x[0-9a-fA-F]{64}$/;

const readSecret = async (): Promise<string | null> => {
  const credentials = await Keychain.getGenericPassword({
    service: KEYCHAIN_SERVICE,
  });
  return credentials ? credentials.password : null;
};

const walletFromSecret = (secret: string): DeviceWallet => {
  try {
    return PRIVATE_KEY_FORMAT.test(secret)
      ? new Wallet(secret)
      : HDNodeWallet.fromPhrase(secret);
  } catch {
    // Never include the secret in the message.
    throw new Error('Stored wallet key is invalid');
  }
};

const readStoredWallet = async (): Promise<DeviceWallet | null> => {
  const secret = await readSecret();
  return secret ? walletFromSecret(secret) : null;
};

const createAndStoreWallet = async (): Promise<DeviceWallet> => {
  if (await readStoredWallet()) {
    // Перезапись молча уничтожила бы личность пользователя (и доступ ко всем
    // его XMTP-перепискам), поэтому только явная ошибка.
    // Overwriting would silently destroy the user's identity.
    throw new Error('A wallet already exists on this device');
  }

  const wallet = HDNodeWallet.createRandom();
  const stored = await Keychain.setGenericPassword(
    wallet.address,
    wallet.mnemonic!.phrase,
    KEYCHAIN_OPTIONS,
  );
  if (!stored) {
    throw new Error('Failed to save wallet to secure storage');
  }

  return wallet;
};

/**
 * Generates a new random wallet, saves its private key to secure storage and
 * returns its address. Throws if a wallet is already stored.
 */
export const createNewWallet = async (): Promise<string> => {
  const wallet = await createAndStoreWallet();
  return wallet.address;
};

/**
 * Returns the wallet stored on this device, creating one on first launch.
 * Concurrent calls share one request, so only one wallet is ever created.
 */
export const loadWallet = (): Promise<DeviceWallet> => {
  if (cachedWallet) {
    return Promise.resolve(cachedWallet);
  }
  // Общий промис для одновременных вызовов: при первом запуске XMTP и mesh
  // стартуют параллельно, и без него каждый создал бы СВОЙ кошелёк — второй
  // упал бы на проверке «уже существует», а первый мог бы оказаться не тем,
  // что сохранён.
  if (!loadingWallet) {
    loadingWallet = (async () => {
      const stored = await readStoredWallet();
      const wallet = stored ?? (await createAndStoreWallet());
      cachedWallet = wallet;
      return wallet;
    })().finally(() => {
      loadingWallet = null;
    });
  }
  return loadingWallet;
};

/**
 * The 12-word recovery phrase, or null for a wallet that was created as a bare
 * private key. Show it only on request and never log or copy it elsewhere.
 */
export const getSeedPhrase = async (): Promise<string | null> => {
  const secret = await readSecret();
  if (!secret || PRIVATE_KEY_FORMAT.test(secret)) {
    return null;
  }
  return secret;
};

/** Deletes the stored identity. The next loadWallet() creates a new one. */
export const deleteWallet = async (): Promise<void> => {
  // Сначала забываем копию в памяти: даже если keychain не ответит, старая
  // личность не должна использоваться дальше в этом запуске.
  cachedWallet = null;
  await Keychain.resetGenericPassword({ service: KEYCHAIN_SERVICE });
  loadingWallet = null;
  cachedWallet = null;
};
