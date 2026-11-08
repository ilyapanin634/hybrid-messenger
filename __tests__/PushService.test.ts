import notifee from '@notifee/react-native';
import { readFileSync } from 'fs';
import { join } from 'path';
import { getApps } from '@react-native-firebase/app';
import {
  AuthorizationStatus,
  getMessaging,
  getToken,
  onMessage,
  onTokenRefresh,
  requestPermission,
  setBackgroundMessageHandler,
} from '@react-native-firebase/messaging';
import {
  getPushToken,
  initPush,
  registerPushBackgroundHandler,
  stopPush,
} from '../src/services/PushService';
import {
  PUSH_NOTIFICATION_ID,
  PUSH_TITLE,
} from '../src/services/NotificationService';

const display = notifee.displayNotification as jest.Mock;
const mock = (fn: unknown) => fn as jest.Mock;

// Что мог бы прислать скомпрометированный или ошибочный сервер.
const hostilePush = {
  messageId: 'id-secret',
  from: '0xSenderAddress',
  data: { text: 'Секретный текст', sender: 'Алиса', chatId: 'chat-7' },
  notification: { title: 'Алиса', body: 'Секретный текст' },
};

const expectSilentSignal = () => {
  expect(display).toHaveBeenCalledTimes(1);
  const shown = display.mock.calls[0][0];
  expect(shown.title).toBe('Новое сообщение');
  expect(shown.body).toBeUndefined();
  expect(shown.data).toBeUndefined();
  expect(shown.id).toBe(PUSH_NOTIFICATION_ID);
  const serialized = JSON.stringify(shown);
  for (const leak of [
    'Секретный',
    'Алиса',
    '0xSender',
    'chat-7',
    'id-secret',
  ]) {
    expect(serialized).not.toContain(leak);
  }
};

beforeEach(() => {
  jest.clearAllMocks();
  stopPush();
  mock(getApps).mockReturnValue([{ name: '[DEFAULT]' }]);
  mock(requestPermission).mockResolvedValue(AuthorizationStatus.AUTHORIZED);
  mock(getToken).mockResolvedValue('fcm-token');
  mock(onMessage).mockReturnValue(jest.fn());
  mock(onTokenRefresh).mockReturnValue(jest.fn());
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

it('uses the agreed notification title', () => {
  expect(PUSH_TITLE).toBe('Новое сообщение');
});

describe('without a Firebase config', () => {
  beforeEach(() => mock(getApps).mockReturnValue([]));

  it('does nothing instead of crashing', async () => {
    await expect(initPush()).resolves.toBeNull();
    expect(() => registerPushBackgroundHandler()).not.toThrow();
    expect(getMessaging).not.toHaveBeenCalled();
    expect(setBackgroundMessageHandler).not.toHaveBeenCalled();
  });

  it('survives a Firebase native module that throws', async () => {
    mock(getApps).mockImplementation(() => {
      throw new Error('native module missing');
    });
    await expect(initPush()).resolves.toBeNull();
    expect(() => registerPushBackgroundHandler()).not.toThrow();
  });
});

describe('registering for pushes', () => {
  it('asks for permission and returns the token', async () => {
    await expect(initPush()).resolves.toBe('fcm-token');
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(getPushToken()).toBe('fcm-token');
  });

  it('gets no token when permission is denied', async () => {
    mock(requestPermission).mockResolvedValue(AuthorizationStatus.DENIED);
    await expect(initPush()).resolves.toBeNull();
    expect(getToken).not.toHaveBeenCalled();
    expect(onMessage).not.toHaveBeenCalled();
  });

  it('subscribes only once across repeated calls', async () => {
    await initPush();
    await initPush();
    expect(onMessage).toHaveBeenCalledTimes(1);
    expect(onTokenRefresh).toHaveBeenCalledTimes(1);
  });

  it('retries after a failed attempt and never logs the token', async () => {
    const warn = console.warn as jest.Mock;
    mock(getToken).mockRejectedValueOnce(new Error('SERVICE_NOT_AVAILABLE'));
    await expect(initPush()).resolves.toBeNull();
    await expect(initPush()).resolves.toBe('fcm-token');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('fcm-token');
  });

  it('keeps the refreshed token', async () => {
    await initPush();
    mock(onTokenRefresh).mock.calls[0][1]('new-token');
    expect(getPushToken()).toBe('new-token');
  });

  it('unsubscribes and forgets the token on stop', async () => {
    const offMessage = jest.fn();
    const offRefresh = jest.fn();
    mock(onMessage).mockReturnValue(offMessage);
    mock(onTokenRefresh).mockReturnValue(offRefresh);
    await initPush();

    stopPush();

    expect(offMessage).toHaveBeenCalled();
    expect(offRefresh).toHaveBeenCalled();
    expect(getPushToken()).toBeNull();
  });
});

describe('a push is only a silent signal', () => {
  it('shows nothing from the payload in the foreground', async () => {
    await initPush();
    await mock(onMessage).mock.calls[0][1](hostilePush);
    expectSilentSignal();
  });

  it('shows nothing from the payload in the background', async () => {
    registerPushBackgroundHandler();
    await mock(setBackgroundMessageHandler).mock.calls[0][1](hostilePush);
    expectSilentSignal();
  });

  it('does not ask for permission from the background handler', async () => {
    registerPushBackgroundHandler();
    await mock(setBackgroundMessageHandler).mock.calls[0][1](hostilePush);
    expect(notifee.requestPermission).not.toHaveBeenCalled();
  });

  it('never throws when the notification fails', async () => {
    display.mockRejectedValueOnce(new Error('no channel'));
    registerPushBackgroundHandler();
    await expect(
      mock(setBackgroundMessageHandler).mock.calls[0][1](hostilePush),
    ).resolves.toBeUndefined();
  });
});

describe('native configuration', () => {
  const read = (path: string) =>
    readFileSync(join(__dirname, '..', path), 'utf8');

  it('registers the background handler at startup', () => {
    expect(read('index.js')).toContain('registerPushBackgroundHandler();');
  });

  it('adds the Google services plugin only when the config exists', () => {
    expect(read('android/build.gradle')).toContain(
      'com.google.gms:google-services:',
    );
    expect(read('android/app/build.gradle')).toMatch(
      /if \(file\("google-services\.json"\)\.exists\(\)\) \{\s+apply plugin: "com\.google\.gms\.google-services"/,
    );
  });

  it('declares the foreground service for Bluetooth', () => {
    const manifest = read('android/app/src/main/AndroidManifest.xml');
    expect(manifest).toContain(
      'android.permission.FOREGROUND_SERVICE_CONNECTED_DEVICE',
    );
    expect(manifest).toMatch(
      /RNBackgroundActionsTask"\s+android:foregroundServiceType="connectedDevice"/,
    );
  });

  it('declares the iOS background modes', () => {
    const plist = read('ios/HybridMessenger/Info.plist');
    const modes = plist.split('<key>UIBackgroundModes</key>')[1] ?? '';
    for (const mode of [
      'bluetooth-central',
      'bluetooth-peripheral',
      'remote-notification',
    ]) {
      expect(modes.split('</array>')[0]).toContain(`<string>${mode}</string>`);
    }
  });
});
