import { AppState, PermissionsAndroid, Platform } from 'react-native';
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
  MAX_CARRIED_PER_DEVICE,
  RELAY_SEEN_TTL_MS,
  RELAY_TTL_MS,
  acceptsHopCount,
  canForward,
  isFreshSignedTime,
  shouldProbePeer,
} from './MeshRelayPolicy';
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
import {
  startBackgroundMesh,
  stopBackgroundMesh,
} from './MeshBackgroundService';

// ─── Bluetooth-mesh: офлайн-транспорт. Как устроено и почему так ──────────
//
// Зачем: без интернета два телефона рядом всё равно должны переписываться.
// Обычный BLE в React Native умеет быть только «центральным» устройством
// (сканировать и подключаться), а телефон-получатель должен быть
// «периферией» (рекламировать себя и принимать запись). Поэтому каждый
// телефон держит ОБЕ роли сразу, через две библиотеки:
//   • react-native-multi-ble-peripheral — периферия: рекламирует
//     SERVICE_UUID, отдаёт подписанный hello сеанса и принимает
//     зашифрованные кадры на INBOX (у библиотеки есть баги, см.
//     ARCHITECTURE.md и ble/peripheralEvents.ts);
//   • react-native-ble-plx — центральная роль: сканирует SERVICE_UUID,
//     читает hello каждого устройства, чтобы узнать, чей это кошелёк, и
//     пишет зашифрованный кадр в INBOX получателя.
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
// Фоновый режим: на Android при сворачивании запускается foreground service
// (MeshBackgroundService), и реклама со сканированием продолжают работать.
// Режимы iOS объявлены в Info.plist, но система сильно режет фоновый BLE, и
// там MessengerService по-прежнему выключает mesh при уходе в фон.
//
// Ретрансляция (store-and-forward): если адресата нет рядом, сообщение
// ложится в relay_queue и передаётся при следующей встрече — самому
// адресату или «курьеру», который понесёт его дальше. Курьер не может
// прочитать сообщение: оно запечатано ключом КОШЕЛЬКА получателя
// (MeshRelayCrypto), а не сеансовым ключом (тот живёт только пока у
// получателя открыто приложение).
//
// В эфир уходят только шифротекст, публичные ключи и подписи (MeshCrypto).

export const SERVICE_UUID = 'aff08787-3615-4d11-8555-bfc7b4fdaa89';
// Hello в 99 байт разложен на пять характеристик (см. выше, почему).
export const HELLO_UUIDS = [
  '287fc10a-b835-41fa-a8d8-ffd19dec35a8',
  'e84fd43d-a15a-41d2-bd19-0467342ef824',
  '3761677b-7d61-486c-a2d0-f77df15d17c2',
  '032660ad-1419-4d79-9ac9-fa879bfab38f',
  'c389ae7f-27f1-47b0-bba0-8eab203db9c9',
];
export const INBOX_UUID = '5220934f-26cd-4f71-b23b-094cddbae966';
// Store-and-forward: запечатанные конверты, которые передают курьеру (или
// которые курьер доставляет).
export const RELAY_UUID = '9b1c6a52-4f0e-4d8a-9e57-3c1f0d2b7a64';
const HELLO_PART_BYTES = 20;

export { RELAY_TTL_MS };
export const MAX_HOPS = MAX_RELAY_HOPS;
// Потолок чужих конвертов, которые телефон согласен нести одновременно:
// каждый до ~3.5 КБ, итого ≤ ~1 МБ на диске. Без потолка любой телефон
// рядом мог бы забить нам память.
export const MAX_CARRIED_ENTRIES = 200;
// Сколько конвертов отдаём одному курьеру за подключение: BLE медленный
// (килобайты в секунду), а соединение держится секунды.
const RELAY_BATCH = 20;
const RELAY_READ_LIMIT = 200;
// Обнаружение соседей: 8 с скана каждые 30 с. Непрерывный скан Android сам
// переводит в режим низкой скорости через 30 минут и блокирует приложение
// после 5 запусков за 30 секунд, а батарею он съедает заметно.
export const RELAY_SWEEP_INTERVAL_MS = 30 * 1000;
const SWEEP_SCAN_MS = 8_000;
// Запомненные адреса устройств: Android меняет случайный адрес примерно раз в
// 15 минут, и без потолка карта росла бы всё время работы приложения.
const MAX_REMEMBERED_DEVICES = 512;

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
  // Сколько раз конверт передали между курьерами; 0 — пришло напрямую.
  hopCount: number;
};

