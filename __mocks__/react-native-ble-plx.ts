// Мок react-native-ble-plx в роли central поверх фейкового радио.
import { Buffer } from 'buffer';
import { radio } from './fakeRadio';

export enum State {
  PoweredOn = 'PoweredOn',
  PoweredOff = 'PoweredOff',
}

const SELF = radio.self;

const peer = (id: string) => {
  const device = radio.devices.get(id);
  if (!device || !device.advertising) {
    throw new Error(`Device ${id} is not reachable`);
  }
  return device;
};

export class BleManager {
  readonly self = SELF;

  state = jest.fn(async () => radio.bluetoothState);

  onStateChange = jest.fn((listener: (state: string) => void) => {
    radio.stateListeners.add(listener);
    return { remove: () => radio.stateListeners.delete(listener) };
  });

  startDeviceScan = jest.fn(
    async (
      _uuids: string[] | null,
      _options: unknown,
      listener: (error: Error | null, device: { id: string } | null) => void,
    ) => {
      const nearby = [...radio.devices.values()].filter(
        device => device.advertising && device.id !== this.self,
      );
      for (const device of nearby) {
        await Promise.resolve();
        listener(null, { id: device.id });
      }
    },
  );

  stopDeviceScan = jest.fn(async () => {});

  connectToDevice = jest.fn(async (id: string) => {
    peer(id);
    return { id, mtu: radio.mtu };
  });

  discoverAllServicesAndCharacteristicsForDevice = jest.fn(
    async (id: string) => ({ id }),
  );

  readCharacteristicForDevice = jest.fn(
    async (id: string, _service: string, characteristic: string) => {
      const bytes =
        peer(id).values.get(characteristic.toLowerCase()) ?? new Uint8Array();
      radio.reads.push({ by: this.self, from: id, bytes });
      return { value: Buffer.from(bytes).toString('base64') };
    },
  );

  writeCharacteristicWithoutResponseForDevice = jest.fn(
    async (
      id: string,
      _service: string,
      characteristic: string,
      value: string,
    ) => {
      const target = peer(id);
      let bytes: Uint8Array = new Uint8Array(Buffer.from(value, 'base64'));
      if (bytes.length > radio.mtu - 3) {
        throw new Error('Write exceeds MTU');
      }
      radio.writes.push({ from: this.self, to: id, bytes });
      bytes = radio.tamper ? radio.tamper(bytes) : bytes;
      const delivered = Buffer.from(bytes).toString('base64');
      target.writeListeners.forEach(listener =>
        listener({
          characteristicUuid: characteristic.toLowerCase(),
          value: delivered,
          ...(radio.hideWriter ? {} : { device: this.self }),
        }),
      );
      return { id };
    },
  );

  cancelDeviceConnection = jest.fn(async (id: string) => ({ id }));
}
