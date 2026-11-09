// Обмен публичными ключами кошельков через XMTP: кодек, правила и сценарии
// отправки и приёма. XMTP, база и сеть замоканы, криптография настоящая.
import { Wallet } from 'ethers';
import { Buffer } from 'buffer';
import { DatabaseService } from '../src/services/DatabaseService';
import * as XMTPService from '../src/services/XMTPService';
import { isOnline } from '../src/services/NetworkService';
import {
  KEY_ANNOUNCE_RETRY_MS,
  KEY_REPLY_COOLDOWN_MS,
  shouldAnnounceKey,
  shouldReplyWithKey,
} from '../src/services/MeshRelayPolicy';
import {
  WalletKeyCodec,
  publicKeyMatchesAddress,
} from '../src/services/WalletKeyCodec';

jest.mock('../src/services/XMTPService', () => ({
  initializeXMTP: jest.fn(),
  sendWalletKey: jest.fn(),
}));

jest.mock('../src/services/DatabaseService', () => ({
  DatabaseService: {
    getPeerKey: jest.fn(),
    savePeerKey: jest.fn(),
    getKeyAnnouncedAt: jest.fn(),
    setKeyAnnouncedAt: jest.fn(),
  },
}));

jest.mock('../src/services/NetworkService', () => ({ isOnline: jest.fn() }));

const mockWallet = new Wallet(Wallet.createRandom().privateKey);
jest.mock('../src/services/WalletService', () => ({
  loadWallet: async () => mockWallet,
}));

import {
  announceWalletKey,
  receiveWalletKey,
} from '../src/MessengerKeyExchange';

const hexKey = (wallet: Wallet) =>
  wallet.signingKey.compressedPublicKey.slice(2);

const peer = new Wallet(Wallet.createRandom().privateKey);
const client = { kind: 'xmtp-client' };
const NOW = 1_700_000_000_000;

const db = DatabaseService as unknown as Record<string, jest.Mock>;
const xmtp = XMTPService as unknown as Record<string, jest.Mock>;

const flush = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
};

const incoming = (
  walletKey: { publicKey: string; wantsKey: boolean },
  from = peer.address,
) => ({ id: 'x1', from, sentAt: NOW, walletKey });

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
  (isOnline as jest.Mock).mockResolvedValue(true);
  db.getPeerKey.mockResolvedValue(null);
  db.savePeerKey.mockResolvedValue(undefined);
  db.getKeyAnnouncedAt.mockResolvedValue(null);
  db.setKeyAnnouncedAt.mockResolvedValue(undefined);
  xmtp.initializeXMTP.mockResolvedValue({
    client,
    address: mockWallet.address,
  });
  xmtp.sendWalletKey.mockResolvedValue('xmtp-id');
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('rules', () => {
  it('announces once, and repeats only while the peer key is missing', () => {
    expect(shouldAnnounceKey(null, NOW, false)).toBe(true);
    expect(shouldAnnounceKey(null, NOW, true)).toBe(true);
    expect(shouldAnnounceKey(NOW - 1000, NOW, true)).toBe(false);
    expect(shouldAnnounceKey(NOW - KEY_ANNOUNCE_RETRY_MS * 9, NOW, true)).toBe(
      false,
    );
    expect(shouldAnnounceKey(NOW - 1000, NOW, false)).toBe(false);
    expect(shouldAnnounceKey(NOW - KEY_ANNOUNCE_RETRY_MS, NOW, false)).toBe(
      true,
    );
  });

  it('limits how often a request can make us answer', () => {
    expect(shouldReplyWithKey(null, NOW, NOW)).toBe(true);
    expect(shouldReplyWithKey(NOW - 1000, NOW, NOW)).toBe(false);
    expect(shouldReplyWithKey(NOW - KEY_REPLY_COOLDOWN_MS, NOW, NOW)).toBe(
      true,
    );
  });

  it('never answers a request we already answered', () => {
    const answeredAt = NOW - KEY_REPLY_COOLDOWN_MS * 10;

    expect(shouldReplyWithKey(answeredAt, NOW, answeredAt)).toBe(false);
    expect(shouldReplyWithKey(answeredAt, NOW, answeredAt - 1)).toBe(false);
    expect(shouldReplyWithKey(answeredAt, NOW, answeredAt + 1)).toBe(true);
  });
});