export type OutgoingMeshMessage = {
  id: string;
  text: string;
  timestamp: number;
};

// delivered: записано на телефон получателя.
// queued: получателя рядом нет; лежит в relay_queue и уйдёт, когда в зоне
//         окажется он сам (или телефон, который может его понести).
export type MeshSendResult = 'delivered' | 'queued';

export type RelayedListener = (messageId: string, recipient: string) => void;

// Промис сообщает, удалось ли сохранить сообщение: несохранённый конверт не
// заносим в журнал, чтобы копия от другого курьера ещё могла дойти.
export type MeshMessageHandler = (
  message: IncomingMeshMessage,
) => void | Promise<boolean>;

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
    // iOS сама спрашивает доступ к Bluetooth по описанию из Info.plist.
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
      : // Android 11 и ниже требует доступ к геолокации для BLE-скана.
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
// stop() увеличивает счётчик, и старт, который ещё ждёт разрешений или
// радио, видит, что его отменили, и не начинает рекламу после этого.
let epoch = 0;

// Что последним просили у start(), до вызова stop(). Нужно, чтобы телефон
// сам снова стал видимым, когда Bluetooth включат обратно.
let wantedHandler: MeshMessageHandler | null = null;
// Наше сообщение из очереди ушло курьеру или адресату.
let relayedListener: RelayedListener | null = null;
// Когда в последний раз подключались к устройству при обходе.
const lastProbedAt = new Map<string, number>();
let stateSubscription: { remove: () => void } | null = null;

/**
 * Следит за переключателем Bluetooth. Выключили — периферия мертва (рекламы
 * нет, записи падают), её разбираем; иначе `peripheral` остался бы
 * заполненным и start() вечно считал бы телефон видимым. Включили — если
 * mesh приложению ещё нужен, реклама запускается снова.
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

let appStateSubscription: { remove: () => void } | null = null;
let inBackground = false;

const keepRunningInBackground = async (): Promise<void> => {
  // Без сервиса Android всё равно заморозит процесс, так что радио выключаем.
  // Возврат на передний план поднимет mesh заново (MessengerService.startMesh).
  // Идущий старт не трогаем: диалог разрешений Android тоже сообщает как
  // `background`, и отмена оборвала бы запуск, ради которого он открыт.
  if (!(await startBackgroundMesh()) && inBackground && !starting) {
    await teardown();
  }
};

/** Android: сервис работает, только пока приложение свёрнуто. */
const watchAppState = () => {
  if (Platform.OS !== 'android' || appStateSubscription) {
    return;
  }
  appStateSubscription = AppState.addEventListener('change', next => {
    if (next === 'background') {
      inBackground = true;
      keepRunningInBackground().catch(() => {});
    } else if (next === 'active') {
      inBackground = false;
      stopBackgroundMesh().catch(() => {});
    }
  });
};

/**
 * Делает телефон видимым для людей рядом и начинает принимать зашифрованные
 * сообщения. Можно звать повторно: вызовы во время старта делят его.
 */
