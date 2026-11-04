// Store-and-forward over the Bluetooth mesh (MeshService + relay_queue),
// with several "phones" on the shared fake radio, each with its own wallet
// and its own in-memory relay_queue.
import { Wallet, toUtf8Bytes } from 'ethers';
import { radio } from '../__mocks__/fakeRadio';
import type { IncomingMeshMessage } from '../src/services/MeshService';
import type { RelayEntry } from '../src/services/DatabaseService';

type MeshModule = typeof import('../src/services/MeshService');

type Phone = {
  id: string;
  wallet: Wallet;
  mesh: MeshModule;
  inbox: IncomingMeshMessage[];
  queue: Map<string, RelayEntry>;
  peerKeys: Map<string, string>;
};

// An in-memory relay_queue / mesh_peers, standing in for SQLite.
const makeDatabase = (
  queue: Map<string, RelayEntry>,
  peerKeys: Map<string, string>,
) => ({
  enqueueRelay: async (entry: RelayEntry) => {
    if (!queue.has(entry.id)) {
      queue.set(entry.id, { ...entry });
    }
  },
  getRelayEntries: async (notBefore: number, limit: number) =>
    [...queue.values()]
      .filter(entry => entry.createdAt >= notBefore)
      .sort((a, b) => a.createdAt - b.createdAt)
      .slice(0, limit)
      .map(entry => ({ ...entry })),
  setRelayEnvelope: async (id: string, envelope: string) => {
    const entry = queue.get(id);
    if (entry) {
      entry.envelope = envelope;
    }
  },
  deleteRelayEntry: async (id: string) => {
    queue.delete(id);
  },
  purgeRelay: async (before: number) => {
    for (const [id, entry] of queue) {
      if (entry.createdAt < before) {
        queue.delete(id);
      }
    }
  },
  countRelay: async (kind?: string) =>
    [...queue.values()].filter(entry => !kind || entry.kind === kind).length,
  savePeerKey: async (address: string, key: string) => {
    peerKeys.set(address.toLowerCase(), key);
  },
  getPeerKey: async (address: string) =>
    peerKeys.get(address.toLowerCase()) ?? null,
});

const makePhone = (id: string): Phone => {
  const wallet = new Wallet(Wallet.createRandom().privateKey);
  const queue = new Map<string, RelayEntry>();
  const peerKeys = new Map<string, string>();
  radio.self = id;
  let mesh!: MeshModule;
  jest.isolateModules(() => {
    jest.doMock('../src/services/WalletService', () => ({
      loadWallet: async () => wallet,
    }));
    jest.doMock('../src/services/DatabaseService', () => ({
      DatabaseService: makeDatabase(queue, peerKeys),
    }));
    mesh = require('../src/services/MeshService');
  });
  return { id, wallet, mesh, inbox: [], queue, peerKeys };
};

const start = (phone: Phone) =>
  phone.mesh.start(message => phone.inbox.push(message));

const flush = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
};

// Recent: relayed messages signed too long ago are refused.
const SENT_AT = Date.now() - 60_000;

const message = (text = 'Встречаемся у северных ворот в 6') => ({
  id: 'msg-77',
  text,
  timestamp: SENT_AT,
});

// A scan only ends on its timer when nobody matches: run it on fake time.
const withFakeScan = async <T>(work: () => Promise<T>): Promise<T> => {
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
  try {
    const result = work();
    await jest.advanceTimersByTimeAsync(20_000);
    return await result;
  } finally {
    jest.useRealTimers();
  }
};

const onAir = () => [...radio.writes, ...radio.reads].map(entry => entry.bytes);
const contains = (haystack: Uint8Array, text: string) =>
  Buffer.from(haystack).includes(Buffer.from(toUtf8Bytes(text)));

let phones: Phone[] = [];
const phone = (id: string) => {
  const created = makePhone(id);
  phones.push(created);
  return created;
};

