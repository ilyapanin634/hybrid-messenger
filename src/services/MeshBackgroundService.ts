import { PermissionsAndroid, Platform } from 'react-native';
import BackgroundService from 'react-native-background-actions';

// Android замораживает JS и радио свёрнутого приложения. Foreground service с
// постоянным уведомлением не даёт этого сделать, пока Bluetooth Mesh работает.
//
// Тип connectedDevice — единственный подходящий: у dataSync на Android 15
// лимит 6 часов в сутки, а shortService живёт минуты.

const TASK_OPTIONS = {
  taskName: 'HybridMessengerMesh',
  taskTitle: 'Hybrid Messenger активен',
  taskDesc: 'Bluetooth Mesh работает в фоне',
  taskIcon: { name: 'ic_launcher', type: 'mipmap' },
  foregroundServiceType: ['connectedDevice' as const],
};

// Сервис жив, пока задача не завершена. Работу делают таймеры и BLE-колбэки
// MeshService, поэтому задача просто ждёт, пока сервис не остановят.
const keepAlive = (): Promise<void> => new Promise(() => {});

// Быстрое сворачивание и разворачивание: запуск и остановка не должны обгонять
// друг друга, иначе сервис остался бы работать на открытом приложении.
let queue: Promise<unknown> = Promise.resolve();

const enqueue = <T>(job: () => Promise<T>): Promise<T> => {
  const result = queue.then(job);
  queue = result.catch(() => {});
  return result;
};

// Android 14+ бросает SecurityException при старте сервиса connectedDevice без
// этих разрешений, причём в нативном коде, где JS его уже не поймает.
const hasBluetoothPermissions = async (): Promise<boolean> => {
  if (Number(Platform.Version) < 31) {
    return true;
  }
  const { PERMISSIONS } = PermissionsAndroid;
  const granted = await Promise.all(
    [
      PERMISSIONS.BLUETOOTH_SCAN,
      PERMISSIONS.BLUETOOTH_CONNECT,
      PERMISSIONS.BLUETOOTH_ADVERTISE,
    ].map(permission => PermissionsAndroid.check(permission)),
  );
  return granted.every(Boolean);
};

/**
 * Запускает сервис. Возвращает, работает ли он. Запускать сразу при уходе в
 * фон: позже Android 12+ откажет в старте foreground service. Не бросает.
 */
export const startBackgroundMesh = (): Promise<boolean> =>
  enqueue(async () => {
    if (BackgroundService.isRunning()) {
      return true;
    }
    if (!(await hasBluetoothPermissions())) {
      return false;
    }
    await BackgroundService.start(keepAlive, TASK_OPTIONS);
    return true;
  }).catch(() => {
    console.warn('Could not start the background mesh service');
    return false;
  });

/** Останавливает сервис и убирает постоянное уведомление. Не бросает. */
export const stopBackgroundMesh = (): Promise<void> =>
  enqueue(async () => {
    if (BackgroundService.isRunning()) {
      await BackgroundService.stop();
    }
  }).catch(() => console.warn('Could not stop the background mesh service'));