export const start = (
  onMessage: MeshMessageHandler,
  onRelayed?: RelayedListener,
): Promise<void> => {
  wantedHandler = onMessage;
  relayedListener = onRelayed ?? null;
  watchBluetoothState();
  watchAppState();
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
  onMessage: MeshMessageHandler,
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
      // Без ответа: iOS-часть библиотеки никогда не отвечает на запись с
      // подтверждением, и такие записи висели бы до таймаута.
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
          receiveRelayFrameInOrder(relayFrame, onMessage, write.device).catch(
            () => {
              // Подделка, мусор или очередь недоступна. Байты не логируем.
              console.warn('Dropped an invalid relay frame');
            },
          );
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
          hopCount: 0,
        });
      } catch {
        // Мусор, подделка или не нам. Байты не логируем.
        console.warn('Dropped an invalid mesh frame');
      }
    });

    if (startedAt !== epoch) {
      // Тем временем отработал stop() и уже разобрал это устройство.
      return;
    }
    await device.startAdvertising({
      connectable: true,
      // По имени устройства телефон опознал бы любой рядом.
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
      // Неудачный старт оставляет `wantedHandler`: если Bluetooth включат
      // позже (частая причина сбоя — он был выключен), mesh всё же поднимется.
      await teardown();
    }
    throw error;
  }
};

/** Останавливает рекламу и приём, перестаёт следить за Bluetooth. */
export const stop = async (): Promise<void> => {
  wantedHandler = null;
  relayedListener = null;
  stateSubscription?.remove();
  stateSubscription = null;
  if (appStateSubscription) {
    appStateSubscription.remove();
    appStateSubscription = null;
    inBackground = false;
    await stopBackgroundMesh();
  }
  await teardown();
};

const teardown = async (): Promise<void> => {
  epoch += 1;
  if (sweepTimer) {
    clearTimeout(sweepTimer);
    sweepTimer = null;
  }
  // Отменённый старт не должен достаться следующему вызову.
  starting = null;
  lastProbedAt.clear();
  // При перезапуске подписываем новый сеанс (кошелёк мог смениться).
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
    // Запоминаем ключ кошелька собеседника, чтобы потом запечатывать для него
    // сообщения и отдавать курьерам. Без гарантий.
    try {
      const walletKey = recoverWalletPublicKey(bytes);
      DatabaseService.savePeerKey(hello.address, hexOf(walletKey)).catch(
        () => {},
      );
    } catch {
      // parseHello его уже принял, так что сюда не попадаем; ключ пропускаем.
    }
    return { deviceId, mtu: device.mtu, hello };
  } catch (error) {
    await ble.cancelDeviceConnection(deviceId).catch(() => {});
    throw error;
  }
};

/**
 * Сканирует, пока устройство рядом не докажет подписью, что владеет
 * `address`. Каждый другой валидный собеседник, найденный по пути, пока
 * соединение ещё открыто, передаётся в `visit` (обмен для ретрансляции). При
 * `address` = null только обходит и отклоняется, когда время скана выйдет.
 */
const findPeer = (
  ble: BleManager,
  address: string | null,
  visit?: (peer: Peer) => Promise<void>,
  timeoutMs: number = SCAN_TIMEOUT_MS,
  shouldProbe?: (deviceId: string) => boolean,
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
        if (
          !device ||
          done ||
          tried.has(device.id) ||
          shouldProbe?.(device.id) === false
        ) {
          return;
        }
        tried.add(device.id);
        // По одному подключению за раз: большинство телефонов держат
        // 1–3 BLE-соединения, и параллельные попытки чаще падают все.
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
            // Недоступен или не наш собеседник: сканируем дальше.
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

// Тег входит в ключ, потому что он открыт и никем не подписан: иначе копия с
// подменённым тегом заняла бы место настоящей и та была бы отброшена.
const seenKey = (tag: string, envelope: Uint8Array): string =>
  `${tag}-${envelopeId(envelope)}`;

// id записи -> адреса кошельков, которым её уже передали в этом сеансе
// приложения: один и тот же конверт не пишем одному курьеру по кругу.
const handedOver = new Map<string, Set<string>>();

/**
 * Запечатанный конверт записи. Свои записи запечатываются, как только
 * становится известен ключ кошелька получателя (с прошлой встречи по
 * Bluetooth или через XMTP). null — запечатать пока нельзя, тогда доставит
 * только прямая встреча.
 *
 * Почему конверт запечатывается ОДИН раз и хранится: курьеры отбрасывают
 * дубли по хэшу конверта. Если бы мы запечатывали заново на каждую встречу
 * (новый случайный эфемерный ключ → новые байты), каждый курьер считал бы
 * копии разными и носил бы их все.
 */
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
  // Иначе курьер вернул бы нам наше же сообщение как чужое.
  await DatabaseService.markRelaySeen(seenKey(entry.tag, envelope), Date.now());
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
    hopCount: 0,
    createdAt: Date.now(),
  };
  await DatabaseService.enqueueRelay(entry);
  // Есть что передать: соседей снова стоит спросить, не дожидаясь паузы.
  lastProbedAt.clear();
  // Слишком длинное для ретрансляции или ключ неизвестен: сообщение всё
  // равно ждёт получателя.
  await envelopeFor(entry).catch(() => null);
};

