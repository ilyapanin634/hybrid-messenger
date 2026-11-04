// A shared, in-memory "air" for the BLE mocks. Tests can load several copies
// of MeshService (jest.isolateModules) that talk to each other through it,
// and inspect every byte that was "transmitted".
//
// Each mock captures `radio.self` when it is loaded, so set it before
// requiring a device's modules.

export type RadioWrite = { from: string; to: string; bytes: Uint8Array };
export type RadioRead = { by: string; from: string; bytes: Uint8Array };

export type FakeDevice = {
  id: string;
  advertising: boolean;
  advertiseOptions?: unknown;
  values: Map<string, Uint8Array>;
  writeListeners: Set<
    (write: { characteristicUuid: string; value: string }) => void
  >;
};

export type FakeRadio = {
  self: string;
  devices: Map<string, FakeDevice>;
  writes: RadioWrite[];
  reads: RadioRead[];
  bluetoothState: string;
  mtu: number;
  // Lets a test corrupt bytes in flight.
  tamper?: (bytes: Uint8Array) => Uint8Array;
  // BleManager.onStateChange listeners (per phone); see setBluetoothState.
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

/** Switches "Bluetooth" on or off for every phone and tells their listeners. */
export const setBluetoothState = (state: 'PoweredOn' | 'PoweredOff') => {
  radio.bluetoothState = state;
  if (state === 'PoweredOff') {
    for (const device of radio.devices.values()) {
      device.advertising = false;
    }
  }
  radio.stateListeners.forEach(listener => listener(state));
};
