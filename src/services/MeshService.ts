import { PermissionsAndroid, Platform } from 'react-native';
import { BleManager, State } from 'react-native-ble-plx';
import Peripheral, {
  AdvertiseMode,
  Permission,
  Property,
} from 'react-native-multi-ble-peripheral';
import { Buffer } from 'buffer';
import { getBytes, concat, hexlify } from 'ethers';
import { loadWallet } from './WalletService';
import {
  FrameReassembler,
  HELLO_LENGTH,
  chunkFrame,
  createSession,
  openFrame,
  parseHello,
  recoverWalletPublicKey,
  sealFrame,
  type MeshSession,
  type PeerHello,
} from './MeshCrypto';
import {
  MAX_RELAY_HOPS,
  decodeRelayFrame,
  encodeRelayFrame,
  envelopeId,
  openEnvelope,
  routingTagHex,
  sealEnvelope,
} from './MeshRelayCrypto';
import { DatabaseService, type RelayEntry } from './DatabaseService';
import { subscribeToWrites } from './ble/peripheralEvents';

// ─── Bluetooth-mesh: офлайн-транспорт. Как устроено и почему так ──────────
//
// Зачем: без интернета два телефона рядом всё равно должны переписываться.
// Обычный BLE в React Native умеет быть только «центральным» устройством
// (сканировать и подключаться), а телефон-получатель должен быть
// «периферией» (рекламировать себя и принимать запись). Поэтому каждый
// телефон держит ОБЕ роли сразу, через две библиотеки:
//   • react-native-multi-ble-peripheral — периферия (у неё есть баги, см.
//     раздел «BLE library quirks» в CLAUDE.md и ble/peripheralEvents.ts);
//   • react-native-ble-plx — центральная роль.
//
// Почему hello из пяти характеристик по 20 байт: при минимальном MTU (23)
// в один пакет влезает 20 байт полезных данных, а «длинное» чтение со
// смещением библиотека периферии на Android ломает. 99 байт = 5 × 20.
//
// Почему только запись без ответа (WRITE_NO_RESPONSE): iOS-часть библиотеки
// периферии никогда не отвечает на запись с подтверждением — такие записи
// просто висят до таймаута.
//
// Почему адресат определяется по подписи, а не по имени устройства: имя
// задаёт кто угодно. Мы подключаемся, читаем hello и проверяем, что
// сеансовый ключ подписан кошельком нужного адреса (MeshCrypto). Писать
// будем только ему, и только шифротекст.
//
// Почему не рекламируем имя устройства (includeDeviceName: false): имя
// телефона («iPhone Иван») позволило бы любому рядом узнать владельца.
//
// Почему только в foreground: фоновый BLE на iOS требует отдельных режимов
// и сильно режется системой, на Android — foreground service. Пока проще и
// честнее работать, пока приложение открыто (MessengerService выключает
// mesh при уходе в фон).
//
// Ретрансляция (store-and-forward): если адресата нет рядом, сообщение
// ложится в relay_queue и передаётся при следующей встрече — самому
// адресату или «курьеру», который понесёт его дальше. Курьер не может
// прочитать сообщение: оно запечатано ключом КОШЕЛЬКА получателя
// (MeshRelayCrypto), а не сеансовым ключом (тот живёт только пока у
// получателя открыто приложение).
//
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
// Store-and-forward: sealed envelopes handed to (or delivered by) a courier.
export const RELAY_UUID = '9b1c6a52-4f0e-4d8a-9e57-3c1f0d2b7a64';
const HELLO_PART_BYTES = 20;

