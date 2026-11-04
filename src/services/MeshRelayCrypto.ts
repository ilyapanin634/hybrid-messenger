import { gcm } from '@noble/ciphers/aes';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha2';
import {
  SigningKey,
  concat,
  getAddress,
  getBytes,
  hexlify,
  isAddress,
  keccak256,
  randomBytes,
  toUtf8Bytes,
  toUtf8String,
  verifyMessage,
  type BaseWallet,
} from 'ethers';

// ─── Почему конверт для ретрансляции устроен так ─────────────────────────
//
// Обычный mesh-кадр шифруется сеансовым ключом получателя, а сеанс есть,
// только пока у него открыто приложение. Для «отнести позже» нужен ключ,
// который живёт долго, — ключ КОШЕЛЬКА получателя. Мы узнаём его из
// подписи его hello при прошлой встрече (recoverWalletPublicKey).
//
// Схема — классический ECIES: на каждый конверт свой случайный эфемерный
// ключ → ECDH с ключом получателя → HKDF → AES-256-GCM. Отправителю не нужен
// никакой обмен с получателем, а курьер видит только шифротекст.
// Внутри — подпись отправителя (EIP-191): шифрование не говорит, КТО
// написал (ECIES анонимен), подпись — говорит. В подпись входят from, to,
// id, время и текст, поэтому конверт нельзя «переадресовать» другому.
// Подпись проверяется после расшифровки, а время отсекает старые копии
// (повторы от курьеров).
//
// Чем платим: ключ кошелька долгоживущий, и если seed утечёт, перехваченные
// конверты можно будет прочитать (нет forward secrecy, в отличие от прямых
// кадров). Тег маршрута (8 байт хэша адреса) позволяет проверить догадку
// «это для Алисы?», если адрес Алисы известен, — это сознательный
// компромисс: без тега курьер не знал бы, кому отдать.
//
// Store-and-forward over the mesh. A message for someone who is not nearby is
// sealed for their WALLET key (not a session key, which only exists while
// their app runs) and handed to other phones that carry it on.
// Couriers can't read it: they only see the routing tag, the hop count and
// ciphertext.
//
//   envelope = version(1) | ephemeralPublicKey(33) | nonce(12)
//              | AES-256-GCM(JSON payload) incl. 16-byte tag
//   key      = HKDF-SHA256(ECDH(ephemeral, recipient wallet key) x-coordinate,
//                          salt = SHA-256(ephemeral | recipient key))
//   relay frame (BLE, RELAY_UUID) = hops(1) | routingTag(8) | envelope
//
// Inside, the payload is signed by the sender's wallet (EIP-191), so the
// recipient knows who wrote it whoever carried it.

export const RELAY_VERSION = 1;
export const ROUTING_TAG_BYTES = 8;
// How many phones may carry a message before it reaches the recipient.
export const MAX_RELAY_HOPS = 3;
// Keeps a relay frame inside the mesh's frame size limit (MeshCrypto).
export const MAX_ENVELOPE_PLAINTEXT = 3500;

const PUBLIC_KEY_LENGTH = 33;
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;
const HEADER_LENGTH = 1 + PUBLIC_KEY_LENGTH;
const KDF_INFO = toUtf8Bytes('HybridMessenger relay v1 aes-256-gcm');

export type RelayPayload = {
  id: string;
  text: string;
  timestamp: number;
  // Recipient wallet address.
  to: string;
};

const bytesConcat = (...parts: Uint8Array[]): Uint8Array =>
  getBytes(concat(parts));

/**
 * Who a relayed message is for, as couriers see it: 8 bytes of a hash of the
 * address, so the address itself does not travel in the clear.
 */
export const routingTag = (address: string): Uint8Array =>
  getBytes(keccak256(toUtf8Bytes(`hm-relay:${address.toLowerCase()}`))).slice(
    0,
    ROUTING_TAG_BYTES,
  );

export const routingTagHex = (address: string): string =>
  hexlify(routingTag(address)).slice(2);

/** A stable id for an envelope, used to drop copies of the same one. */
export const envelopeId = (envelope: Uint8Array): string =>
  hexlify(sha256(envelope).slice(0, 16)).slice(2);

const signedText = (payload: RelayPayload, from: string) =>
  [
    'HybridMessenger relay v1',
    from.toLowerCase(),
    payload.to.toLowerCase(),
    payload.id,
    String(payload.timestamp),
    payload.text,
  ].join('\n');

const deriveKey = (
  sharedSecret: string,
  ephemeralKey: Uint8Array,
  recipientKey: Uint8Array,
): Uint8Array =>
  hkdf(
    sha256,
    getBytes(sharedSecret).slice(1, 33),
    sha256(bytesConcat(ephemeralKey, recipientKey)),
    KDF_INFO,
    32,
  );

