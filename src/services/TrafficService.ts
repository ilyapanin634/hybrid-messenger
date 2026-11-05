import { create } from 'zustand';

// ─── Счётчики трафика за сессию. Почему считаем сами ─────────────────────
//
// NetInfo объёмов не знает: он сообщает только тип сети и скорость канала
// (`rxLinkSpeed`/`txLinkSpeed`). Настоящие счётчики на Android есть в
// TrafficStats, но для них нужен свой нативный модуль, а на iOS аналога для
// приложения нет. Поэтому считаем локально то, что сами отправили и приняли
// через интернет: текст и файлы (XMTP и IPFS).
//
// Это оценка снизу: служебные данные XMTP, шифрование и реакции не входят.
// Bluetooth не считается: это не интернет-трафик. Значения живут только в
// памяти, новая сессия начинается с нуля — это тоже не секрет и не история.
type TrafficState = { sentBytes: number; receivedBytes: number };

const EMPTY: TrafficState = { sentBytes: 0, receivedBytes: 0 };

export const useTraffic = create<TrafficState>(() => EMPTY);

const isCountable = (bytes: number) => Number.isFinite(bytes) && bytes > 0;

export const recordSent = (bytes: number): void => {
  if (isCountable(bytes)) {
    useTraffic.setState(state => ({ sentBytes: state.sentBytes + bytes }));
  }
};

export const recordReceived = (bytes: number): void => {
  if (isCountable(bytes)) {
    useTraffic.setState(state => ({
      receivedBytes: state.receivedBytes + bytes,
    }));
  }
};

export const resetTraffic = (): void => useTraffic.setState(EMPTY);

/**
 * Размер текста в UTF-8. Считаем сами: кириллица занимает вдвое больше
 * символов, а `toUtf8Bytes` из ethers бросает исключение на одиночном
 * суррогате, и счётчик не должен мешать отправке.
 */
export const utf8Bytes = (text: string): number => {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
};