const notifyRelayed = (entry: RelayEntry): void => {
  if (entry.kind === 'own' && entry.recipient) {
    relayedListener?.(entry.id.slice('own-'.length), entry.recipient);
  }
};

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
      entry.hopCount,
      bytesOfHex(entry.tag),
      fromBase64(entry.envelope),
    ),
  );
};

/**
 * Выполняется, пока есть соединение с `peer`. Правило обмена при любой
 * встрече двух телефонов:
 *   • то, что предназначено этому телефону, — отдать и удалить у себя;
 *   • остальное — НЕ удалять, а дать копию запечатанным конвертом (курьер
 *     понесёт дальше).
 * Копия у себя остаётся, потому что мы не знаем, встретит ли курьер
 * адресата раньше нас. Лишние копии безвредны: получатель отсекает дубли по
 * id, а TTL и лимит пересылок не дают им жить вечно.
 */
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
        notifyRelayed(entry);
        continue;
      }
      if (
        handed >= RELAY_BATCH ||
        !canForward(entry.hopCount) ||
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
        encodeRelayFrame(entry.hopCount + 1, bytesOfHex(entry.tag), envelope),
      );
      if (!handedOver.has(entry.id)) {
        notifyRelayed(entry);
      }
      handedOver.set(
        entry.id,
        (handedOver.get(entry.id) ?? new Set()).add(peerAddress),
      );
      handed += 1;
    } catch {
      // Запись оставляем и пробуем следующую. Содержимое не логируем.
      console.warn('Could not pass on a queued mesh message');
    }
  }
};

/**
 * Relay-кадр, записанный на этот телефон. Если он для нашего кошелька —
 * открываем и отдаём в `onMessage`, как прямое сообщение; иначе сохраняем
 * запечатанный конверт, чтобы нести дальше.
 *
 * Почему курьер не может прочитать или подменить чужой конверт: он
 * зашифрован ключом кошелька получателя (AES-GCM, подделка ломает тег), а
 * внутри — подпись отправителя. Всё, что курьер видит, — 8-байтовый тег
 * (хэш адреса) и число пересылок.
 */
const receiveRelayFrame = async (
  frame: Uint8Array,
  onMessage: MeshMessageHandler,
  source?: string,
): Promise<void> => {
  const decoded = decodeRelayFrame(frame);
  if (!decoded || !acceptsHopCount(decoded.hopCount)) {
    return;
  }
  // Один и тот же конверт принимаем один раз: сообщение не ходит по кругу и не
  // возвращается после доставки или ручного удаления.
  const tag = hexOf(decoded.tag);
  const seenId = seenKey(tag, decoded.envelope);
  if (await DatabaseService.hasSeenRelay(seenId)) {
    return;
  }
  const wallet = await loadWallet();
  if (tag === routingTagHex(wallet.address)) {
    const { from, payload } = openEnvelope(wallet, decoded.envelope);
    // Курьеры считают срок от получения и могут держать конверт дольше, поэтому
    // общий срок проверяем здесь, по времени, которое они подделать не могут.
    const now = Date.now();
    if (!isFreshSignedTime(payload.timestamp, now)) {
      return;
    }
    const stored = await onMessage({
      from,
      id: payload.id,
      text: payload.text,
      timestamp: payload.timestamp,
      hopCount: decoded.hopCount,
    });
    // Только после проверки подписи и сохранения: мусор не раздувает журнал, а
    // несохранённое сообщение сможет дойти с другой копией.
    if (stored !== false) {
      await DatabaseService.markRelaySeen(seenId, now);
    }
    return;
  }
  if ((await DatabaseService.countRelay('carried')) >= MAX_CARRIED_ENTRIES) {
    return;
  }
  // В журнал не заносим: этот же конверт сможет принести другой курьер.
  if (
    source &&
    (await DatabaseService.countRelayFromSource(source)) >=
      MAX_CARRIED_PER_DEVICE
  ) {
    return;
  }
  await DatabaseService.enqueueRelay({
    id: `carried-${seenId}`,
    kind: 'carried',
    tag,
    recipient: null,
    payload: '',
    envelope: toBase64(decoded.envelope),
    hopCount: decoded.hopCount,
    createdAt: Date.now(),
    source: source ?? null,
  });
  await DatabaseService.markRelaySeen(seenId, Date.now());
  lastProbedAt.clear();
};

