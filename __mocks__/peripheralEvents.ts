// Mock of src/services/ble/peripheralEvents on top of the fake radio.
import { deviceFor, radio } from './fakeRadio';

export type PeripheralWrite = { characteristicUuid: string; value: string };

const SELF = radio.self;

export const subscribeToWrites = (
  listener: (write: PeripheralWrite) => void,
): (() => void) => {
  const { writeListeners } = deviceFor(SELF);
  writeListeners.add(listener);
  return () => writeListeners.delete(listener);
};
