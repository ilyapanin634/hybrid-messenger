import NetInfo from '@react-native-community/netinfo';
import {
  isOnline,
  isOnlineState,
  subscribeToOnline,
} from '../src/services/NetworkService';

// Сервис настраивает NetInfo при загрузке модуля.
const reachabilityCheck = (NetInfo.configure as jest.Mock).mock.calls[0]?.[0];

describe('isOnlineState', () => {
  it.each([
    [true, true, true],
    [true, null, true], // iOS с выключенными проверками reachability
    [true, false, false],
    [false, false, false],
    [false, null, false],
    [null, null, false],
  ])('connected=%s reachable=%s -> %s', (isConnected, reachable, expected) => {
    expect(
      isOnlineState({
        isConnected,
        isInternetReachable: reachable,
      } as never),
    ).toBe(expected);
  });
});

it('turns the Google reachability ping off', () => {
  expect(reachabilityCheck.reachabilityShouldRun()).toBe(false);
});

it('reads the current state', async () => {
  (NetInfo.fetch as jest.Mock).mockResolvedValueOnce({
    isConnected: false,
    isInternetReachable: false,
  });
  expect(await isOnline()).toBe(false);
});

it('reports every change as a plain boolean and can unsubscribe', () => {
  const unsubscribe = jest.fn();
  (NetInfo.addEventListener as jest.Mock).mockReturnValueOnce(unsubscribe);
  const listener = jest.fn();

  const stop = subscribeToOnline(listener);
  const push = (NetInfo.addEventListener as jest.Mock).mock.calls.at(-1)[0];
  push({ isConnected: true, isInternetReachable: true });
  push({ isConnected: false, isInternetReachable: false });

  expect(listener.mock.calls).toEqual([[true], [false]]);
  stop();
  expect(unsubscribe).toHaveBeenCalled();
});