// Relaying (see MeshRelayCrypto). An entry lives this long on any phone.
// 48 часов: достаточно, чтобы курьер встретил адресата в обычной жизни
// (дорога на работу и обратно), но не настолько долго, чтобы телефоны
// таскали чужой мусор неделями.
export const RELAY_TTL_MS = 48 * 60 * 60 * 1000;
// Envelopes of other people this phone agrees to carry at once.
// Потолок чужих конвертов: каждый до ~3.5 КБ, итого ≤ ~1 МБ на диске.
// Без потолка любой телефон рядом мог бы забить нам память.
export const MAX_CARRIED_ENTRIES = 200;
// Envelopes handed to one courier per connection.
// Сколько конвертов отдаём одному курьеру за подключение: BLE медленный
// (килобайты в секунду), а соединение держится секунды.
const RELAY_BATCH = 20;
const RELAY_READ_LIMIT = 200;
// While the app is open and the queue is not empty, look for phones to
// exchange with this often. Each sweep is one short scan.
// Раз в 5 минут и только при непустой очереди: сканирование расходует
// батарею, а встречи людей длятся минуты, не секунды.
export const RELAY_SWEEP_INTERVAL_MS = 5 * 60 * 1000;
const SWEEP_SCAN_MS = 8_000;
// A relayed message signed this far in the future is refused.
const MAX_CLOCK_SKEW_MS = 10 * 60 * 1000;

// 15 с скана при отправке: телефон рядом обычно находится за 1–5 с, а
// дольше пользователь ждать «пузырь с часиками» не станет — сообщение уйдёт
// в очередь ретрансляции и в повтор через XMTP.
const SCAN_TIMEOUT_MS = 15_000;
// Подключение к одному устройству: «мёртвые» устройства из кэша скана не
// должны съедать всё время поиска.
const CONNECT_TIMEOUT_MS = 8_000;
// 185 — максимум, который iOS даёт по умолчанию; Android согласует меньше,
// если не может. Чем больше MTU, тем меньше кусков у кадра.
const REQUESTED_MTU = 185;
// Из MTU 3 байта съедает заголовок ATT — полезная нагрузка записи MTU − 3.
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

// delivered: written to the recipient's phone.
// queued: the recipient is not nearby; kept in relay_queue and passed on
//         when they (or a phone that can carry it) come into range.
export type MeshSendResult = 'delivered' | 'queued';

export class RecipientNotNearbyError extends Error {
  constructor() {
    super('Recipient is not nearby');
    this.name = 'RecipientNotNearbyError';
  }
}

let session: Promise<MeshSession> | null = null;
let manager: BleManager | null = null;
let peripheral: Peripheral | null = null;
let stopListening: (() => void) | null = null;
// Все операции центральной роли (отправка, обход для ретрансляции) идут
// строго по одной: большинство телефонов плохо держат несколько
// одновременных BLE-подключений, а параллельный скан сбивает первый.
let sendQueue: Promise<unknown> = Promise.resolve();

// Сеансовый ключ — эфемерный, новый на каждый запуск mesh и только в
// памяти. Если телефон украдут или ключ утечёт, старый перехваченный трафик
// этим ключом не расшифровать (forward secrecy на уровне сеанса).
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
// What start() was last asked for, until stop(). Lets the phone become
// visible again by itself when Bluetooth is switched back on.
let wantedHandler: ((message: IncomingMeshMessage) => void) | null = null;
let stateSubscription: { remove: () => void } | null = null;

/**
 * Follows the Bluetooth switch. Off: the peripheral is dead (no advertising,
 * writes fail), so it is torn down; otherwise `peripheral` would stay set and
 * start() would treat the phone as visible forever. On again: if the app
 * still wants the mesh, it starts advertising again.
 */
const watchBluetoothState = () => {
  if (stateSubscription) {
    return;
  }
  const ble = getManager();
  if (typeof ble.onStateChange !== 'function') {
    return;
  }
  stateSubscription = ble.onStateChange(state => {
    if (state === State.PoweredOff) {
      teardown().catch(() => {});
    } else if (state === State.PoweredOn && wantedHandler && !peripheral) {
      start(wantedHandler).catch(() =>
        console.warn('Mesh networking is unavailable'),
      );
    }
  }, false);
};

