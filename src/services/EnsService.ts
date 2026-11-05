import {
  FetchRequest,
  JsonRpcProvider,
  Network,
  ensNormalize,
  getAddress,
} from 'ethers';
import { isOnline } from './NetworkService';

// ─── ENS: имя вида alice.eth → адрес кошелька. Как устроено и почему так ──
//
// Это второе (после IPFS) намеренное исключение из правила «в сеть ходит
// только XMTP». Запрос уходит только когда пользователь сам ввёл имя .eth и
// нажал «Добавить»: фоновых запросов нет, а найденный адрес сохраняется один
// раз. Поэтому смена владельца имени не перенаправит уже начатую переписку.
//
//   • Узел RPC видит IP телефона и искомое имя. Запасной узел получает запрос,
//     только если предыдущий не ответил, а не параллельно.
//   • Ответ публичного RPC никак не проверяется криптографически: узел может
//     соврать. Поэтому экран показывает найденный адрес на подтверждение.
//   • CCIP-read выключен: иначе резолвер имени (его выбирает владелец имени)
//     мог бы заставить телефон обратиться на любой URL. Цена — имена с
//     внецепочечным резолвером не находятся.
//   • API-ключей нет: все узлы публичные.

// eth.llamarpc.com бывает недоступен (HTTP 525), поэтому узлов несколько.
export const ENS_RPC_URLS = [
  'https://eth.llamarpc.com',
  'https://ethereum-rpc.publicnode.com',
  'https://eth.drpc.org',
];

// Один resolveName — это один-два запроса к узлу.
const REQUEST_TIMEOUT_MS = 6000;
const ENDPOINT_TIMEOUT_MS = 8000;

/** Текст ошибки предназначен для показа пользователю. */
export class EnsResolveError extends Error {}

export type ResolvedEnsName = { name: string; address: string };

export const isEnsName = (input: string): boolean =>
  input.trim().toLowerCase().endsWith('.eth');

const NOT_FOUND = Symbol('ens-not-found');

// Несуществующее имя ethers сообщает не через null, а исключением с данными
// revert от ENS Universal Resolver. Обычный сбой узла тоже бывает
// CALL_EXCEPTION, но без `revert`: его нельзя считать ответом «имени нет».
const isNotFound = (error: unknown): boolean =>
  (error as { revert?: { name?: string } | null } | null)?.revert?.name ===
  'ResolverNotFound';

const withTimeout = async <T>(work: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error('ENS request timed out')),
      ENDPOINT_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([work, expired]);
  } finally {
    clearTimeout(timer);
  }
};

const queryEndpoint = async (
  url: string,
  name: string,
): Promise<string | typeof NOT_FOUND> => {
  const request = new FetchRequest(url);
  request.timeout = REQUEST_TIMEOUT_MS;
  const mainnet = Network.from('mainnet');
  // staticNetwork: не тратим запрос на eth_chainId и не запускаем опрос сети.
  // batchMaxCount: 1 — публичные узлы часто ограничивают пакетные запросы.
  const provider = new JsonRpcProvider(request, mainnet, {
    staticNetwork: mainnet,
    batchMaxCount: 1,
  });
  provider.disableCcipRead = true;
  try {
    const address = await withTimeout(provider.resolveName(name));
    return address ? getAddress(address) : NOT_FOUND;
  } catch (error) {
    if (isNotFound(error)) {
      return NOT_FOUND;
    }
    throw error;
  } finally {
    provider.destroy();
  }
};

/**
 * Адрес для имени .eth. Узлы опрашиваются по очереди: следующий — только при
 * сбое предыдущего, а ответ «такого имени нет» окончательный.
 */
export const resolveEnsName = async (
  input: string,
): Promise<ResolvedEnsName> => {
  let name: string;
  try {
    // Проверка UTS-46/ENSIP-15 отклоняет и омоглифы (кириллица вместо латиницы).
    name = ensNormalize(input.trim());
  } catch {
    throw new EnsResolveError('Некорректное имя ENS.');
  }
  if (!(await isOnline())) {
    throw new EnsResolveError(
      'Для поиска имени ENS нужен интернет. Введите адрес 0x… или подключитесь к сети.',
    );
  }

  for (const url of ENS_RPC_URLS) {
    try {
      const address = await queryEndpoint(url, name);
      if (address === NOT_FOUND) {
        throw new EnsResolveError(`Имя ${name} не найдено или не задан адрес.`);
      }
      return { name, address };
    } catch (error) {
      if (error instanceof EnsResolveError) {
        throw error;
      }
      // В лог — только причина: само имя показывает, с кем человек общается.
      console.warn('ENS endpoint failed');
    }
  }
  throw new EnsResolveError(
    'Не удалось проверить имя ENS. Попробуйте позже или введите адрес 0x….',
  );
};
