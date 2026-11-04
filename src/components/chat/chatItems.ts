import type { Message } from '../../store/useChatStore';

// Чистые функции раскладки переписки: разделители по датам, группы по
// отправителю, подписи времени и цвета аватаров. Без отрисовки и без сети.

export const OWN_SENDER_ID = 'me';

export type DateItem = { type: 'date'; key: string; label: string };

export type MessageItem = {
  type: 'message';
  key: string;
  message: Message;
  isMine: boolean;
  // Место в серии подряд идущих сообщений одного отправителя за один день:
  // у пузырей серии угол со стороны отправителя острее, а аватар показывает
  // только последний.
  isFirstInGroup: boolean;
  isLastInGroup: boolean;
};

export type ChatItem = DateItem | MessageItem;

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const pad = (value: number) => String(value).padStart(2, '0');

/** Локальное время в 24-часовом формате, например "09:05". */
export const formatTime = (timestamp: number): string => {
  const date = new Date(timestamp);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

const startOfDay = (timestamp: number) => {
  const date = new Date(timestamp);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
};

const isSameDay = (a: number, b: number) => startOfDay(a) === startOfDay(b);

/** "Today", "Yesterday", "October 12" или "October 12, 2024" для прошлых лет. */
export const formatDayLabel = (timestamp: number, now = Date.now()): string => {
  if (isSameDay(timestamp, now)) {
    return 'Today';
  }
  const yesterday = new Date(startOfDay(now));
  yesterday.setDate(yesterday.getDate() - 1);
  if (isSameDay(timestamp, yesterday.getTime())) {
    return 'Yesterday';
  }
  const date = new Date(timestamp);
  const label = `${MONTHS[date.getMonth()]} ${date.getDate()}`;
  return date.getFullYear() === new Date(now).getFullYear()
    ? label
    : `${label}, ${date.getFullYear()}`;
};

/**
 * Превращает сообщения чата (от старых к новым) в строки списка: чип с датой
 * перед первым сообщением каждого дня, затем сами сообщения с их позицией в
 * группе отправителя.
 */
export const buildChatItems = (
  messages: Message[],
  now = Date.now(),
): ChatItem[] => {
  const items: ChatItem[] = [];
  messages.forEach((message, index) => {
    const previous = messages[index - 1];
    const next = messages[index + 1];
    const newDay =
      !previous || !isSameDay(previous.timestamp, message.timestamp);
    if (newDay) {
      items.push({
        type: 'date',
        key: `date-${startOfDay(message.timestamp)}`,
        label: formatDayLabel(message.timestamp, now),
      });
    }
    const continuesFrom = (other?: Message) =>
      !!other &&
      other.senderId === message.senderId &&
      isSameDay(other.timestamp, message.timestamp);
    items.push({
      type: 'message',
      key: message.id,
      message,
      isMine: message.senderId === OWN_SENDER_ID,
      isFirstInGroup: !continuesFrom(previous),
      isLastInGroup: !continuesFrom(next),
    });
  });
  return items;
};

// Синие и холодные оттенки, которые смотрятся рядом с бело-синей темой.
export const AVATAR_COLORS = [
  '#1877F2',
  '#1565C0',
  '#0288D1',
  '#3949AB',
  '#5C6BC0',
  '#00897B',
  '#0097A7',
  '#7E57C2',
];

/** Стабильный цвет для адреса или имени (хеш FNV-1a, без учёта регистра). */
/* eslint-disable no-bitwise -- хешу нужна 32-битная целочисленная арифметика */
export const avatarColor = (seed: string): string => {
  let hash = 0x811c9dc5;
  for (const char of seed.toLowerCase()) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
};
/* eslint-enable no-bitwise */

/** Для адреса — первый символ после "0x", иначе первая буква имени. */
export const avatarLetter = (address: string | undefined, name: string) => {
  const source = address?.replace(/^0x/i, '') || name;
  return (source.trim().charAt(0) || '?').toUpperCase();
};