describe('WalletKeyCodec', () => {
  const codec = new WalletKeyCodec();
  const decode = (value: unknown) =>
    codec.decode({
      content: new Uint8Array(Buffer.from(JSON.stringify(value), 'utf8')),
    });

  it('round-trips a compressed key', () => {
    const content = { publicKey: hexKey(peer), wantsKey: true };
    expect(codec.decode(codec.encode(content))).toEqual(content);
  });

  it.each([
    ['uncompressed key', { publicKey: `04${'a'.repeat(128)}`, wantsKey: true }],
    ['0x prefix', { publicKey: `0x02${'a'.repeat(64)}`, wantsKey: true }],
    ['not hex', { publicKey: `02${'z'.repeat(64)}`, wantsKey: true }],
    ['upper case', { publicKey: `02${'A'.repeat(64)}`, wantsKey: true }],
    ['bad flag', { publicKey: `02${'a'.repeat(64)}`, wantsKey: 'yes' }],
    ['no key', { wantsKey: false }],
    ['null', null],
  ])('rejects %s', (_name, value) => {
    expect(() => decode(value)).toThrow('Malformed wallet key');
  });

  it('is not worth a push and shows nothing in other XMTP apps', () => {
    expect(codec.shouldPush()).toBe(false);
    expect(
      codec.fallback({ publicKey: hexKey(peer), wantsKey: false }),
    ).toBeUndefined();
  });
});

describe('publicKeyMatchesAddress', () => {
  it('accepts the key of that address in any address case', () => {
    expect(publicKeyMatchesAddress(hexKey(peer), peer.address)).toBe(true);
    expect(
      publicKeyMatchesAddress(hexKey(peer), peer.address.toLowerCase()),
    ).toBe(true);
  });

  it('refuses a key of another wallet and a point not on the curve', () => {
    expect(publicKeyMatchesAddress(hexKey(mockWallet), peer.address)).toBe(
      false,
    );
    expect(publicKeyMatchesAddress(`02${'f'.repeat(64)}`, peer.address)).toBe(
      false,
    );
  });
});

describe('announcing our key', () => {
  it('sends our key, asks for theirs and remembers it was sent', async () => {
    await announceWalletKey(peer.address);

    expect(xmtp.sendWalletKey).toHaveBeenCalledWith(client, peer.address, {
      publicKey: hexKey(mockWallet),
      wantsKey: true,
    });
    expect(db.setKeyAnnouncedAt).toHaveBeenCalledWith(peer.address, NOW);
  });

  it('does not ask for a key it already has', async () => {
    db.getPeerKey.mockResolvedValue(hexKey(peer));

    await announceWalletKey(peer.address);

    expect(xmtp.sendWalletKey).toHaveBeenCalledWith(
      client,
      peer.address,
      expect.objectContaining({ wantsKey: false }),
    );
  });

  it('sends nothing once the exchange is finished', async () => {
    db.getPeerKey.mockResolvedValue(hexKey(peer));
    db.getKeyAnnouncedAt.mockResolvedValue(NOW - 1000);

    await announceWalletKey(peer.address);

    expect(xmtp.sendWalletKey).not.toHaveBeenCalled();
  });

  it('asks again only after the retry window', async () => {
    db.getKeyAnnouncedAt.mockResolvedValue(NOW - 1000);
    await announceWalletKey(peer.address);
    expect(xmtp.sendWalletKey).not.toHaveBeenCalled();

    db.getKeyAnnouncedAt.mockResolvedValue(NOW - KEY_ANNOUNCE_RETRY_MS);
    await announceWalletKey(peer.address);
    expect(xmtp.sendWalletKey).toHaveBeenCalledTimes(1);
  });

  it('does nothing offline and does not count it as sent', async () => {
    (isOnline as jest.Mock).mockResolvedValue(false);

    await announceWalletKey(peer.address);

    expect(xmtp.initializeXMTP).not.toHaveBeenCalled();
    expect(db.setKeyAnnouncedAt).not.toHaveBeenCalled();
  });

  it('a failed send is retried next time and never rejects', async () => {
    xmtp.sendWalletKey.mockRejectedValueOnce(new Error('network down'));

    await expect(announceWalletKey(peer.address)).resolves.toBeUndefined();
    expect(db.setKeyAnnouncedAt).not.toHaveBeenCalled();

    await announceWalletKey(peer.address);
    expect(db.setKeyAnnouncedAt).toHaveBeenCalledTimes(1);
  });

  it('never rejects when the database fails', async () => {
    db.getPeerKey.mockRejectedValue(new Error('disk'));

    await expect(announceWalletKey(peer.address)).resolves.toBeUndefined();
    expect(xmtp.sendWalletKey).not.toHaveBeenCalled();
  });

  it('opening a chat and a send at the same moment make one message', async () => {
    await Promise.all([
      announceWalletKey(peer.address),
      announceWalletKey(peer.address.toLowerCase()),
    ]);

    expect(xmtp.sendWalletKey).toHaveBeenCalledTimes(1);
  });
});

