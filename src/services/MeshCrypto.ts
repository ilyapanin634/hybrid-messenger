import { gcm } from '@noble/ciphers/aes';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha2';
import {
  SigningKey,
  Signature,
  concat,
  getBytes,
  hashMessage,
  hexlify,
  randomBytes,
  toUtf8Bytes,
  toUtf8String,
  verifyMessage,
  type BaseWallet,
} from 'ethers';

// ─── Почему именно такая криптография в mesh ─────────────────────────────
//
// • secp256k1 (ECDH) — та же кривая, что у Ethereum-кошелька. Не нужна
//   вторая криптобиблиотека, а подпись сеансового ключа кошельком
//   проверяется штатным verifyMessage (EIP-191).
// • Эфемерный сеансовый ключ, подписанный кошельком, вместо шифрования
//   прямо ключом кошелька: ключ кошелька вечный, и его компрометация
//   раскрыла бы весь когда-либо перехваченный эфир. Сеансовый живёт только в
//   памяти до перезапуска (forward secrecy). Подпись кошельком нужна против
//   подмены: без неё любой рядом подсунул бы свой ключ (MITM).
// • HKDF-SHA256 поверх ECDH: «сырой» общий секрет ECDH — не равномерно
//   случайный ключ; HKDF превращает его в нормальный 256-битный ключ.
//   Соль = хэш ОТСОРТИРОВАННЫХ публичных ключей: обе стороны получают одну
//   и ту же соль независимо от того, кто отправитель.
// • AES-256-GCM: шифрование с аутентификацией. Любой изменённый байт
//   ломает тег — расшифровка падает, а не выдаёт мусор. Заголовок (кто кому)
//   идёт как AAD: его видно, но подменить нельзя. Nonce 12 байт случайный —
//   при эфемерном ключе на сеанс шанс повтора ничтожен.
// • @noble/ciphers и @noble/hashes — аудированные библиотеки на чистом JS,
//   работают в Hermes без нативного кода.
// • openFrame бросает ОДНУ общую ошибку на любой сбой: по разным ошибкам
//   атакующий мог бы понять, какая проверка не прошла.
//
// End-to-end encryption for the Bluetooth mesh. Nothing readable goes over the
// air: only public keys, signatures and AES-GCM ciphertext.
//
// Each app session gets a fresh (ephemeral) secp256k1 key. Its public half is
// signed with the wallet key, so a peer can check who owns it: without that
// signature anyone in radio range could swap in their own key (MITM).
//
//   hello  = version | ephemeralPublicKey(33) | walletSignature(65)    99 bytes
//   frame  = version | senderHello(98) | recipientEphemeralKey(33)
//            | nonce(12) | AES-256-GCM(payload) incl. 16-byte tag
//
// key = HKDF-SHA256(ECDH x-coordinate, salt = SHA-256(sorted public keys))
// The header (everything before the nonce) is authenticated as AAD.

export const PROTOCOL_VERSION = 1;

const PUBLIC_KEY_LENGTH = 33;
const SIGNATURE_LENGTH = 65;
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;
export const HELLO_LENGTH = 1 + PUBLIC_KEY_LENGTH + SIGNATURE_LENGTH;
const HEADER_LENGTH = HELLO_LENGTH + PUBLIC_KEY_LENGTH;
// Keeps a single message small enough to cross BLE in reasonable time.
export const MAX_PAYLOAD_BYTES = 4096;

const KDF_INFO = toUtf8Bytes('HybridMessenger mesh v1 aes-256-gcm');

export type MeshPayload = {
  id: string;
  text: string;
  timestamp: number;
  // Recipient wallet address: stops a frame from being replayed to someone else.
  to: string;
};

export type MeshSession = {
  address: string;
  publicKey: Uint8Array;
  hello: Uint8Array;
  // Kept in memory only, for this session. Never persisted or logged.
  signingKey: SigningKey;
};

export type PeerHello = {
  address: string;
  publicKey: Uint8Array;
};

const helloMessage = (publicKey: Uint8Array) =>
  `HybridMessenger mesh session v${PROTOCOL_VERSION}:${hexlify(publicKey)}`;

const concatBytes = (...parts: Uint8Array[]): Uint8Array =>
  getBytes(concat(parts));

const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((byte, i) => byte === b[i]);

