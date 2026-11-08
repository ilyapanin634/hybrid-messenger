// Замена @react-native-firebase/messaging (нативный модуль).
export const AuthorizationStatus = {
  NOT_DETERMINED: -1,
  DENIED: 0,
  AUTHORIZED: 1,
  PROVISIONAL: 2,
  EPHEMERAL: 3,
};

export const getMessaging = jest.fn(() => ({ name: 'messaging' }));
export const requestPermission = jest.fn(
  async () => AuthorizationStatus.AUTHORIZED,
);
export const getToken = jest.fn(async () => 'fcm-token');
export const onMessage = jest.fn(() => jest.fn());
export const onTokenRefresh = jest.fn(() => jest.fn());
export const setBackgroundMessageHandler = jest.fn();
