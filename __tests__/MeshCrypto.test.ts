import { Wallet, getBytes, toUtf8Bytes } from 'ethers';
import {
  FrameReassembler,
  HELLO_LENGTH,
  chunkFrame,
  createSession,
  openFrame,
  parseHello,
  sealFrame,
  type MeshSession,
} from '../src/services/MeshCrypto';

const alice = Wallet.createRandom();
const bob = Wallet.createRandom();
const mallory = Wallet.createRandom();

const contains = (haystack: Uint8Array, needle: Uint8Array) =>
  Buffer.from(haystack).includes(Buffer.from(needle));

const corrupt = (bytes: Uint8Array, position: number) => {
  bytes[position] = (bytes[position] + 1) % 256;
};

const payloadFor = (to: string, text = 'Meet at the north gate at 6') => ({
  id: 'msg-1',
  text,
  timestamp: 1_700_000_000_000,
  to,
});

let aliceSession: MeshSession;
let bobSession: MeshSession;

beforeAll(async () => {
  aliceSession = await createSession(new Wallet(alice.privateKey));
  bobSession = await createSession(new Wallet(bob.privateKey));
});

describe('session hello', () => {
  it('proves which wallet owns the ephemeral key', () => {
    expect(aliceSession.hello).toHaveLength(HELLO_LENGTH);
    expect(parseHello(aliceSession.hello).address).toBe(alice.address);
  });

  it('uses a fresh ephemeral key for every session', async () => {
    const again = await createSession(new Wallet(alice.privateKey));
    expect(again.publicKey).not.toEqual(aliceSession.publicKey);
  });

  it('never contains the wallet private key', () => {
    expect(contains(aliceSession.hello, getBytes(alice.privateKey))).toBe(
      false,
    );
  });

  it('never attributes a tampered hello to its real owner', () => {
    // Восстановление ECDSA по испорченной подписи либо падает, либо даёт
    // какой-то посторонний адрес. В обоих случаях hello уже не доказывает, что это Alice.
    for (const position of [40, 70, HELLO_LENGTH - 2]) {
      const forged = aliceSession.hello.slice();
      corrupt(forged, position);
      let address: string | null = null;
      try {
        address = parseHello(forged).address;
      } catch {
        address = null;
      }
      expect(address).not.toBe(alice.address);
    }
  });

  it("can't claim someone else's ephemeral key", async () => {
    // Mallory подписывает сессионный ключ Bob: такой hello доказывает Mallory, а не Bob.
    const malloryWallet = new Wallet(mallory.privateKey);
    const signature = getBytes(
      await malloryWallet.signMessage(
        `HybridMessenger mesh session v1:0x${Buffer.from(
          bobSession.publicKey,
        ).toString('hex')}`,
      ),
    );
    const forged = new Uint8Array([1, ...bobSession.publicKey, ...signature]);
    expect(parseHello(forged).address).toBe(mallory.address);
  });

  it('rejects malformed input', () => {
    expect(() => parseHello(new Uint8Array(10))).toThrow('Invalid mesh hello');
    const badKey = aliceSession.hello.slice();
    badKey.fill(0, 1, 34);
    expect(() => parseHello(badKey)).toThrow('Invalid mesh hello');
  });
});

