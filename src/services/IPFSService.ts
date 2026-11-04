import { gcm } from '@noble/ciphers/aes';
import { Buffer } from 'buffer';
import { getBytes, hexlify, randomBytes } from 'ethers';
import * as FileSystem from 'expo-file-system/legacy';
import { readBase64 } from './MediaService';

// ─── Почему большие файлы идут через IPFS и шифруются здесь ──────────────
//
// XMTP-сообщение ограничено ~1 МБ, а своего файлового сервера у нас нет и не
// будет (политика: никаких своих серверов). IPFS — адресация по содержимому:
// файл находится по хэшу (CID) на любом шлюзе, и никто не может подменить
// содержимое под тем же CID.
//
// Почему шифруем сами, а не полагаемся на IPFS: IPFS публичен — кто знает
// CID, тот скачает файл. Поэтому в сеть уходит только шифротекст
// AES-256-GCM со случайным ключом на каждый файл, а ключ едет внутри
// сквозь-шифрованного XMTP-сообщения. GCM-тег защищает и от подмены (злой
// шлюз не может отдать другой файл).
//
// Почему fetch, а не ipfs-http-client: тот устарел и тянет Node-потоки,
// которых нет в Hermes. API узла — обычный HTTP (/api/v0/add).
//
// Почему отказ без content-length: fetch в RN не умеет читать тело
// потоком, и неизвестного размера ответ пришлось бы буферизовать целиком
// (злой или сломанный шлюз мог бы забить память).
//
// Files too large for an inline XMTP attachment go through IPFS:
//
//   1. the file is encrypted on the phone (AES-256-GCM, a fresh random key
//      per file);
//   2. only the ciphertext is uploaded to an IPFS node (`add`);
//   3. the CID and the key go to the peer inside the end-to-end encrypted
//      XMTP message (IPFSFileCodec);
//   4. the peer downloads the ciphertext from a public gateway by CID and
//      decrypts it. A wrong or tampered file fails the GCM check.
//
// The IPFS node and the gateway only ever see ciphertext and the CID. They do
// see the phone's IP address, which XMTP alone would not reveal.
//
//   data = nonce(12) | AES-256-GCM(file) incl. 16-byte tag

// Uploads need an IPFS node that accepts `add`. Infura's requires a project
// key (see configureIPFS). Nothing is hardcoded here.
export const IPFS_API_URL = 'https://ipfs.infura.io:5001/api/v0';
// Read-only public gateway, no key needed.
export const IPFS_GATEWAY_URL = 'https://dweb.link/ipfs';

// The whole file is held in memory to encrypt it (as base64 and as bytes),
// so keep it to something a phone handles comfortably.
export const MAX_IPFS_FILE_BYTES = 10 * 1024 * 1024;

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const ENCRYPTION_OVERHEAD = NONCE_BYTES + TAG_BYTES;
const REQUEST_TIMEOUT_MS = 120_000;

export type IPFSConfig = {
  apiUrl: string;
  gatewayUrl: string;
  // Sent as the Authorization header to the upload node only (for example
  // "Basic <base64 of projectId:secret>"). Kept in memory only.
  authorization?: string;
};

let config: IPFSConfig = {
  apiUrl: IPFS_API_URL,
  gatewayUrl: IPFS_GATEWAY_URL,
};

/** Points uploads and downloads at other endpoints. Both must be https. */
export const configureIPFS = (next: Partial<IPFSConfig>): void => {
  const merged = { ...config, ...next };
  if (
    !merged.apiUrl.startsWith('https://') ||
    !merged.gatewayUrl.startsWith('https://')
  ) {
    throw new Error('IPFS endpoints must use https');
  }
  config = {
    ...merged,
    apiUrl: merged.apiUrl.replace(/\/+$/, ''),
    gatewayUrl: merged.gatewayUrl.replace(/\/+$/, ''),
  };
};

export type IPFSFileRef = {
  cid: string;
  // 64 hex characters, no 0x. Travels only inside the XMTP message.
  key: string;
};

// CIDv0 (base58btc "Qm…") or CIDv1 in base32 ("b…", what `cid-version=1`
// returns). Nothing else is accepted, so a CID can't smuggle a path or query
// into the gateway URL.
const CID_FORMAT = /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{58,100})$/;
const KEY_FORMAT = /^[0-9a-f]{64}$/;

export const isValidCid = (cid: unknown): cid is string =>
  typeof cid === 'string' && CID_FORMAT.test(cid);

export const isValidFileKey = (key: unknown): key is string =>
  typeof key === 'string' && KEY_FORMAT.test(key);