export const start = (
  onMessage: (message: IncomingMeshMessage) => void,
): Promise<void> => {
  wantedHandler = onMessage;
  watchBluetoothState();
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
    await device.addCharacteristic(
      SERVICE_UUID,
      RELAY_UUID,
      Property.WRITE_NO_RESPONSE,
      Permission.WRITEABLE,
    );

    const reassembler = new FrameReassembler();
    const relayReassembler = new FrameReassembler();
    stopListening = subscribeToWrites(write => {
      if (write.characteristicUuid === RELAY_UUID) {
        const relayFrame = relayReassembler.push(fromBase64(write.value));
        if (relayFrame) {
          receiveRelayFrameInOrder(relayFrame, onMessage).catch(() => {
            // Forged, corrupt, or the queue is unavailable. Never log bytes.
            console.warn('Dropped an invalid relay frame');
          });
        }
        return;
      }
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
      return;
    }
    scheduleSweep();
  } catch (error) {
    if (startedAt === epoch) {
      // A failed start keeps `wantedHandler`, so switching Bluetooth on later
      // (a common cause: it was off) still brings the mesh up.
      await teardown();
    }
    throw error;
  }
};

/** Stops advertising and receiving, and stops following the Bluetooth switch. */
export const stop = async (): Promise<void> => {
  wantedHandler = null;
  stateSubscription?.remove();
  stateSubscription = null;
  await teardown();
};

const teardown = async (): Promise<void> => {
  epoch += 1;
  if (sweepTimer) {
    clearTimeout(sweepTimer);
    sweepTimer = null;
  }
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
    const hello = parseHello(bytes);
    // Remember the peer's wallet key, so messages for them can later be
    // sealed and handed to couriers. Best effort.
    try {
      const walletKey = recoverWalletPublicKey(bytes);
      DatabaseService.savePeerKey(hello.address, hexOf(walletKey)).catch(
        () => {},
      );
    } catch {
      // parseHello accepted it, so this does not happen; skip the key.
    }
    return { deviceId, mtu: device.mtu, hello };
  } catch (error) {
    await ble.cancelDeviceConnection(deviceId).catch(() => {});
    throw error;
  }
};

/**
 * Scans until a nearby device proves (by signature) it owns `address`. Every
 * other valid peer found on the way is passed to `visit` while still
 * connected (relay exchange). With `address` null it only visits, and
 * rejects when the scan time is up.
 */
const findPeer = (
  ble: BleManager,
  address: string | null,
  visit?: (peer: Peer) => Promise<void>,
  timeoutMs: number = SCAN_TIMEOUT_MS,
): Promise<Peer> =>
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
      () => finish(new RecipientNotNearbyError()),
      timeoutMs,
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
        // По одному подключению за раз: большинство телефонов держат
        // 1–3 BLE-соединения, и параллельные попытки чаще падают все.
        // One connection at a time; most phones handle few in parallel.
        probing = probing.then(async () => {
          if (done) {
            return;
          }
          try {
            const peer = await probe(ble, device.id);
            if (
              address &&
              peer.hello.address.toLowerCase() === address.toLowerCase()
            ) {
              finish(null, peer);
            } else {
              if (visit) {
                await visit(peer).catch(() => {});
              }
              await ble.cancelDeviceConnection(device.id).catch(() => {});
            }
          } catch {
            // Not reachable or not a valid peer: keep scanning.
          }
        });
      })
      .catch(() => finish(new Error('Bluetooth scan failed')));
  });

const hexOf = (bytes: Uint8Array): string => hexlify(bytes).slice(2);
const bytesOfHex = (hex: string): Uint8Array => getBytes(`0x${hex}`);

