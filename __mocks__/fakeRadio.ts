// Общий «эфир» в памяти для BLE-моков. Тесты могут загрузить несколько копий
// MeshService (jest.isolateModules), которые общаются через него, и проверить
// каждый «переданный» байт.
//
// Каждый мок запоминает `radio.self` в момент загрузки, поэтому выставляй его
// до require модулей очередного устройства.

export type RadioWrite = { from: string; to: string; bytes: Uint8Array };
export type RadioRead = { by: string; from: string; bytes: Uint8Array };

export type FakeDevice = {
  id: string;
  advertising: boolean;
  advertiseOptions?: unknown;
  values: Map<string, Uint8Array>;
  writeListeners: Set<
    (write: {
      characteristicUuid: string;
      value: string;
      device?: string;
    }) => void
  >;
};

export type FakeRadio = {
  self: string;
  devices: Map<string, FakeDevice>;
  writes: RadioWrite[];
  reads: RadioRead[];
  bluetoothState: string;
  mtu: number;
  // Позволяет тесту портить байты на лету.
  tamper?: (bytes: Uint8Array) => Uint8Array;
  // iOS не сообщает, какое устройство записало данные.
  hideWriter?: boolean;
  // Слушатели BleManager.onStateChange (по каждому телефону); см. setBluetoothState.
  stateListeners: Set<(state: string) => void>;
  reset: () => void;
};

const holder = globalThis as { __fakeRadio?: FakeRadio };

export const radio: FakeRadio = (holder.__fakeRadio ??= {
  self: 'device-under-test',
  devices: new Map(),
  writes: [],
  reads: [],
  bluetoothState: 'PoweredOn',
  mtu: 185,
  stateListeners: new Set(),
  reset() {
    this.self = 'device-under-test';
    this.devices.clear();
    this.writes = [];
    this.reads = [];
    this.bluetoothState = 'PoweredOn';
    this.mtu = 185;
    this.tamper = undefined;
    this.hideWriter = undefined;
    this.stateListeners.clear();
  },
});

export const deviceFor = (id: string): FakeDevice => {
  let device = radio.devices.get(id);
  if (!device) {
    device = {
      id,
      advertising: false,
      values: new Map(),
      writeListeners: new Set(),
    };
    radio.devices.set(id, device);
  }
  return device;
};

/** Включает или выключает «Bluetooth» у всех телефонов и оповещает их слушателей. */
export const setBluetoothState = (state: 'PoweredOn' | 'PoweredOff') => {
  radio.bluetoothState = state;
  if (state === 'PoweredOff') {
    for (const device of radio.devices.values()) {
      device.advertising = false;
    }
  }
  radio.stateListeners.forEach(listener => listener(state));
};
