// Мок src/services/ble/peripheralEvents поверх фейкового радио.
import { deviceFor, radio } from './fakeRadio';

export type PeripheralWrite = {
  characteristicUuid: string;
  value: string;
  device?: string;
};

const SELF = radio.self;

export const subscribeToWrites = (
  listener: (write: PeripheralWrite) => void,
): (() => void) => {
  const { writeListeners } = deviceFor(SELF);
  writeListeners.add(listener);
  return () => writeListeners.delete(listener);
};