const writeFrame = async (
  ble: BleManager,
  peer: Peer,
  characteristic: string,
  frame: Uint8Array,
): Promise<void> => {
  const writeSize = Math.min(peer.mtu, 512) - ATT_HEADER_BYTES;
  for (const chunk of chunkFrame(frame, writeSize)) {
    await ble.writeCharacteristicWithoutResponseForDevice(
      peer.deviceId,
      SERVICE_UUID,
      characteristic,
      toBase64(chunk),
    );
  }
};

// --- Store-and-forward ----------------------------------------------------

const ownEntryId = (messageId: string) => `own-${messageId}`;

// Entry id -> wallet addresses it was already handed to in this app session,
// so the same envelope is not written to the same courier over and over.
const handedOver = new Map<string, Set<string>>();

/**
 * The sealed envelope of an entry. Own entries are sealed the first time the
 * recipient's wallet key is known (from an earlier Bluetooth meeting) and the
 * envelope is stored, so every courier gets the same bytes. Null when it
 * can't be sealed yet: then only a direct meeting delivers it.
 */
// Почему конверт запечатывается ОДИН раз и хранится: курьеры отбрасывают
// дубли по хэшу конверта. Если бы мы запечатывали заново на каждую встречу
// (новый случайный эфемерный ключ → новые байты), каждый курьер считал бы
// копии разными и носил бы их все.
const envelopeFor = async (entry: RelayEntry): Promise<Uint8Array | null> => {
  if (entry.envelope) {
    return fromBase64(entry.envelope);
  }
  if (entry.kind !== 'own' || !entry.recipient) {
    return null;
  }
  const key = await DatabaseService.getPeerKey(entry.recipient);
  if (!key) {
    return null;
  }
  const message = JSON.parse(entry.payload) as OutgoingMeshMessage;
  const envelope = await sealEnvelope(await loadWallet(), bytesOfHex(key), {
    id: message.id,
    text: message.text,
    timestamp: message.timestamp,
    to: entry.recipient,
  });
  await DatabaseService.setRelayEnvelope(entry.id, toBase64(envelope));
  return envelope;
};

const queueOwn = async (
  recipient: string,
  message: OutgoingMeshMessage,
): Promise<void> => {
  const entry: RelayEntry = {
    id: ownEntryId(message.id),
    kind: 'own',
    tag: routingTagHex(recipient),
    recipient: recipient.toLowerCase(),
    payload: JSON.stringify({
      id: message.id,
      text: message.text,
      timestamp: message.timestamp,
    }),
    envelope: null,
    hops: 0,
    createdAt: Date.now(),
  };
  await DatabaseService.enqueueRelay(entry);
  // Too long to relay, or their key is unknown: it still waits for them.
  await envelopeFor(entry).catch(() => null);
};

/** Delivers an entry to its recipient, who is `peer`. */
const deliverEntry = async (
  ble: BleManager,
  peer: Peer,
  own: MeshSession,
  entry: RelayEntry,
): Promise<void> => {
  if (entry.kind === 'own') {
    const message = JSON.parse(entry.payload) as OutgoingMeshMessage;
    await writeFrame(
      ble,
      peer,
      INBOX_UUID,
      sealFrame(own, peer.hello, { ...message, to: peer.hello.address }),
    );
    return;
  }
  if (!entry.envelope) {
    throw new Error('Carried entry has no envelope');
  }
  await writeFrame(
    ble,
    peer,
    RELAY_UUID,
    encodeRelayFrame(
      entry.hops,
      bytesOfHex(entry.tag),
      fromBase64(entry.envelope),
    ),
  );
};

/**
 * Runs while connected to `peer`: entries meant for it are delivered and
 * removed from the queue; the rest are handed over (as sealed envelopes) for
 * it to carry on, and kept here too.
 */
