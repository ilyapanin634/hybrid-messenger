import { Wallet, getBytes, toUtf8Bytes } from 'ethers';
import {
  createSession,
  recoverWalletPublicKey,
} from '../src/services/MeshCrypto';
import {
  MAX_ENVELOPE_PLAINTEXT,
  decodeRelayFrame,
  encodeRelayFrame,
  envelopeId,
  openEnvelope,
  routingTag,
  routingTagHex,
  sealEnvelope,
} from '../src/services/MeshRelayCrypto';

const alice = new Wallet(Wallet.createRandom().privateKey);
const bob = new Wallet(Wallet.createRandom().privateKey);
const mallory = new Wallet(Wallet.createRandom().privateKey);

const bobKey = () => getBytes(bob.signingKey.compressedPublicKey);

const payload = (text = 'Встречаемся у северных ворот') => ({
  id: 'msg-1',
  text,
  timestamp: 1_700_000_000_000,
  to: bob.address.toLowerCase(),
});

const contains = (haystack: Uint8Array, needle: Uint8Array) =>
  Buffer.from(haystack).includes(Buffer.from(needle));

describe('recoverWalletPublicKey', () => {
  it("recovers the wallet key that signed a peer's hello", async () => {
    const session = await createSession(bob);
    expect(Buffer.from(recoverWalletPublicKey(session.hello))).toEqual(
      Buffer.from(bobKey()),
    );
  });

  it('rejects a broken hello', () => {
    expect(() => recoverWalletPublicKey(new Uint8Array(99))).toThrow();
  });
});

describe('envelopes', () => {
  it('only the recipient opens it, and learns the real sender', async () => {
    const envelope = await sealEnvelope(alice, bobKey(), payload());

    const opened = openEnvelope(bob, envelope);
    expect(opened.from).toBe(alice.address);
    expect(opened.payload).toEqual(payload());

    expect(() => openEnvelope(mallory, envelope)).toThrow(
      'Could not open relay envelope',
    );
    expect(() => openEnvelope(alice, envelope)).toThrow(
      'Could not open relay envelope',
    );
  });

  it('carries nothing readable', async () => {
    const envelope = await sealEnvelope(alice, bobKey(), payload());
    expect(contains(envelope, toUtf8Bytes('северных'))).toBe(false);
    expect(contains(envelope, toUtf8Bytes('msg-1'))).toBe(false);
    expect(contains(envelope, toUtf8Bytes(alice.address.slice(2)))).toBe(false);
    expect(contains(envelope, toUtf8Bytes(bob.address.slice(2)))).toBe(false);
    expect(contains(envelope, getBytes(alice.privateKey))).toBe(false);
  });

  it('rejects any tampering', async () => {
    const envelope = await sealEnvelope(alice, bobKey(), payload());
    for (const index of [0, 5, 40, envelope.length - 1]) {
      const tampered = envelope.slice();
      tampered[index] = (tampered[index] + 1) % 256;
      expect(() => openEnvelope(bob, tampered)).toThrow(
        'Could not open relay envelope',
      );
    }
  });

  it('refuses an envelope addressed to someone else', async () => {
    // Sealed for Bob's key, but the payload names Mallory: Bob must not accept
    // a message that was not written for him.
    const envelope = await sealEnvelope(alice, bobKey(), {
      ...payload(),
      to: mallory.address,
    });
    expect(() => openEnvelope(bob, envelope)).toThrow();
  });

  it('refuses a message too long to relay', async () => {
    await expect(
      sealEnvelope(
        alice,
        bobKey(),
        payload('x'.repeat(MAX_ENVELOPE_PLAINTEXT)),
      ),
    ).rejects.toThrow('too long');
  });

  it('gives each envelope a stable id', async () => {
    const a = await sealEnvelope(alice, bobKey(), payload());
    const b = await sealEnvelope(alice, bobKey(), payload());
    expect(envelopeId(a)).toBe(envelopeId(a.slice()));
    expect(envelopeId(a)).not.toBe(envelopeId(b));
  });
});

describe('routing tags and frames', () => {
  it('derives an 8-byte tag that does not contain the address', () => {
    const tag = routingTag(bob.address);
    expect(tag).toHaveLength(8);
    expect(routingTagHex(bob.address)).toBe(
      routingTagHex(bob.address.toLowerCase()),
    );
    expect(routingTagHex(bob.address)).not.toBe(routingTagHex(alice.address));
    expect(bob.address.toLowerCase()).not.toContain(routingTagHex(bob.address));
  });

  it('round-trips a relay frame', async () => {
    const envelope = await sealEnvelope(alice, bobKey(), payload());
    const frame = encodeRelayFrame(2, routingTag(bob.address), envelope);
    const decoded = decodeRelayFrame(frame)!;
    expect(decoded.hops).toBe(2);
    expect(Buffer.from(decoded.tag)).toEqual(
      Buffer.from(routingTag(bob.address)),
    );
    expect(Buffer.from(decoded.envelope)).toEqual(Buffer.from(envelope));
  });

  it('rejects bad frames and bad inputs', () => {
    expect(decodeRelayFrame(new Uint8Array(10))).toBeNull();
    expect(() =>
      encodeRelayFrame(300, routingTag(bob.address), new Uint8Array(1)),
    ).toThrow('hop');
    expect(() =>
      encodeRelayFrame(1, new Uint8Array(3), new Uint8Array(1)),
    ).toThrow('tag');
  });
});
