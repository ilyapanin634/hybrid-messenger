import { PermissionsAndroid, Platform } from 'react-native';
import { BleManager, State } from 'react-native-ble-plx';
import Peripheral, {
  AdvertiseMode,
  Permission,
  Property,
} from 'react-native-multi-ble-peripheral';
import { Buffer } from 'buffer';
import { getBytes, concat } from 'ethers';
import { loadWallet } from './WalletService';
import {
  FrameReassembler,
  HELLO_LENGTH,
  chunkFrame,
  createSession,
  openFrame,
  parseHello,
  sealFrame,
  type MeshSession,
  type PeerHello,
} from './MeshCrypto';
import { subscribeToWrites } from './ble/peripheralEvents';

// Offline transport between nearby phones running this app.
//
// Every phone is both:
// - a peripheral (react-native-multi-ble-peripheral): advertises SERVICE_UUID,
//   serves its signed session hello and accepts encrypted frames on INBOX;
// - a central (react-native-ble-plx): scans for SERVICE_UUID, reads each
//   device's hello to learn which wallet it belongs to, and writes the
//   encrypted frame to the recipient's INBOX.
//
// Only ciphertext, public keys and signatures go over the air (MeshCrypto).
// Works while the app is in the foreground; there is no background mode yet.

export const SERVICE_UUID = 'aff08787-3615-4d11-8555-bfc7b4fdaa89';
// The 99-byte hello is split over five characteristics of at most 20 bytes,
// so every read fits in one packet even at the minimum MTU (23). The peripheral
// library mishandles long (offset) reads on Android.
export const HELLO_UUIDS = [
  '287fc10a-b835-41fa-a8d8-ffd19dec35a8',
  'e84fd43d-a15a-41d2-bd19-0467342ef824',
  '3761677b-7d61-486c-a2d0-f77df15d17c2',
  '032660ad-1419-4d79-9ac9-fa879bfab38f',
  'c389ae7f-27f1-47b0-bba0-8eab203db9c9',
];
export const INBOX_UUID = '5220934f-26cd-4f71-b23b-094cddbae966';
const HELLO_PART_BYTES = 20;

const SCAN_TIMEOUT_MS = 15_000;
const CONNECT_TIMEOUT_MS = 8_000;
const REQUESTED_MTU = 185;
const ATT_HEADER_BYTES = 3;

export type IncomingMeshMessage = {
  from: string;
  id: string;
  text: string;
  timestamp: number;
};

export type OutgoingMeshMessage = {
  id: string;
  text: string;
  timestamp: number;
};

let session: Promise<MeshSession> | null = null;
let manager: BleManager | null = null;
let peripheral: Peripheral | null = null;
let stopListening: (() => void) | null = null;
let sendQueue: Promise<unknown> = Promise.resolve();

const getSession = (): Promise<MeshSession> => {
  if (!session) {
    session = loadWallet().then(createSession);
    session.catch(() => {
      session = null;
    });
  }
  return session;
};

const getManager = (): BleManager => {
  manager ??= new BleManager();
  return manager;
};

const ensurePermissions = async (): Promise<void> => {
  if (Platform.OS !== 'android') {
    // iOS asks for Bluetooth access itself, using Info.plist's description.
    return;
  }
  const { PERMISSIONS, RESULTS } = PermissionsAndroid;
  const needed =
    Number(Platform.Version) >= 31
      ? [
          PERMISSIONS.BLUETOOTH_SCAN,
          PERMISSIONS.BLUETOOTH_CONNECT,
          PERMISSIONS.BLUETOOTH_ADVERTISE,
        ]
      : // Android 11 and older require location access to scan for BLE.
        [PERMISSIONS.ACCESS_FINE_LOCATION];
  const result = await PermissionsAndroid.requestMultiple(needed);
  if (!needed.every(permission => result[permission] === RESULTS.GRANTED)) {
    throw new Error('Bluetooth permission was not granted');
  }
};

