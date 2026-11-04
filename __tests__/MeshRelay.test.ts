// Store-and-forward через Bluetooth mesh (MeshService + relay_queue): несколько
// «телефонов» на общем фейковом радио, у каждого свой кошелёк и своя
// relay_queue в памяти.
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

// relay_queue / mesh_peers в памяти вместо SQLite.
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

// Время недавнее: ретранслированные сообщения, подписанные слишком давно, отклоняются.
const SENT_AT = Date.now() - 60_000;

const message = (text = 'Встречаемся у северных ворот в 6') => ({
  id: 'msg-77',
  text,
  timestamp: SENT_AT,
});

// Скан завершается по таймеру, только если никто не подошёл, поэтому гоняем его на фейковом времени.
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
  // Ключ кошелька Bob неизвестен, поэтому для курьеров запечатать пока нельзя.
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
  // Доставлено, значит из очереди удалено.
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
  // Alice уже встречала Bob (и знает ключ его кошелька), потом Bob уходит.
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
    // Carol не может его прочитать, и оно не для неё.
    expect(carol.inbox).toEqual([]);
    // До Bob ещё не доставлено, поэтому Alice его хранит.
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
    // Доставлено адресату, и курьер его выбрасывает.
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

    // Carol по-прежнему его несёт (Dave не адресат)...
    expect([...carol.queue.values()]).toHaveLength(1);
    // ...а у Dave теперь копия на один хоп дальше.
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
  // (Фейковые таймеры сдвинули часы во время скана, поэтому запас широкий.)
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
  // Alice узнаёт ключ Bob, потом Bob уходит, и Alice ставит в очередь старое сообщение.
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

  // Carol доносит его до Bob, но тот его отбрасывает: подписанное время слишком старое.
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
