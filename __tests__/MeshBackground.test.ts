import { AppState, PermissionsAndroid, Platform } from 'react-native';
import { Wallet } from 'ethers';
import BackgroundService from 'react-native-background-actions';
import { radio } from '../__mocks__/fakeRadio';
import { __resetBackgroundService } from '../__mocks__/react-native-background-actions';
import {
  startBackgroundMesh,
  stopBackgroundMesh,
} from '../src/services/MeshBackgroundService';

type MeshModule = typeof import('../src/services/MeshService');

const wallet = new Wallet(Wallet.createRandom().privateKey);
const start = BackgroundService.start as jest.Mock;
const stop = BackgroundService.stop as jest.Mock;
const platform = Platform as { OS: string; Version: number };
const originalOS = platform.OS;

let appStateHandler: (next: string) => void;
let removeAppState: jest.Mock;
let check: jest.SpyInstance;

const flush = async () => {
  for (let i = 0; i < 5; i += 1) {
    await new Promise(resolve => setImmediate(resolve));
  }
};

const loadMesh = (): MeshModule => {
  radio.self = 'phone';
  let mesh!: MeshModule;
  jest.isolateModules(() => {
    jest.doMock('../src/services/WalletService', () => ({
      loadWallet: async () => wallet,
    }));
    // Общий экземпляр обёртки сервиса: изолированный модуль иначе получил бы
    // свою копию мока и тест не увидел бы его вызовов.
    jest.doMock('react-native-background-actions', () => ({
      __esModule: true,
      default: BackgroundService,
    }));
    mesh = require('../src/services/MeshService');
  });
  return mesh;
};

beforeEach(() => {
  jest.clearAllMocks();
  radio.reset();
  __resetBackgroundService();
  platform.OS = 'android';
  Object.defineProperty(Platform, 'Version', {
    configurable: true,
    value: 34,
  });
  removeAppState = jest.fn();
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((
    _: string,
    handler: (next: string) => void,
  ) => {
    appStateHandler = handler;
    return { remove: removeAppState };
  }) as never);
  jest
    .spyOn(PermissionsAndroid, 'requestMultiple')
    .mockImplementation((async (needed: string[]) =>
      Object.fromEntries(needed.map(p => [p, 'granted']))) as never);
  check = jest
    .spyOn(PermissionsAndroid, 'check')
    .mockResolvedValue(true as never);
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
  await stopBackgroundMesh();
  platform.OS = originalOS;
  jest.restoreAllMocks();
});

describe('the foreground service wrapper', () => {
  it('starts with the persistent notification for Bluetooth', async () => {
    await expect(startBackgroundMesh()).resolves.toBe(true);
    const options = start.mock.calls[0][1];
    expect(options.taskTitle).toBe('Hybrid Messenger активен');
    expect(options.foregroundServiceType).toEqual(['connectedDevice']);
  });

  it('does not start twice', async () => {
    await startBackgroundMesh();
    await startBackgroundMesh();
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('refuses without Bluetooth permissions (Android 14 would crash)', async () => {
    check.mockResolvedValue(false as never);
    await expect(startBackgroundMesh()).resolves.toBe(false);
    expect(start).not.toHaveBeenCalled();
  });

  it('reports a failed start instead of throwing', async () => {
    start.mockRejectedValueOnce(new Error('not allowed'));
    await expect(startBackgroundMesh()).resolves.toBe(false);
  });

  it('runs a quick start and stop in order', async () => {
    await Promise.all([startBackgroundMesh(), stopBackgroundMesh()]);
    expect(start.mock.invocationCallOrder[0]).toBeLessThan(
      stop.mock.invocationCallOrder[0],
    );
    expect(BackgroundService.isRunning()).toBe(false);
  });

  it('keeps the task pending until the service is stopped', async () => {
    await startBackgroundMesh();
    let finished = false;
    start.mock.calls[0][0]().then(() => {
      finished = true;
    });
    await flush();
    expect(finished).toBe(false);
  });
});

describe('MeshService and the app lifecycle on Android', () => {
  it('starts the service in the background and stops it on return', async () => {
    const mesh = loadMesh();
    await mesh.start(() => {});

    appStateHandler('background');
    await flush();
    expect(start).toHaveBeenCalledTimes(1);
    expect(radio.devices.get('phone')!.advertising).toBe(true);

    appStateHandler('active');
    await flush();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(radio.devices.get('phone')!.advertising).toBe(true);

    await mesh.stop();
  });

  it('turns the radio off when the service cannot run', async () => {
    check.mockResolvedValue(false as never);
    const mesh = loadMesh();
    await mesh.start(() => {});

    appStateHandler('background');
    await flush();

    expect(start).not.toHaveBeenCalled();
    expect(radio.devices.get('phone')!.advertising).toBe(false);
    await mesh.stop();
  });

  it('survives the permission dialog, which Android reports as background', async () => {
    check.mockResolvedValue(false as never);
    let answerDialog: (result: unknown) => void = () => {};
    (PermissionsAndroid.requestMultiple as jest.Mock).mockImplementationOnce(
      () => new Promise(resolve => (answerDialog = resolve)),
    );
    const mesh = loadMesh();
    const starting = mesh.start(() => {});
    await flush();

    appStateHandler('background');
    await flush();
    answerDialog({
      'android.permission.BLUETOOTH_SCAN': 'granted',
      'android.permission.BLUETOOTH_CONNECT': 'granted',
      'android.permission.BLUETOOTH_ADVERTISE': 'granted',
    });
    await starting;

    expect(radio.devices.get('phone')!.advertising).toBe(true);
    await mesh.stop();
  });

  it('stop() ends the service and the subscription', async () => {
    const mesh = loadMesh();
    await mesh.start(() => {});
    appStateHandler('background');
    await flush();

    await mesh.stop();

    expect(stop).toHaveBeenCalled();
    expect(removeAppState).toHaveBeenCalled();
  });

  it('does not subscribe twice', async () => {
    const mesh = loadMesh();
    await mesh.start(() => {});
    await mesh.start(() => {});
    expect(AppState.addEventListener).toHaveBeenCalledTimes(1);
    await mesh.stop();
  });
});

it('leaves iOS without the service', async () => {
  platform.OS = 'ios';
  const mesh = loadMesh();
  await mesh.start(() => {});
  expect(AppState.addEventListener).not.toHaveBeenCalled();
  await mesh.stop();
});