const compareBytes = (a: Uint8Array, b: Uint8Array) => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) {
      return a[i] - b[i];
    }
  }
  return a.length - b.length;
};

export const createSession = async (
  wallet: BaseWallet,
): Promise<MeshSession> => {
  const signingKey = new SigningKey(randomBytes(32));
  const publicKey = getBytes(signingKey.compressedPublicKey);
  const signature = getBytes(
    Signature.from(await wallet.signMessage(helloMessage(publicKey)))
      .serialized,
  );
  return {
    address: wallet.address,
    publicKey,
    hello: concatBytes(
      new Uint8Array([PROTOCOL_VERSION]),
      publicKey,
      signature,
    ),
    signingKey,
  };
};

const readHello = (bytes: Uint8Array): PeerHello => {
  if (bytes.length !== HELLO_LENGTH || bytes[0] !== PROTOCOL_VERSION) {
    throw new Error('Unsupported mesh hello');
  }
  const publicKey = bytes.slice(1, 1 + PUBLIC_KEY_LENGTH);
  const signature = bytes.slice(1 + PUBLIC_KEY_LENGTH);
  // Rejects keys that aren't points on the curve.
  SigningKey.computePublicKey(publicKey, true);
  // Recovers the wallet that signed this session key.
  const address = verifyMessage(helloMessage(publicKey), hexlify(signature));
  return { address, publicKey };
};

/**
 * The compressed public key of the wallet that signed a hello (33 bytes).
 * Store-and-forward relaying encrypts for this key, so a message can wait for
 * a peer whose current session key is unknown. Throws on an invalid hello.
 */
export const recoverWalletPublicKey = (bytes: Uint8Array): Uint8Array => {
  const { publicKey } = parseHello(bytes);
  const signature = bytes.slice(1 + PUBLIC_KEY_LENGTH);
  const uncompressed = SigningKey.recoverPublicKey(
    hashMessage(helloMessage(publicKey)),
    hexlify(signature),
  );
  return getBytes(SigningKey.computePublicKey(uncompressed, true));
};

/** Validates a peer's hello and returns the wallet address that owns it. */
export const parseHello = (bytes: Uint8Array): PeerHello => {
  try {
    return readHello(bytes);
  } catch {
    throw new Error('Invalid mesh hello');
  }
};

const deriveKey = (
  session: MeshSession,
  peerPublicKey: Uint8Array,
): Uint8Array => {
  const shared = getBytes(
    session.signingKey.computeSharedSecret(peerPublicKey),
  );
  const [first, second] = [session.publicKey, peerPublicKey].sort(compareBytes);
  const salt = sha256(concatBytes(first, second));
  return hkdf(sha256, shared.slice(1, 33), salt, KDF_INFO, 32);
};

/** Encrypts `payload` for `peer`. The result is safe to send in the clear. */
export const sealFrame = (
  session: MeshSession,
  peer: PeerHello,
  payload: MeshPayload,
): Uint8Array => {
  const plaintext = toUtf8Bytes(JSON.stringify(payload));
  if (plaintext.length > MAX_PAYLOAD_BYTES) {
    throw new Error('Message is too long for the mesh');
  }
  const header = concatBytes(
    new Uint8Array([PROTOCOL_VERSION]),
    session.hello.slice(1),
    peer.publicKey,
  );
  const nonce = getBytes(randomBytes(NONCE_LENGTH));
  const ciphertext = gcm(
    deriveKey(session, peer.publicKey),
    nonce,
    header,
  ).encrypt(plaintext);
  return concatBytes(header, nonce, ciphertext);
};

/**
 * Decrypts a frame addressed to this session. Throws if it was tampered with,
 * was meant for another session or wallet, or isn't valid.
 */