// Relay-кадры обрабатываются по одному, иначе пачка одновременных кадров
// могла бы проскочить лимит чужих записей.
let relayReceiveQueue: Promise<void> = Promise.resolve();

const receiveRelayFrameInOrder = (
  frame: Uint8Array,
  onMessage: MeshMessageHandler,
  source?: string,
): Promise<void> => {
  const result = relayReceiveQueue.then(() =>
    receiveRelayFrame(frame, onMessage, source),
  );
  relayReceiveQueue = result.catch(() => {});
  return result;
};

const runExclusive = <T>(job: () => Promise<T>): Promise<T> => {
  const result = sendQueue.then(job);
  sendQueue = result.catch(() => {});
  return result;
};

const claimProbe = (deviceId: string, hasQueuedEntries: boolean): boolean => {
  const now = Date.now();
  if (!shouldProbePeer(lastProbedAt.get(deviceId), now, hasQueuedEntries)) {
    return false;
  }
  if (lastProbedAt.size >= MAX_REMEMBERED_DEVICES) {
    lastProbedAt.clear();
  }
  lastProbedAt.set(deviceId, now);
  return true;
};

/**
 * Один короткий скан: находит соседей, запоминает ключи их кошельков и отдаёт
 * им сообщения из очереди. С пустой очередью только обнаруживает и ничего не
 * пишет. Выполняется между отправками, никогда одновременно с ними.
 */
export const relaySweep = (): Promise<void> =>
  runExclusive(async () => {
    await ensurePermissions();
    const ble = getManager();
    await ensurePoweredOn(ble);
    const own = await getSession();
    await DatabaseService.purgeRelaySeen(Date.now() - RELAY_SEEN_TTL_MS);
    const hasQueuedEntries = (await DatabaseService.countRelay()) > 0;
    await findPeer(
      ble,
      null,
      peer => exchangeWithPeer(ble, peer, own),
      SWEEP_SCAN_MS,
      deviceId => claimProbe(deviceId, hasQueuedEntries),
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
  // Только для Node (тесты): этот таймер не должен держать процесс.
  (sweepTimer as { unref?: () => void }).unref?.();
};

/**
 * Убирает наше сообщение из очереди ретрансляции, например после отправки
 * через XMTP. У курьеров копия может остаться; получатель отсеет дубли по id.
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
    // Всё остальное, что ждёт этот телефон, отдаём заодно.
    await exchangeWithPeer(ble, peer, own).catch(() => {});
  } finally {
    await ble.cancelDeviceConnection(peer.deviceId).catch(() => {});
  }
};

/**
 * Ищет `recipientWalletAddress` среди телефонов рядом, шифрует `message` на
 * текущий сеансовый ключ этого телефона и пишет по Bluetooth. Шифруем здесь,
 * после рукопожатия, потому что ключ зависит от сеанса собеседника.
 * Возвращает 'delivered', когда последний кусок отдан Bluetooth-стеку
 * (подтверждения доставки пока нет). Если получателя нет в зоне, сообщение
 * ложится в relay_queue и возвращается 'queued'. Прочие сбои (Bluetooth
 * выключен, нет разрешений) отклоняют промис. Отправки идут по одной.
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
