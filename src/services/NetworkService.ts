import NetInfo, {
  useNetInfo,
  type NetInfoState,
} from '@react-native-community/netinfo';

// By default NetInfo pings clients3.google.com to confirm internet access (on
// iOS it always does). The app must not talk to anything except XMTP, so rely
// on the OS's own connectivity report instead.
NetInfo.configure({ reachabilityShouldRun: () => false });

/** With reachability checks off, iOS reports `null` here: trust isConnected. */
export const isOnlineState = (
  state: Pick<NetInfoState, 'isConnected' | 'isInternetReachable'>,
): boolean => state.isConnected === true && state.isInternetReachable !== false;

export const isOnline = async (): Promise<boolean> =>
  isOnlineState(await NetInfo.fetch());

/** Calls `listener` with the current state and again on every change. */
export const subscribeToOnline = (
  listener: (online: boolean) => void,
): (() => void) =>
  NetInfo.addEventListener(state => listener(isOnlineState(state)));

export const useIsOnline = (): boolean => isOnlineState(useNetInfo());