/**
 * Seals `payload` for the owner of `recipientWalletKey` (33-byte compressed
 * key, see MeshCrypto.recoverWalletPublicKey) and signs it with `wallet`.
 */
export const sealEnvelope = async (
  wallet: BaseWallet,
  recipientWalletKey: Uint8Array,
  payload: RelayPayload,
): Promise<Uint8Array> => {
  const recipientKey = getBytes(
    SigningKey.computePublicKey(recipientWalletKey, true),
  );
  const sig = await wallet.signMessage(signedText(payload, wallet.address));
  const plaintext = toUtf8Bytes(
    JSON.stringify({ ...payload, from: wallet.address, sig }),
  );
  if (plaintext.length > MAX_ENVELOPE_PLAINTEXT) {
    throw new Error('Message is too long to relay');
  }
  const ephemeral = new SigningKey(randomBytes(32));
  const ephemeralKey = getBytes(ephemeral.compressedPublicKey);
  const header = bytesConcat(new Uint8Array([RELAY_VERSION]), ephemeralKey);
  const nonce = getBytes(randomBytes(NONCE_LENGTH));
  const key = deriveKey(
    ephemeral.computeSharedSecret(recipientKey),
    ephemeralKey,
    recipientKey,
  );
  return bytesConcat(header, nonce, gcm(key, nonce, header).encrypt(plaintext));
};

/**
 * Opens an envelope sealed for `wallet`. Checks that it is addressed to this
 * wallet and signed by the wallet it names as sender. One generic error for
 * every failure.
 */
export const openEnvelope = (
  wallet: BaseWallet,
  envelope: Uint8Array,
): { from: string; payload: RelayPayload } => {
  try {
    if (
      envelope.length < HEADER_LENGTH + NONCE_LENGTH + TAG_LENGTH ||
      envelope[0] !== RELAY_VERSION
    ) {
      throw new Error('bad envelope');
    }
    const header = envelope.slice(0, HEADER_LENGTH);
    const ephemeralKey = envelope.slice(1, HEADER_LENGTH);
    SigningKey.computePublicKey(ephemeralKey, true);
    const ownKey = getBytes(wallet.signingKey.compressedPublicKey);
    const key = deriveKey(
      wallet.signingKey.computeSharedSecret(ephemeralKey),
      ephemeralKey,
      ownKey,
    );
    const nonce = envelope.slice(HEADER_LENGTH, HEADER_LENGTH + NONCE_LENGTH);
    const plaintext = gcm(key, nonce, header).decrypt(
      envelope.slice(HEADER_LENGTH + NONCE_LENGTH),
    );
    const parsed = JSON.parse(toUtf8String(plaintext));
    const payload: RelayPayload = {
      id: parsed.id,
      text: parsed.text,
      timestamp: parsed.timestamp,
      to: parsed.to,
    };
    if (
      typeof payload.id !== 'string' ||
      typeof payload.text !== 'string' ||
      typeof payload.timestamp !== 'number' ||
      typeof payload.to !== 'string' ||
      payload.to.toLowerCase() !== wallet.address.toLowerCase() ||
      typeof parsed.from !== 'string' ||
      !isAddress(parsed.from) ||
      typeof parsed.sig !== 'string'
    ) {
      throw new Error('bad payload');
    }
    const signer = verifyMessage(signedText(payload, parsed.from), parsed.sig);
    if (signer.toLowerCase() !== parsed.from.toLowerCase()) {
      throw new Error('bad signature');
    }
    return { from: getAddress(parsed.from), payload };
  } catch {
    throw new Error('Could not open relay envelope');
  }
};

export const encodeRelayFrame = (
  hops: number,
  tag: Uint8Array,
  envelope: Uint8Array,
): Uint8Array => {
  if (!Number.isInteger(hops) || hops < 0 || hops > 255) {
    throw new Error('Invalid hop count');
  }
  if (tag.length !== ROUTING_TAG_BYTES) {
    throw new Error('Invalid routing tag');
  }
  return bytesConcat(new Uint8Array([hops]), tag, envelope);
};

export const decodeRelayFrame = (
  frame: Uint8Array,
): { hops: number; tag: Uint8Array; envelope: Uint8Array } | null => {
  if (frame.length <= 1 + ROUTING_TAG_BYTES + HEADER_LENGTH) {
    return null;
  }
  return {
    hops: frame[0],
    tag: frame.slice(1, 1 + ROUTING_TAG_BYTES),
    envelope: frame.slice(1 + ROUTING_TAG_BYTES),
  };
};
