import { JsonRpcProvider } from 'ethers';
import NetInfo from '@react-native-community/netinfo';
import {
  ENS_RPC_URLS,
  EnsResolveError,
  isEnsName,
  resolveEnsName,
} from '../src/services/EnsService';

const LOWER = '0xd8da6bf26964af9d7eed9e03e53415d37aa96045';
const CHECKSUMMED = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';

// Так ethers на самом деле сообщает о несуществующем имени (проверено на
// живых узлах): это исключение, а не null.
const notFound = () =>
  Object.assign(new Error('execution reverted'), {
    code: 'CALL_EXCEPTION',
    revert: { name: 'ResolverNotFound' },
  });
// Сбой узла тоже бывает CALL_EXCEPTION, но без данных revert.
const nodeFailure = () =>
  Object.assign(new Error('missing revert data'), {
    code: 'CALL_EXCEPTION',
    revert: null,
  });

let resolveName: jest.SpyInstance;
const urlsUsed: string[] = [];

beforeEach(() => {
  urlsUsed.length = 0;
  resolveName = jest
    .spyOn(JsonRpcProvider.prototype, 'resolveName')
    .mockImplementation(async function (this: JsonRpcProvider) {
      urlsUsed.push(this._getConnection().url);
      return LOWER;
    });
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  // Иначе restoreAllMocks сбрасывает мок NetInfo вместе со всеми, и «сеть» пропадает.
  jest.spyOn(NetInfo, 'fetch').mockResolvedValue({
    isConnected: true,
    isInternetReachable: true,
  } as never);
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('isEnsName', () => {
  it.each(['alice.eth', ' Alice.ETH ', 'pay.alice.eth'])('accepts %p', name => {
    expect(isEnsName(name)).toBe(true);
  });

  it.each(['', 'alice', 'alice.com', LOWER])('rejects %p', name => {
    expect(isEnsName(name)).toBe(false);
  });
});

describe('resolveEnsName', () => {
  it('normalizes the name and returns a checksummed address', async () => {
    await expect(resolveEnsName(' Alice.ETH ')).resolves.toEqual({
      name: 'alice.eth',
      address: CHECKSUMMED,
    });
    expect(resolveName).toHaveBeenCalledWith('alice.eth');
    expect(urlsUsed).toEqual([ENS_RPC_URLS[0]]);
  });

  it.each(['foo..eth', '.eth', 'a b.eth', 'раypal.eth'])(
    'rejects the malformed or look-alike name %p without any request',
    async name => {
      await expect(resolveEnsName(name)).rejects.toThrow('Некорректное имя');
      expect(resolveName).not.toHaveBeenCalled();
    },
  );

  it('makes no request while offline', async () => {
    jest.spyOn(NetInfo, 'fetch').mockResolvedValue({
      isConnected: false,
      isInternetReachable: false,
    } as never);

    await expect(resolveEnsName('alice.eth')).rejects.toThrow('нужен интернет');
    expect(resolveName).not.toHaveBeenCalled();
  });

  it('never allows CCIP-read redirects to arbitrary hosts', async () => {
    let ccipDisabled: boolean | undefined;
    resolveName.mockImplementation(async function (this: JsonRpcProvider) {
      ccipDisabled = this.disableCcipRead;
      return LOWER;
    });

    await resolveEnsName('alice.eth');

    expect(ccipDisabled).toBe(true);
  });

  it('uses only https endpoints, without API keys', () => {
    for (const url of ENS_RPC_URLS) {
      expect(new URL(url).protocol).toBe('https:');
      expect(new URL(url).pathname).toBe('/');
    }
  });

  it('falls back to the next endpoint when one fails', async () => {
    resolveName
      .mockRejectedValueOnce(new Error('server response 525'))
      .mockRejectedValueOnce(nodeFailure());

    await expect(resolveEnsName('alice.eth')).resolves.toMatchObject({
      address: CHECKSUMMED,
    });
    expect(resolveName).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['null', async () => null],
    [
      'ResolverNotFound',
      async () => {
        throw notFound();
      },
    ],
  ])('stops at a definitive "no such name" (%s)', async (_label, answer) => {
    resolveName.mockImplementation(answer);

    const failure = await resolveEnsName('nobody.eth').catch(e => e);

    expect(failure).toBeInstanceOf(EnsResolveError);
    expect(failure.message).toContain('nobody.eth');
    // Спрашивать остальные узлы незачем: имя уходит лишнему хосту.
    expect(resolveName).toHaveBeenCalledTimes(1);
  });

  it('reports a general failure when every endpoint is down', async () => {
    resolveName.mockRejectedValue(new Error('down'));

    await expect(resolveEnsName('alice.eth')).rejects.toThrow(
      'Не удалось проверить',
    );
    expect(resolveName).toHaveBeenCalledTimes(ENS_RPC_URLS.length);
  });

  it('moves on from an endpoint that never answers', async () => {
    jest.useFakeTimers();
    resolveName
      .mockReturnValueOnce(new Promise(() => {}))
      .mockResolvedValueOnce(LOWER);

    const result = resolveEnsName('alice.eth');
    await jest.advanceTimersByTimeAsync(9000);

    await expect(result).resolves.toMatchObject({ address: CHECKSUMMED });
  });

  it('keeps the looked-up name out of the logs', async () => {
    resolveName.mockRejectedValue(new Error('alice.eth failed'));

    await resolveEnsName('alice.eth').catch(() => {});

    expect(
      JSON.stringify((console.warn as jest.Mock).mock.calls),
    ).not.toContain('alice.eth');
  });
});
