import * as Keychain from 'react-native-keychain';
import { HDNodeWallet, Wallet, isAddress } from 'ethers';
import {
  createNewWallet,
  deleteWallet,
  getSeedPhrase,
  loadWallet,
} from '../src/services/WalletService';

const keychainMock = Keychain as typeof Keychain & { __resetStore: () => void };

const ADDRESS_FORMAT = /^0x[0-9a-fA-F]{40}$/;

beforeEach(async () => {
  // A new "launch": the module keeps the loaded wallet in memory (see
  // WalletService), and deleteWallet() is what forgets it.
  await deleteWallet();
  keychainMock.__resetStore();
  jest.clearAllMocks();
});

describe('createNewWallet', () => {
  it('returns a valid Ethereum address', async () => {
    const address = await createNewWallet();

    expect(address).toMatch(ADDRESS_FORMAT);
    expect(isAddress(address)).toBe(true);
  });

  it('stores a 12-word phrase that derives the returned address', async () => {
    const address = await createNewWallet();

    expect(Keychain.setGenericPassword).toHaveBeenCalledTimes(1);
    const [, phrase, options] = (Keychain.setGenericPassword as jest.Mock).mock
      .calls[0];
    expect(phrase.split(' ')).toHaveLength(12);
    expect(HDNodeWallet.fromPhrase(phrase).address).toBe(address);
    expect(options).toMatchObject({
      service: 'com.hybridmessenger.wallet',
      accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
  });

  it('refuses to overwrite an existing wallet', async () => {
    await createNewWallet();

    await expect(createNewWallet()).rejects.toThrow('already exists');
    expect(Keychain.setGenericPassword).toHaveBeenCalledTimes(1);
  });

  it('generates a different wallet each time', async () => {
    const first = await createNewWallet();
    keychainMock.__resetStore();
    const second = await createNewWallet();

    expect(first).not.toBe(second);
  });
});

describe('loadWallet', () => {
  it('creates a wallet on first launch', async () => {
    const wallet = await loadWallet();

    expect(wallet.address).toMatch(ADDRESS_FORMAT);
    expect(Keychain.setGenericPassword).toHaveBeenCalledTimes(1);
  });

  it('returns the stored wallet on later launches', async () => {
    const address = await createNewWallet();

    const wallet = await loadWallet();

    expect(wallet.address).toBe(address);
    expect(Keychain.setGenericPassword).toHaveBeenCalledTimes(1);
  });

  it('creates only one wallet when called concurrently', async () => {
    const [a, b] = await Promise.all([loadWallet(), loadWallet()]);

    expect(a.address).toBe(b.address);
    expect(Keychain.setGenericPassword).toHaveBeenCalledTimes(1);
  });

  it('does not overwrite a corrupted stored key', async () => {
    await Keychain.setGenericPassword('0xabc', 'not-a-key', {
      service: 'com.hybridmessenger.wallet',
    });
    jest.clearAllMocks();

    await expect(loadWallet()).rejects.toThrow('Stored wallet key is invalid');
    expect(Keychain.setGenericPassword).not.toHaveBeenCalled();
  });
});

describe('seed phrase', () => {
  it('returns the phrase of a new wallet, and it restores the same address', async () => {
    const address = await createNewWallet();

    const phrase = await getSeedPhrase();

    expect(phrase?.split(' ')).toHaveLength(12);
    expect(HDNodeWallet.fromPhrase(phrase!).address).toBe(address);
    expect((await loadWallet()).address).toBe(address);
  });

  it('has no phrase for a wallet stored as a bare private key, which still loads', async () => {
    const legacy = Wallet.createRandom();
    await Keychain.setGenericPassword(legacy.address, legacy.privateKey, {
      service: 'com.hybridmessenger.wallet',
    });

    expect(await getSeedPhrase()).toBeNull();
    expect((await loadWallet()).address).toBe(legacy.address);
  });

  it('has no phrase when there is no wallet', async () => {
    expect(await getSeedPhrase()).toBeNull();
  });
});

describe('deleteWallet', () => {
  it('removes the key so the next load creates a different identity', async () => {
    const first = (await loadWallet()).address;

    await deleteWallet();

    expect(Keychain.resetGenericPassword).toHaveBeenCalledWith({
      service: 'com.hybridmessenger.wallet',
    });
    expect(await getSeedPhrase()).toBeNull();
    expect((await loadWallet()).address).not.toBe(first);
  });
});

it('never writes the private key to the console', async () => {
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(
    method => jest.spyOn(console, method).mockImplementation(() => {}),
  );

  const wallet = await loadWallet();

  const logged = spies.flatMap(spy => spy.mock.calls.flat()).join(' ');
  expect(logged).not.toContain(wallet.privateKey.slice(2));
  expect(logged).not.toContain((await getSeedPhrase())!.split(' ')[0] + ' ');
  spies.forEach(spy => spy.mockRestore());
});

describe('in-memory cache (audit)', () => {
  it('derives the key from the phrase once, not on every call', async () => {
    const first = await loadWallet();
    (Keychain.getGenericPassword as jest.Mock).mockClear();

    const again = await loadWallet();

    expect(again).toBe(first);
    expect(Keychain.getGenericPassword).not.toHaveBeenCalled();
  });

  it('forgets the cached wallet on deleteWallet (sign-out)', async () => {
    const first = await loadWallet();
    await deleteWallet();

    const next = await loadWallet();

    expect(next.address).not.toBe(first.address);
  });
});
