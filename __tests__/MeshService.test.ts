import { Wallet, getBytes, toUtf8Bytes } from 'ethers';
import { radio, setBluetoothState } from '../__mocks__/fakeRadio';
import type { IncomingMeshMessage } from '../src/services/MeshService';

type MeshModule = typeof import('../src/services/MeshService');

type Phone = {
  wallet: Wallet;
  mesh: MeshModule;
  inbox: IncomingMeshMessage[];
};

const contains = (haystack: Uint8Array, needle: Uint8Array) =>
  Buffer.from(haystack).includes(Buffer.from(needle));

// Загружает независимую копию MeshService (со своими BLE-моками), привязанную
// к своему кошельку и своей радио-идентичности, как отдельный телефон.
const makePhone = (deviceId: string, wallet: Wallet): Phone => {
  radio.self = deviceId;
  let mesh!: MeshModule;
  jest.isolateModules(() => {
    jest.doMock('../src/services/WalletService', () => ({
      loadWallet: async () => wallet,
    }));
    mesh = require('../src/services/MeshService');
  });
  return { wallet, mesh, inbox: [] };
};

const startPhone = async (phone: Phone) => {
  await phone.mesh.start(message => void phone.inbox.push(message));
};

const flush = () => new Promise(resolve => setImmediate(resolve));

const message = (text = 'Meet at the north gate at 6') => ({
  id: 'msg-42',
  text,
  timestamp: 1_700_000_000_000,
});

const aliceWallet = new Wallet(Wallet.createRandom().privateKey);
const bobWallet = new Wallet(Wallet.createRandom().privateKey);
const malloryWallet = new Wallet(Wallet.createRandom().privateKey);

let alice: Phone;
let bob: Phone;

beforeEach(async () => {
  radio.reset();
  alice = makePhone('alice-phone', aliceWallet);
  bob = makePhone('bob-phone', bobWallet);
  await startPhone(alice);
  await startPhone(bob);
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
  await alice.mesh.stop();
  await bob.mesh.stop();
  jest.restoreAllMocks();
});

it('delivers a message to the right phone and proves who sent it', async () => {
  await alice.mesh.sendMessage(bobWallet.address, message());
  await flush();

  expect(bob.inbox).toEqual([
    { from: aliceWallet.address, ...message(), hopCount: 0 },
  ]);
  expect(alice.inbox).toEqual([]);
});

it('sends nothing readable over the air', async () => {
  const text = 'Meet at the north gate at 6';
  await alice.mesh.sendMessage(bobWallet.address, message(text));
  await flush();

  const onAir = [...radio.writes, ...radio.reads].map(entry => entry.bytes);
  expect(onAir.length).toBeGreaterThan(0);
  for (const bytes of onAir) {
    expect(contains(bytes, toUtf8Bytes(text))).toBe(false);
    expect(contains(bytes, toUtf8Bytes('north gate'))).toBe(false);
    expect(contains(bytes, toUtf8Bytes('msg-42'))).toBe(false);
    expect(contains(bytes, getBytes(aliceWallet.privateKey))).toBe(false);
    expect(contains(bytes, getBytes(bobWallet.privateKey))).toBe(false);
  }
});

it('serves the session hello in reads that fit the minimum MTU', () => {
  const values = [...radio.devices.get('bob-phone')!.values.values()];
  expect(values).toHaveLength(5);
  values.forEach(value => expect(value.length).toBeLessThanOrEqual(20));
});

it('advertises without the device name', () => {
  const bobDevice = radio.devices.get('bob-phone')!;
  expect(bobDevice.advertising).toBe(true);
  expect(bobDevice.advertiseOptions).toMatchObject({
    connectable: true,
    includeDeviceName: false,
  });
});

it('works at the minimum MTU by splitting into many chunks', async () => {
  radio.mtu = 23;

  await alice.mesh.sendMessage(bobWallet.address, message());
  await flush();

  expect(radio.writes.length).toBeGreaterThan(10);
  radio.writes.forEach(write =>
    expect(write.bytes.length).toBeLessThanOrEqual(20),
  );
  expect(bob.inbox).toHaveLength(1);
});

it('picks the recipient out of several nearby phones', async () => {
  const mallory = makePhone('mallory-phone', malloryWallet);
  await startPhone(mallory);

  await alice.mesh.sendMessage(bobWallet.address, message());
  await flush();

  expect(bob.inbox).toHaveLength(1);
  expect(mallory.inbox).toHaveLength(0);
  expect(radio.writes.every(write => write.to === 'bob-phone')).toBe(true);
  await mallory.mesh.stop();
});

