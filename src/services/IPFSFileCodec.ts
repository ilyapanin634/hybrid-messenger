import { Buffer } from 'buffer';
import { isValidCid, isValidFileKey } from './IPFSService';

// Зашифрованный файл в IPFS (см. IPFSService). В XMTP-сообщении едут только
// CID, ключ расшифровки и то, что нужно чату для показа файла. Само сообщение
// XMTP шифрует end-to-end, так что ключ видят только двое участников диалога.
// Клиенты, не знающие этот тип, показывают `fallback`, а в нём ключа нет.

export type IPFSFile = {
  cid: string;
  key: string;
  name: string;
  mime: string;
  size: number;
};

export const IPFS_FILE_TYPE = {
  authorityId: 'hybridmessenger.app',
  typeId: 'ipfs-file',
  versionMajor: 1,
  versionMinor: 0,
};

export const IPFS_FILE_TYPE_ID = 'hybridmessenger.app/ipfs-file:1.0';

const MAX_NAME_LENGTH = 255;
const MAX_MIME_LENGTH = 129;

export class IPFSFileCodec {
  contentType = IPFS_FILE_TYPE;

  encode(content: IPFSFile) {
    return {
      type: IPFS_FILE_TYPE,
      parameters: {},
      content: new Uint8Array(Buffer.from(JSON.stringify(content), 'utf8')),
    };
  }

  decode(encoded: { content: Uint8Array }): IPFSFile {
    const parsed = JSON.parse(Buffer.from(encoded.content).toString('utf8'));
    if (
      !isValidCid(parsed?.cid) ||
      !isValidFileKey(parsed.key) ||
      typeof parsed.name !== 'string' ||
      parsed.name.length > MAX_NAME_LENGTH ||
      typeof parsed.mime !== 'string' ||
      parsed.mime.length > MAX_MIME_LENGTH ||
      !Number.isSafeInteger(parsed.size) ||
      parsed.size <= 0
    ) {
      throw new Error('Malformed message');
    }
    return {
      cid: parsed.cid,
      key: parsed.key,
      name: parsed.name,
      mime: parsed.mime,
      size: parsed.size,
    };
  }

  fallback(content: IPFSFile): string {
    return `Файл «${content.name}» (зашифрован, IPFS)`;
  }

  shouldPush(): boolean {
    return true;
  }
}