// Правило обмена при любой встрече двух телефонов:
//   • то, что предназначено этому телефону, — отдать и удалить у себя;
//   • остальное — НЕ удалять, а дать копию (курьер понесёт дальше).
// Копия у себя остаётся, потому что мы не знаем, встретит ли курьер
// адресата раньше нас. Лишние копии безвредны: получатель отсекает дубли по
// id, а TTL и лимит пересылок не дают им жить вечно.
const exchangeWithPeer = async (
  ble: BleManager,
  peer: Peer,
  own: MeshSession,
): Promise<void> => {
  const cutoff = Date.now() - RELAY_TTL_MS;
  await DatabaseService.purgeRelay(cutoff);
  const entries = await DatabaseService.getRelayEntries(
    cutoff,
    RELAY_READ_LIMIT,
  );
  const peerAddress = peer.hello.address.toLowerCase();
  const peerTag = routingTagHex(peerAddress);
  let handed = 0;

  for (const entry of entries) {
    try {
      if (entry.tag === peerTag) {
        await deliverEntry(ble, peer, own, entry);
        await DatabaseService.deleteRelayEntry(entry.id);
        handedOver.delete(entry.id);
        continue;
      }
      if (
        handed >= RELAY_BATCH ||
        entry.hops >= MAX_RELAY_HOPS ||
        handedOver.get(entry.id)?.has(peerAddress)
      ) {
        continue;
      }
      const envelope = await envelopeFor(entry);
      if (!envelope) {
        continue;
      }
      await writeFrame(
        ble,
        peer,
        RELAY_UUID,
        encodeRelayFrame(entry.hops + 1, bytesOfHex(entry.tag), envelope),
      );
      handedOver.set(
        entry.id,
        (handedOver.get(entry.id) ?? new Set()).add(peerAddress),
      );
      handed += 1;
    } catch {
      // Keep the entry and try the next one. Never log contents.
      console.warn('Could not pass on a queued mesh message');
    }
  }
};

/**
 * A relay frame written to this phone. If it is for this wallet it is opened
 * and handed to `onMessage` like a direct message; otherwise the sealed
 * envelope is stored to be carried on (it can't be read here).
 */
// Почему курьер не может прочитать или подменить чужой конверт: он
// зашифрован ключом кошелька получателя (AES-GCM, подделка ломает тег), а
// внутри — подпись отправителя. Всё, что курьер видит, — 8-байтовый тег
// (хэш адреса) и число пересылок.
const receiveRelayFrame = async (
  frame: Uint8Array,
  onMessage: (message: IncomingMeshMessage) => void,
): Promise<void> => {
  const decoded = decodeRelayFrame(frame);
  if (!decoded || decoded.hops > MAX_RELAY_HOPS) {
    return;
  }
  const wallet = await loadWallet();
  const tag = hexOf(decoded.tag);
  if (tag === routingTagHex(wallet.address)) {
    const { from, payload } = openEnvelope(wallet, decoded.envelope);
    // The signed time bounds how long a courier can replay an envelope (for
    // example after the message was deleted here): each of up to
    // MAX_RELAY_HOPS + 1 phones may hold it for RELAY_TTL_MS.
    const now = Date.now();
    if (
      payload.timestamp < now - (MAX_RELAY_HOPS + 1) * RELAY_TTL_MS ||
      payload.timestamp > now + MAX_CLOCK_SKEW_MS
    ) {
      return;
    }
    onMessage({
      from,
      id: payload.id,
      text: payload.text,
      timestamp: payload.timestamp,
    });
    return;
  }
  if ((await DatabaseService.countRelay('carried')) >= MAX_CARRIED_ENTRIES) {
    return;
  }
  await DatabaseService.enqueueRelay({
    id: `carried-${envelopeId(decoded.envelope)}`,
    kind: 'carried',
    tag,
    recipient: null,
    payload: '',
    envelope: toBase64(decoded.envelope),
    hops: decoded.hops,
    createdAt: Date.now(),
  });
};

// Relay frames are handled one at a time, so the carried-entry limit can't
// be overrun by frames that arrive together.
let relayReceiveQueue: Promise<void> = Promise.resolve();