const ensurePoweredOn = async (ble: BleManager): Promise<void> => {
  if ((await ble.state()) !== State.PoweredOn) {
    throw new Error('Bluetooth is off');
  }
};

const fromBase64 = (value: string): Uint8Array =>
  new Uint8Array(Buffer.from(value, 'base64'));

const toBase64 = (bytes: Uint8Array): string =>
  Buffer.from(bytes).toString('base64');

const waitUntilReady = (device: Peripheral): Promise<void> =>
  new Promise((resolve, reject) => {
    device.once('ready', () => resolve());
    device.once('error', (error: Error) => reject(error));
  });

let starting: Promise<void> | null = null;
// Bumped by stop(), so a start that is still awaiting permissions or the
// radio notices it was cancelled and does not begin advertising afterwards.
let epoch = 0;

/**
 * Makes this phone visible to nearby users and starts accepting encrypted
 * messages. Safe to call more than once: calls while a start is in progress
 * share it.
 */
export const start = (
  onMessage: (message: IncomingMeshMessage) => void,
): Promise<void> => {
  if (peripheral) {
    return Promise.resolve();
  }
  if (!starting) {
    const attempt: Promise<void> = startPeripheral(onMessage).finally(() => {
      if (starting === attempt) {
        starting = null;
      }
    });
    starting = attempt;
  }
  return starting;
};

const startPeripheral = async (
  onMessage: (message: IncomingMeshMessage) => void,
): Promise<void> => {
  const startedAt = epoch;
  await ensurePermissions();
  const own = await getSession();
  if (startedAt !== epoch) {
    return;
  }

  const device = new Peripheral();
  peripheral = device;
  try {
    await waitUntilReady(device);
    await device.addService(SERVICE_UUID, true);
    for (const [index, uuid] of HELLO_UUIDS.entries()) {
      await device.addCharacteristic(
        SERVICE_UUID,
        uuid,
        Property.READ,
        Permission.READABLE,
      );
      const part = own.hello.slice(
        index * HELLO_PART_BYTES,
        (index + 1) * HELLO_PART_BYTES,
      );
      await device.updateValue(SERVICE_UUID, uuid, Buffer.from(part));
    }
    await device.addCharacteristic(
      SERVICE_UUID,
      INBOX_UUID,
      // Without response: the iOS side of the library never answers write
      // requests, so writes that wait for a response would time out.
      Property.WRITE_NO_RESPONSE,
      Permission.WRITEABLE,
    );

    const reassembler = new FrameReassembler();
    stopListening = subscribeToWrites(write => {
      if (write.characteristicUuid !== INBOX_UUID) {
        return;
      }
      const frame = reassembler.push(fromBase64(write.value));
      if (!frame) {
        return;
      }
      try {
        const { from, payload } = openFrame(own, frame);
        onMessage({
          from,
          id: payload.id,
          text: payload.text,
          timestamp: payload.timestamp,
        });
      } catch {
        // Corrupt, forged or not for us. Never log the bytes.
        console.warn('Dropped an invalid mesh frame');
      }
    });

    if (startedAt !== epoch) {
      // stop() ran meanwhile and already tore this device down.
      return;
    }
    await device.startAdvertising({
      connectable: true,
      // The device name would identify the phone to anyone nearby.
      includeDeviceName: false,
      mode: AdvertiseMode.BALANCED,
    });
    if (startedAt !== epoch) {
      await device.stopAdvertising().catch(() => {});
    }
  } catch (error) {
    if (startedAt === epoch) {
      await stop();
    }
    throw error;
  }
};

/** Stops advertising and receiving. */
export const stop = async (): Promise<void> => {
  epoch += 1;
  // A start that was cancelled must not be handed to the next caller.
  starting = null;
  // A restart signs a fresh session (the wallet may have changed).
  session = null;
  stopListening?.();
  stopListening = null;
  const device = peripheral;
  peripheral = null;
  await device?.stopAdvertising().catch(() => {});
  await device?.destroy().catch(() => {});
};

type Peer = { deviceId: string; mtu: number; hello: PeerHello };

