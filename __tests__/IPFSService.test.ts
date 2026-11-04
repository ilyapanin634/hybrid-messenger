import { Buffer } from 'buffer';
import { getBytes } from 'ethers';
import * as FileSystem from 'expo-file-system/legacy';
import {
  IPFS_API_URL,
  IPFS_GATEWAY_URL,
  MAX_IPFS_FILE_BYTES,
  configureIPFS,
  decryptBytes,
  downloadDecryptedFile,
  encryptBytes,
  isValidCid,
  isValidFileKey,
  uploadEncryptedFile,
} from '../src/services/IPFSService';
import { IPFSFileCodec } from '../src/services/IPFSFileCodec';

const fs = FileSystem as unknown as {
  files: Map<string, { size: number; base64: string }>;
  writeAsStringAsync: jest.Mock;
  deleteAsync: jest.Mock;
};

const CID = 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy';
const SECRET = 'Совершенно секретный отчёт, версия 2';
const FILE_URI = 'file:///data/documents/media/1-report.pdf';

const okResponse = (body: string) => ({
  ok: true,
  status: 200,
  text: async () => body,
});

let fetchMock: jest.Mock;

beforeEach(() => {
  fs.files.clear();
  jest.clearAllMocks();
  fs.files.set(FILE_URI, {
    size: SECRET.length,
    base64: Buffer.from(SECRET, 'utf8').toString('base64'),
  });
  fetchMock = jest.fn();
  (globalThis as { fetch: unknown }).fetch = fetchMock;
});

afterEach(() => {
  configureIPFS({
    apiUrl: IPFS_API_URL,
    gatewayUrl: IPFS_GATEWAY_URL,
    authorization: undefined,
  });
});

describe('encryption', () => {
  it('round-trips and uses a fresh key and nonce every time', () => {
    const plain = new Uint8Array(Buffer.from(SECRET));
    const a = encryptBytes(plain);
    const b = encryptBytes(plain);

    expect(Buffer.from(a.data).equals(Buffer.from(b.data))).toBe(false);
    expect(Buffer.from(a.key).equals(Buffer.from(b.key))).toBe(false);
    expect(Buffer.from(a.data).includes(Buffer.from(SECRET))).toBe(false);
    expect(Buffer.from(decryptBytes(a.data, a.key)).toString()).toBe(SECRET);
  });

  it('rejects a tampered file or a wrong key with one generic error', () => {
    const { data, key } = encryptBytes(new Uint8Array(Buffer.from(SECRET)));
    const tampered = data.slice();
    tampered[20] = (tampered[20] + 1) % 256;
    const wrongKey = key.slice();
    wrongKey[0] = (wrongKey[0] + 1) % 256;

    expect(() => decryptBytes(tampered, key)).toThrow(
      'Could not decrypt the file',
    );
    expect(() => decryptBytes(data, wrongKey)).toThrow(
      'Could not decrypt the file',
    );
    expect(() => decryptBytes(new Uint8Array(3), key)).toThrow(
      'Could not decrypt the file',
    );
  });
});

describe('validation', () => {
  it('accepts only real CID shapes, so nothing can be injected into the URL', () => {
    expect(isValidCid(CID)).toBe(true);
    expect(isValidCid(`Qm${'a'.repeat(44)}`)).toBe(true);
    expect(isValidCid(`${CID}/../../etc`)).toBe(false);
    expect(isValidCid(`${CID}?x=1`)).toBe(false);
    expect(isValidCid('https://evil.example')).toBe(false);
    expect(isValidCid(42)).toBe(false);
  });

  it('accepts only 64-hex keys', () => {
    expect(isValidFileKey('a'.repeat(64))).toBe(true);
    expect(isValidFileKey('A'.repeat(64))).toBe(false);
    expect(isValidFileKey('a'.repeat(63))).toBe(false);
  });

  it('only allows https endpoints', () => {
    expect(() => configureIPFS({ apiUrl: 'http://node.example' })).toThrow(
      'https',
    );
    expect(() =>
      configureIPFS({ gatewayUrl: 'http://gateway.example' }),
    ).toThrow('https');
  });
});