const receiveRelayFrameInOrder = (
  frame: Uint8Array,
  onMessage: (message: IncomingMeshMessage) => void,
): Promise<void> => {
  const result = relayReceiveQueue.then(() =>
    receiveRelayFrame(frame, onMessage),
  );
  relayReceiveQueue = result.catch(() => {});
  return result;
};

const runExclusive = <T>(job: () => Promise<T>): Promise<T> => {
  const result = sendQueue.then(job);
  sendQueue = result.catch(() => {});
  return result;
};

/**
 * One short scan that delivers or hands over queued messages to every phone
 * in range. Does nothing when the queue is empty. Runs between sends, never
 * at the same time as one.
 */
export const relaySweep = (): Promise<void> =>
  runExclusive(async () => {
    if ((await DatabaseService.countRelay()) === 0) {
      return;
    }
    await ensurePermissions();
    const ble = getManager();
    await ensurePoweredOn(ble);
    const own = await getSession();
    await findPeer(
      ble,
      null,
      peer => exchangeWithPeer(ble, peer, own),
      SWEEP_SCAN_MS,
    ).catch(() => {});
  });

let sweepTimer: ReturnType<typeof setTimeout> | null = null;

const scheduleSweep = (): void => {
  if (sweepTimer) {
    clearTimeout(sweepTimer);
  }
  sweepTimer = setTimeout(() => {
    sweepTimer = null;
    relaySweep()
      .catch(() => {})
      .finally(() => {
        if (peripheral) {
          scheduleSweep();
        }
      });
  }, RELAY_SWEEP_INTERVAL_MS);
  // Node (tests) only: don't keep the process alive for this timer.
  (sweepTimer as { unref?: () => void }).unref?.();
};

/**
 * Drops a message of ours from the relay queue, e.g. once it went out over
 * XMTP. Couriers may still hold a copy; the recipient drops duplicates by id.
 */
export const forgetQueuedMessage = (messageId: string): Promise<void> =>
  DatabaseService.deleteRelayEntry(ownEntryId(messageId));

const deliver = async (
  recipientWalletAddress: string,
  message: OutgoingMeshMessage,
): Promise<void> => {
  await ensurePermissions();
  const ble = getManager();
  await ensurePoweredOn(ble);
  const own = await getSession();

  const peer = await findPeer(ble, recipientWalletAddress, other =>
    exchangeWithPeer(ble, other, own),
  );
  try {
    await writeFrame(
      ble,
      peer,
      INBOX_UUID,
      sealFrame(own, peer.hello, { ...message, to: peer.hello.address }),
    );
    // Anything else queued for this phone goes along now.
    await exchangeWithPeer(ble, peer, own).catch(() => {});
  } finally {
    await ble.cancelDeviceConnection(peer.deviceId).catch(() => {});
  }
};

/**
 * Finds `recipientWalletAddress` among nearby phones, encrypts `message` for
 * that phone's current session key and writes it over Bluetooth. Encryption
 * happens here, after the handshake, because the key depends on the peer's
 * session. Resolves to 'delivered' once the last chunk is handed to the
 * Bluetooth stack (no delivery receipt yet). If the recipient is not in
 * range, the message goes into relay_queue and it resolves to 'queued'.
 * Other failures (Bluetooth off, no permission) reject. Sends run one at a
 * time.
 */
export const sendMessage = (
  recipientWalletAddress: string,
  message: OutgoingMeshMessage,
): Promise<MeshSendResult> =>
  runExclusive(async () => {
    try {
      await deliver(recipientWalletAddress, message);
      return 'delivered';
    } catch (error) {
      if (!(error instanceof RecipientNotNearbyError)) {
        throw error;
      }
      try {
        await queueOwn(recipientWalletAddress, message);
      } catch {
        throw error;
      }
      return 'queued';
    }
  });
