import { NativeEventEmitter, NativeModules } from 'react-native';

// Входящие GATT-записи от react-native-multi-ble-peripheral читаем напрямую
// из нативного события. Событие 'write' у Peripheral из библиотеки не годится:
// на Android нативная часть присылает `id` строкой, а JS сравнивает его с
// числом через ===, поэтому там оно никогда не срабатывает. К тому же имена
// полей зависят от платформы (Android: service/characteristic, iOS:
// serviceUUID/...).

export type PeripheralWrite = {
  characteristicUuid: string;
  // Байты в base64.
  value: string;
  // BLE-адрес записавшего устройства. Есть только на Android: iOS-часть
  // библиотеки его не присылает.
  device?: string;
};

type NativeWriteEvent = {
  device?: string;
  characteristic?: string;
  characteristicUUID?: string;
  value?: string | null;
};

export const subscribeToWrites = (
  listener: (write: PeripheralWrite) => void,
): (() => void) => {
  const nativeModule = NativeModules.ReactNativeMultiBlePeripheral;
  if (!nativeModule) {
    throw new Error('BLE peripheral module is not linked');
  }
  const subscription = new NativeEventEmitter(nativeModule).addListener(
    'onWrite',
    (event: NativeWriteEvent) => {
      const characteristicUuid =
        event.characteristic ?? event.characteristicUUID;
      if (characteristicUuid && event.value) {
        listener({
          characteristicUuid: characteristicUuid.toLowerCase(),
          value: event.value,
          ...(event.device ? { device: event.device } : {}),
        });
      }
    },
  );
  return () => subscription.remove();
};
