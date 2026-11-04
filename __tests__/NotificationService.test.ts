import { AppState, Platform } from 'react-native';
import notifee from '@notifee/react-native';
import {
  CHANNEL_ID,
  initNotifications,
  notificationTitle,
  notifyNewMessage,
  registerNotificationBackgroundHandler,
  resetNotificationsForTests,
} from '../src/services/NotificationService';

const notifeeMock = notifee as unknown as {
  requestPermission: jest.Mock;
  createChannel: jest.Mock;
  displayNotification: jest.Mock;
  onBackgroundEvent: jest.Mock;
};

const setAppState = (state: string) => {
  (AppState as { currentState: unknown }).currentState = state;
};

beforeEach(() => {
  jest.clearAllMocks();
  resetNotificationsForTests();
  notifeeMock.requestPermission.mockResolvedValue({ authorizationStatus: 1 });
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  setAppState('background');
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('notifyNewMessage', () => {
  it('shows "Новое сообщение от <name>" with no message text', async () => {
    await notifyNewMessage('chat-7', 'Alice');

    expect(notifeeMock.displayNotification).toHaveBeenCalledTimes(1);
    const [notification] = notifeeMock.displayNotification.mock.calls[0];
    expect(notification.title).toBe('Новое сообщение от Alice');
    // Тело не задаётся: текст сообщения не покидает приложение.
    expect(notification.body).toBeUndefined();
    expect(notification.subtitle).toBeUndefined();
    expect(notification.id).toBe('chat-chat-7');
    expect(notification.android).toMatchObject({
      channelId: CHANNEL_ID,
      visibility: 0, // PRIVATE
      pressAction: { id: 'default' },
    });
  });

  it('shows nothing while the app is on screen', async () => {
    setAppState('active');

    await notifyNewMessage('chat-7', 'Alice');

    expect(notifeeMock.displayNotification).not.toHaveBeenCalled();
  });

  it('also notifies while iOS is inactive (app not on screen)', async () => {
    setAppState('inactive');

    await notifyNewMessage('chat-7', 'Alice');

    expect(notifeeMock.displayNotification).toHaveBeenCalledTimes(1);
  });

  it('shows nothing when the user refused notifications', async () => {
    notifeeMock.requestPermission.mockResolvedValue({ authorizationStatus: 0 });

    await notifyNewMessage('chat-7', 'Alice');

    expect(notifeeMock.displayNotification).not.toHaveBeenCalled();
  });

  it('never throws when the native module fails', async () => {
    notifeeMock.displayNotification.mockRejectedValueOnce(new Error('boom'));

    await expect(notifyNewMessage('chat-7', 'Alice')).resolves.toBeUndefined();
  });

  it('asks for permission only once', async () => {
    await notifyNewMessage('a', 'Alice');
    await notifyNewMessage('b', 'Bob');

    expect(notifeeMock.requestPermission).toHaveBeenCalledTimes(1);
    expect(notifeeMock.displayNotification).toHaveBeenCalledTimes(2);
  });
});

describe('notificationTitle', () => {
  it('strips control characters and cuts long names', () => {
    expect(notificationTitle('Al\nice\u0007')).toBe(
      'Новое сообщение от Al ice',
    );
    const title = notificationTitle('x'.repeat(500));
    expect(title.length).toBeLessThanOrEqual('Новое сообщение от '.length + 64);
    expect(title.endsWith('…')).toBe(true);
  });

  it('has a fallback for an empty name', () => {
    expect(notificationTitle('   ')).toBe('Новое сообщение от контакта');
  });
});

describe('initNotifications', () => {
  it('creates the Android channel once permission is granted', async () => {
    const os = Platform.OS;
    (Platform as { OS: string }).OS = 'android';
    try {
      await expect(initNotifications()).resolves.toBe(true);
      expect(notifeeMock.createChannel).toHaveBeenCalledWith(
        expect.objectContaining({ id: CHANNEL_ID, visibility: 0 }),
      );
    } finally {
      (Platform as { OS: string }).OS = os;
    }
  });

  it('resolves false (and can retry) when the request fails', async () => {
    notifeeMock.requestPermission.mockRejectedValueOnce(new Error('no'));

    await expect(initNotifications()).resolves.toBe(false);
    await expect(initNotifications()).resolves.toBe(true);
  });
});

it('registers a background event handler', () => {
  registerNotificationBackgroundHandler();
  expect(notifeeMock.onBackgroundEvent).toHaveBeenCalledWith(
    expect.any(Function),
  );
});