describe('uploadEncryptedFile', () => {
  it('uploads only ciphertext and returns the CID and the key', async () => {
    fetchMock.mockResolvedValue(
      okResponse(`{"Name":"blob","Hash":"${CID}","Size":"80"}\n`),
    );

    const ref = await uploadEncryptedFile(FILE_URI, SECRET.length);

    expect(ref.cid).toBe(CID);
    expect(isValidFileKey(ref.key)).toBe(true);

    // What was written for upload is ciphertext that opens with the key.
    const [tempUri, uploaded] = fs.writeAsStringAsync.mock.calls[0];
    expect(tempUri.startsWith('file:///data/cache/')).toBe(true);
    const bytes = new Uint8Array(Buffer.from(uploaded, 'base64'));
    expect(Buffer.from(bytes).includes(Buffer.from(SECRET))).toBe(false);
    expect(
      Buffer.from(decryptBytes(bytes, getBytes(`0x${ref.key}`))).toString(),
    ).toBe(SECRET);

    // The key never goes to the node.
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${IPFS_API_URL}/add?cid-version=1&pin=true`);
    expect(url).not.toContain(ref.key);
    expect(JSON.stringify(init.headers)).not.toContain(ref.key);
    expect(init.method).toBe('POST');

    // The temporary ciphertext file is removed.
    expect(fs.deleteAsync).toHaveBeenCalledWith(tempUri, { idempotent: true });
  });

  it('sends the configured authorization header (no key in the code)', async () => {
    configureIPFS({ authorization: 'Basic dGVzdDp0ZXN0' });
    fetchMock.mockResolvedValue(okResponse(`{"Hash":"${CID}"}`));

    await uploadEncryptedFile(FILE_URI, SECRET.length);

    expect(fetchMock.mock.calls[0][1].headers).toEqual({
      Authorization: 'Basic dGVzdDp0ZXN0',
    });
  });

  it('sends no authorization header by default', async () => {
    fetchMock.mockResolvedValue(okResponse(`{"Hash":"${CID}"}`));

    await uploadEncryptedFile(FILE_URI, SECRET.length);

    expect(fetchMock.mock.calls[0][1].headers).toEqual({});
  });

  it('fails with the HTTP status when the node refuses (e.g. no key)', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 401,
      text: async () => 'project id required',
    });

    await expect(uploadEncryptedFile(FILE_URI, SECRET.length)).rejects.toThrow(
      'IPFS upload failed (HTTP 401)',
    );
    expect(fs.deleteAsync).toHaveBeenCalled();
  });

  it('rejects an invalid CID from the node', async () => {
    fetchMock.mockResolvedValue(okResponse('{"Hash":"../../oops"}'));

    await expect(uploadEncryptedFile(FILE_URI, SECRET.length)).rejects.toThrow(
      'invalid CID',
    );
  });

  it('refuses files over the limit before reading them', async () => {
    await expect(
      uploadEncryptedFile(FILE_URI, MAX_IPFS_FILE_BYTES + 1),
    ).rejects.toThrow('too large');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('downloadDecryptedFile', () => {
  const gatewayResponse = (data: Uint8Array, contentLength?: number) => ({
    ok: true,
    status: 200,
    headers: {
      get: (name: string) =>
        name === 'content-length' && contentLength !== undefined
          ? String(contentLength)
          : null,
    },
    arrayBuffer: async () =>
      data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
  });

  const encrypted = () => {
    const { data, key } = encryptBytes(new Uint8Array(Buffer.from(SECRET)));
    return { data, key: Buffer.from(key).toString('hex') };
  };

  it('downloads by CID from the gateway and decrypts', async () => {
    const { data, key } = encrypted();
    fetchMock.mockResolvedValue(gatewayResponse(data, data.length));

    const base64 = await downloadDecryptedFile({ cid: CID, key });

    expect(fetchMock.mock.calls[0][0]).toBe(`${IPFS_GATEWAY_URL}/${CID}`);
    expect(Buffer.from(base64, 'base64').toString()).toBe(SECRET);
  });

  it('rejects a file that was swapped or corrupted', async () => {
    const { data, key } = encrypted();
    data[data.length - 1] = (data[data.length - 1] + 1) % 256;
    fetchMock.mockResolvedValue(gatewayResponse(data, data.length));

    await expect(downloadDecryptedFile({ cid: CID, key })).rejects.toThrow(
      'Could not decrypt',
    );
  });

  it('refuses more bytes than announced', async () => {
    const { data, key } = encrypted();
    fetchMock.mockResolvedValue(gatewayResponse(data, 10_000_000));

    await expect(
      downloadDecryptedFile({ cid: CID, key }, SECRET.length),
    ).rejects.toThrow('larger than announced');

    fetchMock.mockResolvedValue(gatewayResponse(data, data.length));
    await expect(downloadDecryptedFile({ cid: CID, key }, 4)).rejects.toThrow(
      'larger than announced',
    );
  });

  it('refuses a response without content-length instead of buffering it', async () => {
    const { data, key } = encrypted();
    fetchMock.mockResolvedValue(gatewayResponse(data));

    await expect(downloadDecryptedFile({ cid: CID, key })).rejects.toThrow(
      'did not announce the file size',
    );
  });

  it('never fetches for an invalid reference', async () => {
    await expect(
      downloadDecryptedFile({ cid: 'x/../y', key: 'a'.repeat(64) }),
    ).rejects.toThrow('Invalid IPFS file reference');
    await expect(
      downloadDecryptedFile({ cid: CID, key: 'nope' }),
    ).rejects.toThrow('Invalid IPFS file reference');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails on a gateway error', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 504 });

    await expect(
      downloadDecryptedFile({ cid: CID, key: 'a'.repeat(64) }),
    ).rejects.toThrow('HTTP 504');
  });
});

describe('IPFSFileCodec', () => {
  const codec = new IPFSFileCodec();
  const file = {
    cid: CID,
    key: 'b'.repeat(64),
    name: 'report.pdf',
    mime: 'application/pdf',
    size: 2_000_000,
  };

  it('round-trips a file reference', () => {
    expect(codec.decode(codec.encode(file))).toEqual(file);
    expect(codec.contentType.typeId).toBe('ipfs-file');
  });

  it('rejects malformed content', () => {
    const encode = (value: unknown) => ({
      content: new Uint8Array(Buffer.from(JSON.stringify(value))),
    });
    expect(() => codec.decode(encode({ ...file, cid: '../x' }))).toThrow();
    expect(() => codec.decode(encode({ ...file, key: 'short' }))).toThrow();
    expect(() => codec.decode(encode({ ...file, size: -1 }))).toThrow();
    expect(() =>
      codec.decode(encode({ ...file, name: 'n'.repeat(300) })),
    ).toThrow();
  });

  it('never puts the key in the fallback text', () => {
    expect(codec.fallback(file)).toContain('report.pdf');
    expect(codec.fallback(file)).not.toContain(file.key);
  });
});
