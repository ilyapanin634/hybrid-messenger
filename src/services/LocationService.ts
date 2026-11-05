import { Linking, PermissionsAndroid, Platform } from 'react-native';
import Geolocation from 'react-native-geolocation-service';

// ─── Геолокация в чате. Как устроено и почему так ────────────────────────
//
// Координаты отправляются ОБЫЧНЫМ текстом вида `[LOCATION:55.751244:37.618423]`
// (так и было в задаче), а не отдельным типом контента XMTP. Причина —
// офлайн: геолокация нужнее всего именно без интернета, а Bluetooth-mesh
// переносит только текст. Текстовый формат идёт и по XMTP (HybridText), и по
// mesh, и через курьеров без единой строчки нового транспортного кода.
//
// Карточку рисует только строго разобранный текст (parseLocation): весь текст
// сообщения — ровно этот маркер, числа в допустимых диапазонах. Подделать
// «геолокацию» руками можно, но это ничем не отличается от честной отправки
// своих же координат: карточка показывает ровно то, что прислал собеседник.
//
// Почему нет картинки-карты: статичная карта (тайлы OpenStreetMap и т.п.) —
// запрос к чужому серверу при КАЖДОМ показе сообщения. Он раскрыл бы и наш
// IP, и сами координаты третьей стороне, а политика приложения — никаких
// сетевых запросов, кроме XMTP (и IPFS для больших файлов, и поиска ENS). Поэтому в
// карточке иконка и координаты, а карта открывается во внешнем приложении
// только по нажатию пользователя.
//
// Разрешение спрашивается только в момент, когда пользователь сам выбрал
// «Геолокация» (when-in-use), фоновый доступ не нужен и не запрашивается.

export type Coordinates = { latitude: number; longitude: number };

/** Доступ к геолокации запрещён или она выключена. Текст — для пользователя. */
export class LocationPermissionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LocationPermissionError';
  }
}

/** Не удалось определить положение. Текст — для пользователя. */
export class LocationUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LocationUnavailableError';
  }
}

// Шесть знаков после запятой — это ~10 см: точнее, чем умеет GPS, и без
// лишних цифр в сообщении.
const DECIMALS = 6;
const NUMBER = '(-?\\d{1,3}(?:\\.\\d{1,10})?)';
const LOCATION_FORMAT = new RegExp(`^\\[LOCATION:${NUMBER}:${NUMBER}\\]$`);

export const isValidCoordinates = ({
  latitude,
  longitude,
}: Coordinates): boolean =>
  Number.isFinite(latitude) &&
  Number.isFinite(longitude) &&
  Math.abs(latitude) <= 90 &&
  Math.abs(longitude) <= 180;

const point = ({ latitude, longitude }: Coordinates) =>
  `${latitude.toFixed(DECIMALS)},${longitude.toFixed(DECIMALS)}`;

/** `[LOCATION:lat:lon]` — текст, который несёт сообщение с геолокацией. */
export const encodeLocation = (coords: Coordinates): string => {
  if (!isValidCoordinates(coords)) {
    throw new Error('Invalid coordinates');
  }
  return `[LOCATION:${coords.latitude.toFixed(
    DECIMALS,
  )}:${coords.longitude.toFixed(DECIMALS)}]`;
};

/**
 * Координаты из сообщения с геолокацией или null для любого другого текста.
 * Весь текст должен быть ровно маркером (без текста вокруг), а числа — в
 * допустимых диапазонах.
 */
export const parseLocation = (text: string): Coordinates | null => {
  const match = LOCATION_FORMAT.exec(text.trim());
  if (!match) {
    return null;
  }
  const coords = { latitude: Number(match[1]), longitude: Number(match[2]) };
  return isValidCoordinates(coords) ? coords : null;
};

/** "55.751244, 37.618423" */
export const formatCoordinates = ({ latitude, longitude }: Coordinates) =>
  `${latitude.toFixed(DECIMALS)}, ${longitude.toFixed(DECIMALS)}`;

/**
 * URL, открывающий точку в картах платформы: Apple Maps на iOS, интент `geo:`
 * на Android (Google Maps или то приложение карт, что выбрал пользователь).
 * Само приложение ничего не загружает.
 */
export const mapsUrl = (
  coords: Coordinates,
  os: string = Platform.OS,
): string =>
  os === 'ios'
    ? `maps://?ll=${point(coords)}&q=${point(coords)}`
    : `geo:${point(coords)}?q=${point(coords)}`;

/** Google Maps в браузере, если ни одно приложение карт не открыло URL выше. */
export const webMapsUrl = (coords: Coordinates): string =>
  `https://www.google.com/maps/search/?api=1&query=${point(coords)}`;

/**
 * Открывает точку в приложении карт (или в браузере, если его нет). Вызывается
 * только по нажатию пользователя. Возвращает false, если открыть было нечем.
 */
export const openInMaps = async (coords: Coordinates): Promise<boolean> => {
  if (!isValidCoordinates(coords)) {
    return false;
  }
  try {
    await Linking.openURL(mapsUrl(coords));
    return true;
  } catch {
    try {
      await Linking.openURL(webMapsUrl(coords));
      return true;
    } catch {
      return false;
    }
  }
};

const DENIED = 'Нет доступа к геолокации. Разрешите его в настройках телефона.';
const UNAVAILABLE =
  'Не удалось определить местоположение. Проверьте, что геолокация включена.';

const ensurePermission = async (): Promise<void> => {
  if (Platform.OS === 'ios') {
    const result = await Geolocation.requestAuthorization('whenInUse');
    if (result !== 'granted') {
      throw new LocationPermissionError(DENIED);
    }
    return;
  }
  // Android 12+ предлагает выбор «точное / приблизительное», только если
  // запросить оба разрешения.
  const result = await PermissionsAndroid.requestMultiple([
    PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
    PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION,
  ]);
  const granted = PermissionsAndroid.RESULTS.GRANTED;
  if (
    result[PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION] !== granted &&
    result[PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION] !== granted
  ) {
    throw new LocationPermissionError(DENIED);
  }
};

// GPS с холодного старта может долго искать спутники; после этого срока
// говорим пользователю, что не вышло.
export const LOCATION_TIMEOUT_MS = 15_000;
// Для «где я» хватает координат давностью до минуты.
const MAX_AGE_MS = 60_000;

/**
 * Запрашивает разрешение (when in use) и возвращает текущее положение.
 * Отклоняется с LocationPermissionError или LocationUnavailableError, в обоих
 * текст для пользователя.
 */
export const getCurrentLocation = async (): Promise<Coordinates> => {
  await ensurePermission();
  return new Promise<Coordinates>((resolve, reject) => {
    Geolocation.getCurrentPosition(
      position => {
        const coords = {
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
        };
        if (isValidCoordinates(coords)) {
          resolve(coords);
        } else {
          reject(new LocationUnavailableError(UNAVAILABLE));
        }
      },
      error => {
        // Смотрим только на код: в нативном тексте ошибки могут быть данные
        // об устройстве.
        reject(
          error?.code === 1
            ? new LocationPermissionError(DENIED)
            : new LocationUnavailableError(UNAVAILABLE),
        );
      },
      {
        enableHighAccuracy: true,
        timeout: LOCATION_TIMEOUT_MS,
        maximumAge: MAX_AGE_MS,
        showLocationDialog: true,
      },
    );
  });
};