/** Encrypts bytes with a fresh random key. */
export const encryptBytes = (
  plaintext: Uint8Array,
): { data: Uint8Array; key: Uint8Array } => {
  const key = getBytes(randomBytes(KEY_BYTES));
  const nonce = getBytes(randomBytes(NONCE_BYTES));
  const ciphertext = gcm(key, nonce).encrypt(plaintext);
  const data = new Uint8Array(NONCE_BYTES + ciphertext.length);
  data.set(nonce, 0);
  data.set(ciphertext, NONCE_BYTES);
  return { data, key };
};

/** Decrypts what encryptBytes made. Throws one generic error on any failure. */
export const decryptBytes = (data: Uint8Array, key: Uint8Array): Uint8Array => {
  try {
    if (key.length !== KEY_BYTES || data.length < ENCRYPTION_OVERHEAD) {
      throw new Error('bad input');
    }
    return gcm(key, data.slice(0, NONCE_BYTES)).decrypt(
      data.slice(NONCE_BYTES),
    );
  } catch {
    throw new Error('Could not decrypt the file');
  }
};

const fetchWithTimeout = async (
  url: string,
  init: RequestInit,
): Promise<Response> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
};

const tempUri = () =>
  `${FileSystem.cacheDirectory}ipfs-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}.bin`;

/**
 * Encrypts the file at `uri` and uploads only the ciphertext to the IPFS node.
 * Resolves to the CID and the key. The key is never sent to the node.
 */
export const uploadEncryptedFile = async (
  uri: string,
  size: number,
): Promise<IPFSFileRef> => {
  if (size > MAX_IPFS_FILE_BYTES) {
    throw new Error('File is too large for IPFS');
  }
  const plaintext = new Uint8Array(
    Buffer.from(await readBase64(uri), 'base64'),
  );
  if (plaintext.length === 0 || plaintext.length > MAX_IPFS_FILE_BYTES) {
    throw new Error('File is empty or too large for IPFS');
  }
  const { data, key } = encryptBytes(plaintext);

  // React Native's fetch uploads files from a URI, not from memory.
  const temp = tempUri();
  await FileSystem.writeAsStringAsync(
    temp,
    Buffer.from(data).toString('base64'),
    { encoding: 'base64' },
  );
  try {
    const form = new FormData();
    form.append('file', {
      uri: temp,
      name: 'blob',
      type: 'application/octet-stream',
    } as unknown as Blob);
    const headers: Record<string, string> = {};
    if (config.authorization) {
      headers.Authorization = config.authorization;
    }
    const response = await fetchWithTimeout(
      `${config.apiUrl}/add?cid-version=1&pin=true`,
      { method: 'POST', body: form, headers },
    );
    if (!response.ok) {
      // The status only: a response body could echo request details.
      throw new Error(`IPFS upload failed (HTTP ${response.status})`);
    }
    // `add` answers with one JSON object per line; the file's is the last.
    const lines = (await response.text()).trim().split('\n');
    const cid = (JSON.parse(lines[lines.length - 1]) as { Hash?: unknown })
      .Hash;
    if (!isValidCid(cid)) {
      throw new Error('IPFS node returned an invalid CID');
    }
    return { cid, key: hexlify(key).slice(2) };
  } finally {
    FileSystem.deleteAsync(temp, { idempotent: true }).catch(() => {});
  }
};

/**
 * Downloads a file by CID from the gateway, decrypts it and resolves to its
 * contents as base64. Refuses anything over `maxBytes` (plaintext size).
 */
export const downloadDecryptedFile = async (
  ref: IPFSFileRef,
  maxBytes: number = MAX_IPFS_FILE_BYTES,
): Promise<string> => {
  if (!isValidCid(ref.cid) || !isValidFileKey(ref.key)) {
    throw new Error('Invalid IPFS file reference');
  }
  const limit = Math.min(maxBytes, MAX_IPFS_FILE_BYTES) + ENCRYPTION_OVERHEAD;
  const response = await fetchWithTimeout(`${config.gatewayUrl}/${ref.cid}`, {
    method: 'GET',
  });
  if (!response.ok) {
    throw new Error(`IPFS download failed (HTTP ${response.status})`);
  }
  // React Native's fetch can't stream a body, so the size must be known
  // before it is read: without content-length the response is refused
  // instead of being buffered without a limit.
  const lengthHeader = response.headers.get('content-length');
  const declared = lengthHeader === null ? NaN : Number(lengthHeader);
  if (!Number.isSafeInteger(declared) || declared < 0) {
    throw new Error('IPFS gateway did not announce the file size');
  }
  if (declared > limit) {
    throw new Error('IPFS file is larger than announced');
  }
  const data = new Uint8Array(await response.arrayBuffer());
  if (data.length > limit) {
    throw new Error('IPFS file is larger than announced');
  }
  const plaintext = decryptBytes(data, getBytes(`0x${ref.key}`));
  return Buffer.from(plaintext).toString('base64');
};