describe('frames', () => {
  const bobPeer = () => parseHello(bobSession.hello);

  it('round-trips a message and identifies the sender', () => {
    const frame = sealFrame(aliceSession, bobPeer(), payloadFor(bob.address));

    const opened = openFrame(bobSession, frame);

    expect(opened.from).toBe(alice.address);
    expect(opened.payload).toEqual(payloadFor(bob.address));
  });

  it('puts no plaintext on the air', () => {
    const text = 'Meet at the north gate at 6';
    const frame = sealFrame(
      aliceSession,
      bobPeer(),
      payloadFor(bob.address, text),
    );

    expect(contains(frame, toUtf8Bytes(text))).toBe(false);
    expect(contains(frame, toUtf8Bytes('north'))).toBe(false);
    expect(contains(frame, toUtf8Bytes('msg-1'))).toBe(false);
  });

  it('encrypts the same message differently every time', () => {
    const a = sealFrame(aliceSession, bobPeer(), payloadFor(bob.address));
    const b = sealFrame(aliceSession, bobPeer(), payloadFor(bob.address));
    expect(a).not.toEqual(b);
  });

  it.each([
    ['ciphertext', (frame: Uint8Array) => frame.length - 1],
    ['auth tag', (frame: Uint8Array) => frame.length - 8],
    ['nonce', () => HELLO_LENGTH + 33 + 2],
    ['recipient key', () => HELLO_LENGTH + 5],
    ['sender key', () => 5],
    ['sender signature', () => 60],
  ])('rejects a frame with a tampered %s', (_part, position) => {
    const frame = sealFrame(aliceSession, bobPeer(), payloadFor(bob.address));
    corrupt(frame, position(frame));

    expect(() => openFrame(bobSession, frame)).toThrow(
      'Could not open mesh frame',
    );
  });

  it("can't be opened by anyone else", async () => {
    const frame = sealFrame(aliceSession, bobPeer(), payloadFor(bob.address));
    const mallorySession = await createSession(new Wallet(mallory.privateKey));

    expect(() => openFrame(mallorySession, frame)).toThrow();
    // И сама Alice не может открыть его, притворившись Bob.
    expect(() => openFrame(aliceSession, frame)).toThrow();
  });

  it("can't be opened in Bob's next session (forward secrecy)", async () => {
    const frame = sealFrame(aliceSession, bobPeer(), payloadFor(bob.address));
    const nextSession = await createSession(new Wallet(bob.privateKey));

    expect(() => openFrame(nextSession, frame)).toThrow();
  });

  it('rejects a payload addressed to another wallet', () => {
    const frame = sealFrame(
      aliceSession,
      bobPeer(),
      payloadFor(mallory.address),
    );

    expect(() => openFrame(bobSession, frame)).toThrow();
  });

  it('refuses oversized messages', () => {
    expect(() =>
      sealFrame(
        aliceSession,
        bobPeer(),
        payloadFor(bob.address, 'x'.repeat(5000)),
      ),
    ).toThrow('too long');
  });
});

describe('chunking', () => {
  const frame = () =>
    sealFrame(
      aliceSession,
      parseHello(bobSession.hello),
      payloadFor(bob.address),
    );

  it('splits to the write size and reassembles in any order', () => {
    const original = frame();
    const chunks = chunkFrame(original, 20);
    expect(chunks.length).toBeGreaterThan(5);
    chunks.forEach(chunk => expect(chunk.length).toBeLessThanOrEqual(20));

    const reassembler = new FrameReassembler();
    const shuffled = [...chunks].reverse();
    const results = shuffled.map(chunk => reassembler.push(chunk));

    expect(results.slice(0, -1).every(result => result === null)).toBe(true);
    expect(results.at(-1)).toEqual(original);
  });

  it('keeps interleaved frames apart', () => {
    const first = frame();
    const second = frame();
    const a = chunkFrame(first, 40);
    const b = chunkFrame(second, 40);
    const reassembler = new FrameReassembler();
    const done: Uint8Array[] = [];
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      [a[i], b[i]].forEach(chunk => {
        const result = chunk && reassembler.push(chunk);
        if (result) {
          done.push(result);
        }
      });
    }
    expect(done).toEqual(expect.arrayContaining([first, second]));
  });

  it('ignores duplicate and malformed chunks', () => {
    const chunks = chunkFrame(frame(), 40);
    const reassembler = new FrameReassembler();

    expect(reassembler.push(chunks[0])).toBeNull();
    expect(reassembler.push(chunks[0])).toBeNull();
    expect(reassembler.push(new Uint8Array(3))).toBeNull();
    const badIndex = chunks[1].slice();
    badIndex[4] = 250;
    expect(reassembler.push(badIndex)).toBeNull();
  });

  it('drops incomplete frames after 30 seconds', () => {
    let now = 0;
    const reassembler = new FrameReassembler(() => now);
    const chunks = chunkFrame(frame(), 40);

    chunks.slice(0, -1).forEach(chunk => reassembler.push(chunk));
    now = 31_000;
    reassembler.push(new Uint8Array(10)); // запускает чистку устаревших кадров

    expect(reassembler.push(chunks.at(-1)!)).toBeNull();
  });

  it('refuses frames that would need too many chunks', () => {
    expect(() => chunkFrame(new Uint8Array(3000), 10)).toThrow('too long');
  });
});