const probe = async (ble: BleManager, deviceId: string): Promise<Peer> => {
  const device = await ble.connectToDevice(deviceId, {
    requestMTU: REQUESTED_MTU,
    timeout: CONNECT_TIMEOUT_MS,
  });
  try {
    await ble.discoverAllServicesAndCharacteristicsForDevice(deviceId);
    const parts: Uint8Array[] = [];
    for (const uuid of HELLO_UUIDS) {
      const characteristic = await ble.readCharacteristicForDevice(
        deviceId,
        SERVICE_UUID,
        uuid,
      );
      parts.push(fromBase64(characteristic.value ?? ''));
    }
    const bytes = getBytes(concat(parts));
    if (bytes.length !== HELLO_LENGTH) {
      throw new Error('Incomplete hello');
    }
    return { deviceId, mtu: device.mtu, hello: parseHello(bytes) };
  } catch (error) {
    await ble.cancelDeviceConnection(deviceId).catch(() => {});
    throw error;
  }
};

/** Scans until a nearby device proves (by signature) it owns `address`. */
const findPeer = (ble: BleManager, address: string): Promise<Peer> =>
  new Promise((resolve, reject) => {
    const tried = new Set<string>();
    let probing: Promise<void> = Promise.resolve();
    let done = false;

    const finish = (error: Error | null, peer?: Peer) => {
      if (done) {
        return;
      }
      done = true;
      clearTimeout(timer);
      ble.stopDeviceScan().catch(() => {});
      if (peer) {
        resolve(peer);
      } else {
        reject(error);
      }
    };
    const timer = setTimeout(
      () => finish(new Error('Recipient is not nearby')),
      SCAN_TIMEOUT_MS,
    );

    ble
      .startDeviceScan([SERVICE_UUID], null, (error, device) => {
        if (error) {
          finish(new Error('Bluetooth scan failed'));
          return;
        }
        if (!device || done || tried.has(device.id)) {
          return;
        }
        tried.add(device.id);
        // One connection at a time; most phones handle few in parallel.
        probing = probing.then(async () => {
          if (done) {
            return;
          }
          try {
            const peer = await probe(ble, device.id);
            if (peer.hello.address.toLowerCase() === address.toLowerCase()) {
              finish(null, peer);
            } else {
              await ble.cancelDeviceConnection(device.id).catch(() => {});
            }
          } catch {
            // Not reachable or not a valid peer: keep scanning.
          }
        });
      })
      .catch(() => finish(new Error('Bluetooth scan failed')));
  });

const deliver = async (
  recipientWalletAddress: string,
  message: OutgoingMeshMessage,
): Promise<void> => {
  await ensurePermissions();
  const ble = getManager();
  await ensurePoweredOn(ble);
  const own = await getSession();

  const peer = await findPeer(ble, recipientWalletAddress);
  try {
    const frame = sealFrame(own, peer.hello, {
      ...message,
      to: peer.hello.address,
    });
    const writeSize = Math.min(peer.mtu, 512) - ATT_HEADER_BYTES;
    for (const chunk of chunkFrame(frame, writeSize)) {
      await ble.writeCharacteristicWithoutResponseForDevice(
        peer.deviceId,
        SERVICE_UUID,
        INBOX_UUID,
        toBase64(chunk),
      );
    }
  } finally {
    await ble.cancelDeviceConnection(peer.deviceId).catch(() => {});
  }
};

/**
 * Finds `recipientWalletAddress` among nearby phones, encrypts `message` for
 * that phone's current session key and writes it over Bluetooth. Encryption
 * happens here, after the handshake, because the key depends on the peer's
 * session. Resolves once the last chunk is handed to the Bluetooth stack (no
 * delivery receipt yet). Sends run one at a time.
 */
export const sendMessage = (
  recipientWalletAddress: string,
  message: OutgoingMeshMessage,
): Promise<void> => {
  const result = sendQueue.then(() => deliver(recipientWalletAddress, message));
  sendQueue = result.catch(() => {});
  return result;
};