beforeEach(() => {
  radio.reset();
  phones = [];
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
  for (const each of phones) {
    await each.mesh.stop();
  }
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('queues a message for a recipient who is not nearby', async () => {
  const alice = phone('alice');
  const bob = phone('bob');
  await start(alice);

  const result = await withFakeScan(() =>
    alice.mesh.sendMessage(bob.wallet.address, message()),
  );

  expect(result).toBe('queued');
  const [entry] = [...alice.queue.values()];
  expect(entry).toMatchObject({
    id: 'own-msg-77',
    kind: 'own',
    recipient: bob.wallet.address.toLowerCase(),
    hops: 0,
  });
  // Bob's wallet key is unknown, so it can't be sealed for couriers yet.
  expect(entry.envelope).toBeNull();
});

it('delivers a queued message directly when the recipient comes into range', async () => {
  const alice = phone('alice');
  const bob = phone('bob');
  await start(alice);
  await withFakeScan(() =>
    alice.mesh.sendMessage(bob.wallet.address, message()),
  );

  await start(bob);
  await withFakeScan(() => alice.mesh.relaySweep());
  await flush();

  expect(bob.inbox).toEqual([{ from: alice.wallet.address, ...message() }]);
  // Delivered: removed from the queue.
  expect(alice.queue.size).toBe(0);
});

it('also delivers queued messages when the next send reaches the same phone', async () => {
  const alice = phone('alice');
  const bob = phone('bob');
  await start(alice);
  await withFakeScan(() =>
    alice.mesh.sendMessage(bob.wallet.address, message('первое')),
  );

  await start(bob);
  await alice.mesh.sendMessage(bob.wallet.address, {
    ...message('второе'),
    id: 'msg-78',
  });
  await flush();

  expect(bob.inbox.map(item => item.text).sort()).toEqual(['второе', 'первое']);
  expect(alice.queue.size).toBe(0);
});

describe('carrying for others (store-and-forward)', () => {
  // Alice has met Bob before (so she knows his wallet key), then Bob leaves.
  const setUp = async () => {
    const alice = phone('alice');
    const bob = phone('bob');
    const carol = phone('carol');
    await start(alice);
    await start(bob);
    await alice.mesh.sendMessage(bob.wallet.address, {
      ...message('привет'),
      id: 'msg-1',
    });
    await flush();
    expect(alice.peerKeys.has(bob.wallet.address.toLowerCase())).toBe(true);
    await bob.mesh.stop();
    bob.inbox.length = 0;

    const result = await withFakeScan(() =>
      alice.mesh.sendMessage(bob.wallet.address, message()),
    );
    expect(result).toBe('queued');
    expect([...alice.queue.values()][0].envelope).not.toBeNull();
    return { alice, bob, carol };
  };

  it('hands the sealed message to a courier and keeps its own copy', async () => {
    const { alice, carol } = await setUp();
    await start(carol);
    radio.writes = [];

    await withFakeScan(() => alice.mesh.relaySweep());
    await flush();

    const [carried] = [...carol.queue.values()];
    expect(carried).toMatchObject({ kind: 'carried', hops: 1, payload: '' });
    expect(carried.recipient).toBeNull();
    // Carol can't read it, and it was not for her.
    expect(carol.inbox).toEqual([]);
    // Not delivered to Bob yet: Alice keeps it.
    expect(alice.queue.has('own-msg-77')).toBe(true);
  });

  it('the courier delivers it to the recipient later, with the real sender', async () => {
    const { alice, bob, carol } = await setUp();
    await start(carol);
    await withFakeScan(() => alice.mesh.relaySweep());
    await flush();
    await alice.mesh.stop();

    await start(bob);
    await withFakeScan(() => carol.mesh.relaySweep());
    await flush();

    expect(bob.inbox).toEqual([{ from: alice.wallet.address, ...message() }]);
    // Delivered to its recipient: the courier drops it.
    expect(carol.queue.size).toBe(0);
  });

  it('keeps messages that are not for the phone it meets, and passes them on', async () => {
    const { alice, carol } = await setUp();
    await start(carol);
    await withFakeScan(() => alice.mesh.relaySweep());
    await flush();
    await alice.mesh.stop();

    const dave = phone('dave');
    await start(dave);
    await withFakeScan(() => carol.mesh.relaySweep());
    await flush();

    // Carol still carries it (Dave is not the recipient) ...
    expect([...carol.queue.values()]).toHaveLength(1);
    // ... and Dave now carries a copy one hop further.
    expect([...dave.queue.values()][0]).toMatchObject({
      kind: 'carried',
      hops: 2,
    });
    expect(dave.inbox).toEqual([]);
  });

  it('never puts anything readable on the air', async () => {
    const { alice, bob, carol } = await setUp();
    await start(carol);
    await withFakeScan(() => alice.mesh.relaySweep());
    await flush();
    await start(bob);
    await withFakeScan(() => carol.mesh.relaySweep());
    await flush();

    expect(bob.inbox).toHaveLength(1);
    for (const bytes of onAir()) {
      expect(contains(bytes, 'северных')).toBe(false);
      expect(contains(bytes, 'msg-77')).toBe(false);
      expect(contains(bytes, bob.wallet.address.slice(2).toLowerCase())).toBe(
        false,
      );
    }
  });

  it('stops passing a message on after the hop limit', async () => {
    const { alice, carol } = await setUp();
    const entry = [...alice.queue.values()][0];
    entry.hops = 3;
    await start(carol);

    await withFakeScan(() => alice.mesh.relaySweep());
    await flush();

    expect(carol.queue.size).toBe(0);
  });

  it('does not hand the same message to the same courier twice', async () => {
    const { alice, carol } = await setUp();
    await start(carol);
    await withFakeScan(() => alice.mesh.relaySweep());
    await flush();
    carol.queue.clear();

    await withFakeScan(() => alice.mesh.relaySweep());
    await flush();

    expect(carol.queue.size).toBe(0);
  });
});

it('drops expired entries', async () => {
  const alice = phone('alice');
  const bob = phone('bob');
  await start(alice);
  await withFakeScan(() =>
    alice.mesh.sendMessage(bob.wallet.address, message()),
  );
  // (Fake timers moved the clock during the scan; leave a wide margin.)
  [...alice.queue.values()][0].createdAt -= alice.mesh.RELAY_TTL_MS + 60_000;

  await start(bob);
  await withFakeScan(() => alice.mesh.relaySweep());
  await flush();

  expect(bob.inbox).toEqual([]);
  expect(alice.queue.size).toBe(0);
});

it('refuses a relayed message signed too long ago (replay)', async () => {
  const alice = phone('alice');
  const bob = phone('bob');
  await start(alice);
  await start(bob);
  // Alice learns Bob's key, then Bob leaves and Alice queues an old message.
  await alice.mesh.sendMessage(bob.wallet.address, {
    ...message('привет'),
    id: 'msg-1',
  });
  await flush();
  await bob.mesh.stop();
  bob.inbox.length = 0;
  const old = {
    ...message('старое'),
    timestamp: Date.now() - 4 * alice.mesh.RELAY_TTL_MS - 120_000,
  };
  await withFakeScan(() => alice.mesh.sendMessage(bob.wallet.address, old));

  // Carol carries it to Bob, who drops it: the signed time is too old.
  const carol = phone('carol');
  await start(carol);
  await withFakeScan(() => alice.mesh.relaySweep());
  await flush();
  await alice.mesh.stop();
  await start(bob);
  await withFakeScan(() => carol.mesh.relaySweep());
  await flush();

  expect(carol.queue.size).toBe(0);
  expect(bob.inbox).toEqual([]);
});

it('forgetQueuedMessage removes our own queued message', async () => {
  const alice = phone('alice');
  const bob = phone('bob');
  await start(alice);
  await withFakeScan(() =>
    alice.mesh.sendMessage(bob.wallet.address, message()),
  );

  await alice.mesh.forgetQueuedMessage('msg-77');

  expect(alice.queue.size).toBe(0);
});

it('a sweep with an empty queue does not even scan', async () => {
  const alice = phone('alice');
  await start(alice);
  radio.writes = [];
  radio.reads = [];

  await alice.mesh.relaySweep();

  expect(onAir()).toHaveLength(0);
});

it('still rejects (and queues nothing) when Bluetooth is off', async () => {
  const alice = phone('alice');
  const bob = phone('bob');
  await start(alice);
  radio.bluetoothState = 'PoweredOff';

  await expect(
    alice.mesh.sendMessage(bob.wallet.address, message()),
  ).rejects.toThrow('Bluetooth is off');
  expect(alice.queue.size).toBe(0);
});
