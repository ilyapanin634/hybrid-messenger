import { NativeEventEmitter, NativeModules } from 'react-native';

// Incoming GATT writes from react-native-multi-ble-peripheral, read straight
// from the native event. We don't use the library's Peripheral 'write' event:
// on Android the native side sends `id` as a string while the JS compares it
// to a number with ===, so that event never fires there. The field names also
// differ by platform (Android: service/characteristic, iOS: serviceUUID/...).

export type PeripheralWrite = {
  characteristicUuid: string;
  // Base64-encoded bytes.
  value: string;
};

type NativeWriteEvent = {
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
        });
      }
    },
  );
  return () => subscription.remove();
};
