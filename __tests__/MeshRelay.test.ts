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
  seen: Map<string, number>;
  relayed: [string, string][];
};

// relay_queue / mesh_peers в памяти вместо SQLite.
const makeDatabase = (
  queue: Map<string, RelayEntry>,
  peerKeys: Map<string, string>,
  seen: Map<string, number>,
) => ({
  hasSeenRelay: async (id: string) => seen.has(id),
  markRelaySeen: async (id: string, at: number) => {
    seen.set(id, at);
  },
  purgeRelaySeen: async (before: number) => {
    for (const [id, at] of seen) {
      if (at < before) {
        seen.delete(id);
      }
    }
  },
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
  countRelayFromSource: async (source: string) =>
    [...queue.values()].filter(
      entry => entry.kind === 'carried' && entry.source === source,
    ).length,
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
  const seen = new Map<string, number>();
  radio.self = id;
  let mesh!: MeshModule;
  jest.isolateModules(() => {
    jest.doMock('../src/services/WalletService', () => ({
      loadWallet: async () => wallet,
    }));
    jest.doMock('../src/services/DatabaseService', () => ({
      DatabaseService: makeDatabase(queue, peerKeys, seen),
    }));
    mesh = require('../src/services/MeshService');
  });
  return { id, wallet, mesh, inbox: [], queue, peerKeys, seen, relayed: [] };
};

const start = (phone: Phone) =>
  phone.mesh.start(
    message => void phone.inbox.push(message),
    (id, recipient) => phone.relayed.push([id, recipient]),
  );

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
    hopCount: 0,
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

  expect(bob.inbox).toEqual([
    { from: alice.wallet.address, ...message(), hopCount: 0 },
  ]);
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
    expect(carried).toMatchObject({
      kind: 'carried',
      hopCount: 1,
      payload: '',
    });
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

    expect(bob.inbox).toEqual([
      { from: alice.wallet.address, ...message(), hopCount: 1 },
    ]);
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
      hopCount: 2,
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
    entry.hopCount = alice.mesh.MAX_HOPS;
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

describe('«Вышка»: несколько телефонов подряд', () => {
  // Alice знает ключ Bob, Bob ушёл, в очереди Alice лежит запечатанный конверт.
  const queuedFor = async () => {
    const alice = phone('alice');
    const bob = phone('bob');
    await start(alice);
    await start(bob);
    await alice.mesh.sendMessage(bob.wallet.address, {
      ...message('привет'),
      id: 'msg-1',
    });
    await flush();
    await bob.mesh.stop();
    bob.inbox.length = 0;
    alice.relayed.length = 0;
    await withFakeScan(() =>
      alice.mesh.sendMessage(bob.wallet.address, message()),
    );
    return { alice, bob };
  };

  const sweep = async (from: Phone) => {
    await withFakeScan(() => from.mesh.relaySweep());
    await flush();
  };

  it('carries a message across two couriers and counts the hops', async () => {
    const { alice, bob } = await queuedFor();
    const carol = phone('carol');
    const dave = phone('dave');
    await start(carol);
    await sweep(alice);
    await alice.mesh.stop();

    await start(dave);
    await sweep(carol);
    await carol.mesh.stop();
    expect([...dave.queue.values()][0].hopCount).toBe(2);

    await start(bob);
    await sweep(dave);

    expect(bob.inbox).toEqual([
      { from: alice.wallet.address, ...message(), hopCount: 2 },
    ]);
  });

  it('never shows a courier anything readable', async () => {
    const { alice } = await queuedFor();
    const carol = phone('carol');
    await start(carol);
    radio.writes = [];
    await sweep(alice);

    const [carried] = [...carol.queue.values()];
    expect(carried.payload).toBe('');
    expect(carried.recipient).toBeNull();
    expect(
      Buffer.from(carried.envelope!, 'base64').includes(
        Buffer.from(toUtf8Bytes('северных')),
      ),
    ).toBe(false);
    expect(onAir().some(bytes => contains(bytes, 'северных'))).toBe(false);
  });

  it('reports the message once a courier has taken it', async () => {
    const { alice, bob } = await queuedFor();
    expect(alice.relayed).toEqual([]);
    const carol = phone('carol');
    await start(carol);

    await sweep(alice);

    expect(alice.relayed).toEqual([
      ['msg-77', bob.wallet.address.toLowerCase()],
    ]);
  });

  it('reports the message when the recipient itself is met', async () => {
    const { alice, bob } = await queuedFor();
    await start(bob);

    await sweep(alice);

    expect(alice.relayed).toEqual([
      ['msg-77', bob.wallet.address.toLowerCase()],
    ]);
    expect(alice.queue.size).toBe(0);
  });

  it('a phone that delivered a message refuses the same envelope again', async () => {
    const { alice, bob } = await queuedFor();
    const carol = phone('carol');
    const dave = phone('dave');
    await start(carol);
    await start(dave);
    await sweep(alice);
    await alice.mesh.stop();
    await dave.mesh.stop();
    expect(dave.queue.size).toBe(1);

    await start(bob);
    await sweep(carol);
    expect(carol.queue.size).toBe(0);
    await bob.mesh.stop();

    await start(dave);
    await sweep(dave);

    expect(carol.queue.size).toBe(0);
  });

  it('the recipient opens a repeated envelope only once', async () => {
    const { alice, bob } = await queuedFor();
    const carol = phone('carol');
    const dave = phone('dave');
    await start(carol);
    await start(dave);
    await sweep(alice);
    await alice.mesh.stop();
    await dave.mesh.stop();

    await start(bob);
    await sweep(carol);
    expect(bob.inbox).toHaveLength(1);
    await carol.mesh.stop();

    await start(dave);
    await sweep(dave);

    expect(bob.inbox).toHaveLength(1);
  });

  it('a copy with a forged tag does not block the real one', async () => {
    const { alice, bob } = await queuedFor();
    const carol = phone('carol');
    const dave = phone('dave');
    await start(carol);
    await start(dave);
    await sweep(alice);
    await alice.mesh.stop();
    await carol.mesh.stop();
    // Dave подменяет открытый тег, Bob примет такой конверт как чужой.
    [...dave.queue.values()][0].tag = '0011223344556677';

    await start(bob);
    await sweep(dave);
    expect(bob.inbox).toEqual([]);
    await dave.mesh.stop();

    await start(carol);
    await sweep(carol);

    expect(bob.inbox).toHaveLength(1);
  });

  it('accepts another copy when the first could not be saved', async () => {
    const { alice, bob } = await queuedFor();
    const carol = phone('carol');
    const dave = phone('dave');
    await start(carol);
    await start(dave);
    await sweep(alice);
    await alice.mesh.stop();
    await dave.mesh.stop();

    await bob.mesh.start(async received => {
      bob.inbox.push(received);
      return false;
    });
    await sweep(carol);
    expect(bob.inbox).toHaveLength(1);
    await carol.mesh.stop();

    await start(dave);
    await sweep(dave);

    expect(bob.inbox).toHaveLength(2);
  });

  it('the sender does not take its own message back as a courier', async () => {
    const { alice } = await queuedFor();
    const carol = phone('carol');
    await start(carol);
    await sweep(alice);

    await sweep(carol);

    expect([...alice.queue.keys()]).toEqual(['own-msg-77']);
  });

  it('drops a message that made more than the allowed hops', async () => {
    const { alice, bob } = await queuedFor();
    const carol = phone('carol');
    await start(carol);
    await sweep(alice);
    await alice.mesh.stop();
    [...carol.queue.values()][0].hopCount = alice.mesh.MAX_HOPS + 1;

    await start(bob);
    await sweep(carol);

    expect(bob.inbox).toEqual([]);
  });
});

describe('peer discovery', () => {
  it('finds neighbours with an empty queue and writes nothing', async () => {
    const alice = phone('alice');
    const bob = phone('bob');
    await start(alice);
    await start(bob);
    radio.writes = [];

    await withFakeScan(() => alice.mesh.relaySweep());

    expect(alice.peerKeys.has(bob.wallet.address.toLowerCase())).toBe(true);
    expect(radio.writes).toHaveLength(0);
  });

  it('does not reconnect to a neighbour it has just asked', async () => {
    const alice = phone('alice');
    const bob = phone('bob');
    await start(alice);
    await start(bob);
    await withFakeScan(() => alice.mesh.relaySweep());
    radio.reads = [];

    await withFakeScan(() => alice.mesh.relaySweep());

    expect(radio.reads).toHaveLength(0);
  });

  it('asks again as soon as there is something new to pass on', async () => {
    const alice = phone('alice');
    const bob = phone('bob');
    const carol = phone('carol');
    await start(alice);
    await start(carol);
    await withFakeScan(() => alice.mesh.relaySweep());

    await withFakeScan(() =>
      alice.mesh.sendMessage(bob.wallet.address, message()),
    );
    radio.reads = [];
    await withFakeScan(() => alice.mesh.relaySweep());

    expect(radio.reads.length).toBeGreaterThan(0);
  });
});

it('still delivers an entry that is just inside the TTL', async () => {
  const alice = phone('alice');
  const bob = phone('bob');
  await start(alice);
  await withFakeScan(() =>
    alice.mesh.sendMessage(bob.wallet.address, message()),
  );
  [...alice.queue.values()][0].createdAt =
    Date.now() - alice.mesh.RELAY_TTL_MS + 60 * 60 * 1000;

  await start(bob);
  await withFakeScan(() => alice.mesh.relaySweep());
  await flush();

  expect(bob.inbox).toHaveLength(1);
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

describe('wallet key learned over XMTP', () => {
  const knowKey = (holder: Phone, owner: Phone) =>
    holder.peerKeys.set(
      owner.wallet.address.toLowerCase(),
      owner.wallet.signingKey.compressedPublicKey.slice(2),
    );

  it('reaches someone we never met over Bluetooth, through a courier', async () => {
    const alice = phone('alice');
    const bob = phone('bob');
    const carol = phone('carol');
    knowKey(alice, bob);
    await start(alice);
    await withFakeScan(() =>
      alice.mesh.sendMessage(bob.wallet.address, message()),
    );
    expect([...alice.queue.values()][0].envelope).not.toBeNull();

    await start(carol);
    await withFakeScan(() => alice.mesh.relaySweep());
    await flush();
    await alice.mesh.stop();
    await start(bob);
    await withFakeScan(() => carol.mesh.relaySweep());
    await flush();

    expect(bob.inbox).toEqual([
      { from: alice.wallet.address, ...message(), hopCount: 1 },
    ]);
  });

  it('seals a message that was queued before the key arrived', async () => {
    const alice = phone('alice');
    const bob = phone('bob');
    const carol = phone('carol');
    await start(alice);
    await withFakeScan(() =>
      alice.mesh.sendMessage(bob.wallet.address, message()),
    );
    expect([...alice.queue.values()][0].envelope).toBeNull();

    knowKey(alice, bob);
    await start(carol);
    await withFakeScan(() => alice.mesh.relaySweep());
    await flush();

    expect([...carol.queue.values()]).toHaveLength(1);
  });
});

describe('quota per writing device', () => {
  const seed = (holder: Phone, source: string, count: number) => {
    for (let i = 0; i < count; i++) {
      holder.queue.set(`carried-${source}-${i}`, {
        id: `carried-${source}-${i}`,
        kind: 'carried',
        tag: 'ff'.repeat(8),
        recipient: null,
        payload: '',
        envelope: 'AA==',
        hopCount: 1,
        createdAt: Date.now(),
        source,
      });
    }
  };

  // Alice знает ключ Bob и передаёт конверт для него курьеру Carol.
  const handOverFromAlice = async (carol: Phone) => {
    const alice = phone('alice');
    const bob = phone('bob');
    alice.peerKeys.set(
      bob.wallet.address.toLowerCase(),
      bob.wallet.signingKey.compressedPublicKey.slice(2),
    );
    await start(alice);
    await withFakeScan(() =>
      alice.mesh.sendMessage(bob.wallet.address, message()),
    );
    await start(carol);
    await withFakeScan(() => alice.mesh.relaySweep());
    await flush();
    return { alice, bob };
  };

  const carriedFromAlice = (carol: Phone) =>
    [...carol.queue.values()].filter(
      entry => !entry.id.startsWith('carried-alice-'),
    );

  it('remembers which device handed over the envelope', async () => {
    const carol = phone('carol');
    await handOverFromAlice(carol);

    expect([...carol.queue.values()]).toEqual([
      expect.objectContaining({ kind: 'carried', source: 'alice' }),
    ]);
  });

  it('accepts the last free slot of a device', async () => {
    const carol = phone('carol');
    seed(carol, 'alice', 19);

    await handOverFromAlice(carol);

    expect(carriedFromAlice(carol)).toHaveLength(1);
  });

  it('drops an envelope over the quota and can still take it from others', async () => {
    const carol = phone('carol');
    seed(carol, 'alice', 20);

    await handOverFromAlice(carol);

    expect(carriedFromAlice(carol)).toHaveLength(0);
    // Журнал не тронут: тот же конверт сможет принести другой курьер.
    expect(carol.seen.size).toBe(0);
  });

  it('one flooding device does not use up the slots of another', async () => {
    const carol = phone('carol');
    seed(carol, 'mallory', 20);

    await handOverFromAlice(carol);

    expect(carriedFromAlice(carol).filter(e => e.source === 'alice')).toEqual([
      expect.objectContaining({ source: 'alice' }),
    ]);
  });

  it('a device over the quota can still deliver to the addressee', async () => {
    const alice = phone('alice');
    const bob = phone('bob');
    const carol = phone('carol');
    alice.peerKeys.set(
      bob.wallet.address.toLowerCase(),
      bob.wallet.signingKey.compressedPublicKey.slice(2),
    );
    await start(alice);
    await withFakeScan(() =>
      alice.mesh.sendMessage(bob.wallet.address, message()),
    );
    await start(carol);
    await withFakeScan(() => alice.mesh.relaySweep());
    await flush();
    await alice.mesh.stop();
    seed(bob, 'carol', 20);

    await start(bob);
    await withFakeScan(() => carol.mesh.relaySweep());
    await flush();

    expect(bob.inbox).toHaveLength(1);
  });

  it('without a device id (iOS) only the overall limit applies', async () => {
    radio.hideWriter = true;
    const carol = phone('carol');

    await handOverFromAlice(carol);

    const [carried] = [...carol.queue.values()];
    expect(carried.kind).toBe('carried');
    expect(carried.source).toBeNull();
  });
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
