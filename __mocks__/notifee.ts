// Stand-in for @notifee/react-native (a native module).
export const AuthorizationStatus = {
  NOT_DETERMINED: -1,
  DENIED: 0,
  AUTHORIZED: 1,
  PROVISIONAL: 2,
};
export const AndroidImportance = { DEFAULT: 3, HIGH: 4 };
export const AndroidVisibility = { PRIVATE: 0, PUBLIC: 1, SECRET: -1 };

const notifee = {
  requestPermission: jest.fn(async () => ({
    authorizationStatus: AuthorizationStatus.AUTHORIZED,
  })),
  createChannel: jest.fn(async (channel: { id: string }) => channel.id),
  displayNotification: jest.fn(async () => 'notification-id'),
  onBackgroundEvent: jest.fn(),
};

export default notifee;