it("can't be read by a phone that impersonates the recipient", async () => {
  // Mallory повторяет публичный hello Bob. Сам Bob вне зоны досягаемости.
  await bob.mesh.stop();
  const mallory = makePhone('mallory-phone', malloryWallet);
  await startPhone(mallory);
  const malloryDevice = radio.devices.get('mallory-phone')!;
  const bobDevice = radio.devices.get('bob-phone')!;
  bobDevice.values.forEach((value, uuid) =>
    malloryDevice.values.set(uuid, value),
  );

  // Alice думает, что нашла Bob, но кадр запечатан на сессионный ключ настоящего Bob.
  await alice.mesh.sendMessage(bobWallet.address, message());
  await flush();

  expect(radio.writes.every(write => write.to === 'mallory-phone')).toBe(true);
  expect(mallory.inbox).toHaveLength(0);
  expect(console.warn).toHaveBeenCalledWith('Dropped an invalid mesh frame');
  await mallory.mesh.stop();
});

it('drops frames that were tampered with in flight', async () => {
  radio.tamper = bytes => {
    const copy = bytes.slice();
    copy[copy.length - 1] = (copy[copy.length - 1] + 1) % 256;
    return copy;
  };

  await alice.mesh.sendMessage(bobWallet.address, message());
  await flush();

  expect(bob.inbox).toHaveLength(0);
});

it('queues the message when the recipient is not nearby', async () => {
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
  try {
    const outcome = alice.mesh
      .sendMessage(malloryWallet.address, message())
      .catch((error: Error) => error);
    await jest.advanceTimersByTimeAsync(16_000);
    // Вместо ошибки сообщение остаётся в relay_queue (см. MeshRelay.test.ts).
    expect(await outcome).toBe('queued');
  } finally {
    jest.useRealTimers();
  }
});

it('fails when Bluetooth is off', async () => {
  radio.bluetoothState = 'PoweredOff';

  await expect(
    alice.mesh.sendMessage(bobWallet.address, message()),
  ).rejects.toThrow('Bluetooth is off');
  expect(radio.writes).toHaveLength(0);
});

describe('starting and stopping', () => {
  const newPhone = (id: string) => {
    const wallet = new Wallet(Wallet.createRandom().privateKey);
    return {
      wallet,
      phone: makePhone(id, wallet),
      inbox: [] as IncomingMeshMessage[],
    };
  };
  const state = (id: string) => radio.devices.get(id);

  it('shares one start between concurrent callers', async () => {
    const { phone, inbox } = newPhone('carol-phone');

    await Promise.all([
      phone.mesh.start(incoming => void inbox.push(incoming)),
      phone.mesh.start(incoming => void inbox.push(incoming)),
    ]);

    // На inbox один слушатель: второй старт доставлял бы каждое сообщение дважды.
    expect(state('carol-phone')?.writeListeners.size).toBe(1);
    expect(state('carol-phone')?.advertising).toBe(true);
    await phone.mesh.stop();
  });

  it('does not begin advertising when stopped during start-up', async () => {
    const { phone } = newPhone('dave-phone');

    const starting = phone.mesh.start(() => {});
    await phone.mesh.stop();
    await starting;

    expect(state('dave-phone')?.advertising ?? false).toBe(false);
    expect(state('dave-phone')?.writeListeners.size ?? 0).toBe(0);
  });

  it('can start again after being stopped mid-start', async () => {
    const { wallet, phone, inbox } = newPhone('erin-phone');

    const first = phone.mesh.start(() => {});
    await phone.mesh.stop();
    await phone.mesh.start(incoming => void inbox.push(incoming));
    await first;

    expect(state('erin-phone')?.advertising).toBe(true);
    await alice.mesh.sendMessage(wallet.address, message());
    await flush();
    expect(inbox).toHaveLength(1);
    await phone.mesh.stop();
  });
});

describe('Bluetooth switched off and on (audit)', () => {
  it('becomes visible again by itself when Bluetooth comes back', async () => {
    const bobDevice = radio.devices.get('bob-phone')!;
    expect(bobDevice.advertising).toBe(true);

    await act(() => setBluetoothState('PoweredOff'));
    expect(bobDevice.advertising).toBe(false);

    await act(() => setBluetoothState('PoweredOn'));
    expect(bobDevice.advertising).toBe(true);

    // И всё работает: Alice снова может достучаться до Bob.
    await alice.mesh.sendMessage(bobWallet.address, message());
    await flush();
    expect(bob.inbox).toHaveLength(1);
  });

  it('stays off after stop(), even when Bluetooth comes back', async () => {
    await bob.mesh.stop();

    await act(() => setBluetoothState('PoweredOff'));
    await act(() => setBluetoothState('PoweredOn'));

    expect(radio.devices.get('bob-phone')!.advertising).toBe(false);
  });

  it('a send while Bluetooth is off fails cleanly (no queue, retried over XMTP)', async () => {
    await act(() => setBluetoothState('PoweredOff'));

    await expect(
      alice.mesh.sendMessage(bobWallet.address, message()),
    ).rejects.toThrow('Bluetooth is off');
  });
});

// Даёт завершиться асинхронному перезапуску после смены состояния Bluetooth.
async function act(change: () => void) {
  change();
  for (let i = 0; i < 10; i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
}
