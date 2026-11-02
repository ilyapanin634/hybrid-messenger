// Peripheral-role mock of react-native-multi-ble-peripheral on top of the fake
// radio.
import { EventEmitter } from 'events';
import { deviceFor, radio } from './fakeRadio';

export enum Property {
  READ = 2,
  WRITE_NO_RESPONSE = 4,
  WRITE = 8,
}

export enum Permission {
  READABLE = 0x01,
  WRITEABLE = 0x10,
}

export enum AdvertiseMode {
  LOW_LATENCY = 0,
  LOW_POWER = 1,
  BALANCED = 2,
}

const SELF = radio.self;

export default class Peripheral extends EventEmitter {
  readonly device = deviceFor(SELF);

  constructor() {
    super();
    setImmediate(() => this.emit('ready'));
  }

  addService = jest.fn(async () => {});
  addCharacteristic = jest.fn(async () => {});

  updateValue = jest.fn(
    async (_service: string, characteristic: string, value: Buffer) => {
      this.device.values.set(
        characteristic.toLowerCase(),
        new Uint8Array(value),
      );
    },
  );

  startAdvertising = jest.fn(async (options: unknown) => {
    this.device.advertiseOptions = options;
    this.device.advertising = true;
  });

  stopAdvertising = jest.fn(async () => {
    this.device.advertising = false;
  });

  destroy = jest.fn(async () => {});
}
