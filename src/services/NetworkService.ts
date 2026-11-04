import NetInfo, {
  useNetInfo,
  type NetInfoState,
} from '@react-native-community/netinfo';

// По умолчанию NetInfo проверяет доступ в интернет запросом к
// clients3.google.com (на iOS всегда). Приложение не должно ходить никуда,
// кроме XMTP, поэтому доверяем отчёту самой ОС о подключении.
NetInfo.configure({ reachabilityShouldRun: () => false });

/**
 * Без проверок reachability iOS отдаёт здесь `null`, поэтому верим isConnected.
 */
export const isOnlineState = (
  state: Pick<NetInfoState, 'isConnected' | 'isInternetReachable'>,
): boolean => state.isConnected === true && state.isInternetReachable !== false;

export const isOnline = async (): Promise<boolean> =>
  isOnlineState(await NetInfo.fetch());

/**
 * Вызывает `listener` сразу с текущим состоянием и потом на каждое изменение.
 */
export const subscribeToOnline = (
  listener: (online: boolean) => void,
): (() => void) =>
  NetInfo.addEventListener(state => listener(isOnlineState(state)));

export const useIsOnline = (): boolean => isOnlineState(useNetInfo());