export const openFrame = (
  session: MeshSession,
  frame: Uint8Array,
): { from: string; payload: MeshPayload } => {
  try {
    if (
      frame.length < HEADER_LENGTH + NONCE_LENGTH + TAG_LENGTH ||
      frame[0] !== PROTOCOL_VERSION
    ) {
      throw new Error('bad frame');
    }
    const sender = readHello(
      concatBytes(
        new Uint8Array([PROTOCOL_VERSION]),
        frame.slice(1, HELLO_LENGTH),
      ),
    );
    const recipientKey = frame.slice(HELLO_LENGTH, HEADER_LENGTH);
    if (!sameBytes(recipientKey, session.publicKey)) {
      throw new Error('not for this session');
    }
    const header = frame.slice(0, HEADER_LENGTH);
    const nonce = frame.slice(HEADER_LENGTH, HEADER_LENGTH + NONCE_LENGTH);
    const ciphertext = frame.slice(HEADER_LENGTH + NONCE_LENGTH);
    const plaintext = gcm(
      deriveKey(session, sender.publicKey),
      nonce,
      header,
    ).decrypt(ciphertext);
    const payload = JSON.parse(toUtf8String(plaintext)) as MeshPayload;
    if (
      typeof payload.id !== 'string' ||
      typeof payload.text !== 'string' ||
      typeof payload.timestamp !== 'number' ||
      typeof payload.to !== 'string' ||
      payload.to.toLowerCase() !== session.address.toLowerCase()
    ) {
      throw new Error('bad payload');
    }
    return { from: sender.address, payload };
  } catch {
    // One generic error: don't tell an attacker which check failed.
    throw new Error('Could not open mesh frame');
  }
};

// --- Chunking -------------------------------------------------------------
// A BLE write carries at most MTU - 3 bytes. Frames are split into chunks:
//   frameId(4) | index(1) | count(1) | data

const CHUNK_HEADER_LENGTH = 6;
const MAX_CHUNKS = 255;
const MAX_FRAME_BYTES =
  HEADER_LENGTH + NONCE_LENGTH + TAG_LENGTH + MAX_PAYLOAD_BYTES + 64;
const REASSEMBLY_TIMEOUT_MS = 30_000;
const MAX_PENDING_FRAMES = 16;

export const chunkFrame = (
  frame: Uint8Array,
  maxWriteBytes: number,
): Uint8Array[] => {
  const dataPerChunk = maxWriteBytes - CHUNK_HEADER_LENGTH;
  if (dataPerChunk < 1) {
    throw new Error('BLE write size is too small');
  }
  const count = Math.ceil(frame.length / dataPerChunk);
  if (count > MAX_CHUNKS) {
    throw new Error('Message is too long for this connection');
  }
  const frameId = getBytes(randomBytes(4));
  return Array.from({ length: count }, (_, index) =>
    concatBytes(
      frameId,
      new Uint8Array([index, count]),
      frame.slice(index * dataPerChunk, (index + 1) * dataPerChunk),
    ),
  );
};

type PendingFrame = {
  parts: (Uint8Array | undefined)[];
  received: number;
  bytes: number;
  startedAt: number;
};

/**
 * Rebuilds frames from chunks. Bounded in count, size and age, so a nearby
 * device can't exhaust memory by sending endless partial frames.
 */
export class FrameReassembler {
  private pending = new Map<string, PendingFrame>();

  constructor(private now: () => number = Date.now) {}

  push(chunk: Uint8Array): Uint8Array | null {
    if (chunk.length <= CHUNK_HEADER_LENGTH) {
      return null;
    }
    this.dropExpired();
    const id = hexlify(chunk.slice(0, 4));
    const index = chunk[4];
    const count = chunk[5];
    if (count === 0 || index >= count) {
      return null;
    }

    let frame = this.pending.get(id);
    if (!frame) {
      if (this.pending.size >= MAX_PENDING_FRAMES) {
        const [oldest] = this.pending.keys();
        this.pending.delete(oldest);
      }
      frame = {
        parts: new Array(count),
        received: 0,
        bytes: 0,
        startedAt: this.now(),
      };
      this.pending.set(id, frame);
    }
    if (frame.parts.length !== count || frame.parts[index]) {
      return null;
    }

    const data = chunk.slice(CHUNK_HEADER_LENGTH);
    frame.bytes += data.length;
    if (frame.bytes > MAX_FRAME_BYTES) {
      this.pending.delete(id);
      return null;
    }
    frame.parts[index] = data;
    frame.received += 1;
    if (frame.received < count) {
      return null;
    }
    this.pending.delete(id);
    return concatBytes(...(frame.parts as Uint8Array[]));
  }

  private dropExpired() {
    const cutoff = this.now() - REASSEMBLY_TIMEOUT_MS;
    for (const [id, frame] of this.pending) {
      if (frame.startedAt < cutoff) {
        this.pending.delete(id);
      }
    }
  }
}