describe('receiving a key', () => {
  const key = { publicKey: hexKey(peer), wantsKey: false };

  it('saves a key that belongs to the sender', async () => {
    await receiveWalletKey(incoming(key), { chatExists: true });

    expect(db.savePeerKey).toHaveBeenCalledWith(peer.address, hexKey(peer));
    await flush();
    expect(xmtp.sendWalletKey).not.toHaveBeenCalled();
  });

  it('refuses the key of someone else, whoever sent it', async () => {
    await receiveWalletKey(
      incoming({ publicKey: hexKey(mockWallet), wantsKey: true }),
      { chatExists: true },
    );
    await flush();

    expect(db.savePeerKey).not.toHaveBeenCalled();
    expect(xmtp.sendWalletKey).not.toHaveBeenCalled();
  });

  it('answers a request when there is a chat with that person', async () => {
    db.getPeerKey.mockResolvedValue(hexKey(peer));

    await receiveWalletKey(incoming({ ...key, wantsKey: true }), {
      chatExists: true,
    });
    await flush();

    expect(xmtp.sendWalletKey).toHaveBeenCalledWith(client, peer.address, {
      publicKey: hexKey(mockWallet),
      wantsKey: false,
    });
  });

  it('keeps a key from a stranger but does not answer them', async () => {
    await receiveWalletKey(incoming({ ...key, wantsKey: true }), {
      chatExists: false,
    });
    await flush();

    expect(db.savePeerKey).toHaveBeenCalled();
    expect(xmtp.sendWalletKey).not.toHaveBeenCalled();
  });

  it('does not answer old messages from history', async () => {
    await receiveWalletKey(incoming({ ...key, wantsKey: true }), {
      chatExists: true,
      history: true,
    });
    await flush();

    expect(db.savePeerKey).toHaveBeenCalled();
    expect(xmtp.sendWalletKey).not.toHaveBeenCalled();
  });

  it('answers repeated requests at most once per cooldown', async () => {
    db.getKeyAnnouncedAt.mockResolvedValue(NOW - 1000);

    await receiveWalletKey(incoming({ ...key, wantsKey: true }), {
      chatExists: true,
    });
    await flush();

    expect(xmtp.sendWalletKey).not.toHaveBeenCalled();
  });

  it('does not answer an old request that catch-up delivered again', async () => {
    db.getKeyAnnouncedAt.mockResolvedValue(NOW - KEY_REPLY_COOLDOWN_MS * 2);

    await receiveWalletKey(
      {
        ...incoming({ ...key, wantsKey: true }),
        sentAt: NOW - KEY_REPLY_COOLDOWN_MS * 3,
      },
      { chatExists: true },
    );
    await flush();

    expect(xmtp.sendWalletKey).not.toHaveBeenCalled();
  });

  it('answers a new request after a reinstall on the other side', async () => {
    db.getKeyAnnouncedAt.mockResolvedValue(NOW - KEY_REPLY_COOLDOWN_MS * 2);

    await receiveWalletKey(incoming({ ...key, wantsKey: true }), {
      chatExists: true,
    });
    await flush();

    expect(xmtp.sendWalletKey).toHaveBeenCalledTimes(1);
  });

  it('survives a database error', async () => {
    db.savePeerKey.mockRejectedValue(new Error('disk'));

    await expect(
      receiveWalletKey(incoming(key), { chatExists: true }),
    ).resolves.toBeUndefined();
  });
});
