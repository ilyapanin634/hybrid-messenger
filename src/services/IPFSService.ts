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
// Порядок для файлов, которые не влезают во inline-вложение XMTP:
//
//   1. файл шифруется на телефоне (AES-256-GCM, новый случайный ключ на
//      каждый файл);
//   2. на IPFS-узел (`add`) загружается только шифротекст;
//   3. CID и ключ уходят собеседнику внутри сквозь-шифрованного
//      XMTP-сообщения (IPFSFileCodec);
//   4. собеседник скачивает шифротекст с публичного шлюза по CID и
//      расшифровывает. Чужой или испорченный файл не пройдёт проверку GCM.
//
// Узел и шлюз видят только шифротекст и CID. Зато они видят IP-адрес
// телефона, чего при одном XMTP не было бы.
//
//   data = nonce(12) | AES-256-GCM(file) вместе с 16-байтным тегом

// Для загрузки нужен IPFS-узел, принимающий `add`. Узлу Infura нужен ключ
// проекта (см. configureIPFS). Здесь ничего не зашито.
export const IPFS_API_URL = 'https://ipfs.infura.io:5001/api/v0';
// Публичный шлюз только для чтения, ключ не нужен.
export const IPFS_GATEWAY_URL = 'https://dweb.link/ipfs';

// Для шифрования файл целиком держится в памяти (и как base64, и как байты),
// поэтому ограничиваем размером, с которым телефон справится спокойно.
export const MAX_IPFS_FILE_BYTES = 10 * 1024 * 1024;

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const ENCRYPTION_OVERHEAD = NONCE_BYTES + TAG_BYTES;
const REQUEST_TIMEOUT_MS = 120_000;

export type IPFSConfig = {
  apiUrl: string;
  gatewayUrl: string;
  // Уходит заголовком Authorization только на узел загрузки (например,
  // "Basic <base64 от projectId:secret>"). Хранится только в памяти.
  authorization?: string;
};

let config: IPFSConfig = {
  apiUrl: IPFS_API_URL,
  gatewayUrl: IPFS_GATEWAY_URL,
};

/**
 * Переключает загрузку и скачивание на другие адреса. Оба должны быть https.
 */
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
  // 64 hex-символа без 0x. Передаётся только внутри XMTP-сообщения.
  key: string;
};

// CIDv0 (base58btc "Qm…") или CIDv1 в base32 ("b…", его отдаёт
// `cid-version=1`). Больше ничего не принимаем, чтобы через CID нельзя было
// протащить путь или query в URL шлюза.
const CID_FORMAT = /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{58,100})$/;
const KEY_FORMAT = /^[0-9a-f]{64}$/;

export const isValidCid = (cid: unknown): cid is string =>
  typeof cid === 'string' && CID_FORMAT.test(cid);

export const isValidFileKey = (key: unknown): key is string =>
  typeof key === 'string' && KEY_FORMAT.test(key);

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

/** Расшифровывает результат encryptBytes. На любой сбой — одна общая ошибка. */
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
 * Шифрует файл по `uri` и загружает на IPFS-узел только шифротекст.
 * Возвращает CID и ключ. Ключ на узел не отправляется никогда.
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

  // fetch в React Native загружает файлы по URI, а не из памяти.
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
      // Только статус: тело ответа может повторять детали запроса.
      throw new Error(`IPFS upload failed (HTTP ${response.status})`);
    }
    // `add` отвечает JSON-объектом на строку, наш файл — в последней.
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
 * Скачивает файл по CID со шлюза, расшифровывает и возвращает содержимое в
 * base64. Отказывается от всего, что больше `maxBytes` (размер открытого
 * текста).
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
  // fetch в React Native не читает тело потоком, поэтому размер нужно знать
  // заранее: ответ без content-length отклоняем, а не буферизуем без предела.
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
