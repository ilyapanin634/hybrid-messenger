import type { Message } from '../../store/useChatStore';

// Pure helpers for laying out a conversation: date separators, sender groups,
// time labels and avatar colors. No rendering, no network.

export const OWN_SENDER_ID = 'me';

export type DateItem = { type: 'date'; key: string; label: string };

export type MessageItem = {
  type: 'message';
  key: string;
  message: Message;
  isMine: boolean;
  // Position inside a run of consecutive messages from the same sender on the
  // same day: bubbles in a run share a tighter corner on the sender's side,
  // and only the last one shows the avatar.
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

/** 24-hour local time, e.g. "09:05". */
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

/** "Today", "Yesterday", "October 12", or "October 12, 2024" for past years. */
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
 * Turns a chat's messages (oldest first) into list rows: a date chip before
 * the first message of each calendar day, then the messages with their
 * position in their sender group.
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

// Blues and cool accents that sit well next to the white/blue theme.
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

/** Stable color for an address or name (FNV-1a hash, case-insensitive). */
/* eslint-disable no-bitwise -- the hash needs 32-bit integer math */
export const avatarColor = (seed: string): string => {
  let hash = 0x811c9dc5;
  for (const char of seed.toLowerCase()) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
};
/* eslint-enable no-bitwise */

/** First character after "0x" for an address, else the first letter of the name. */
export const avatarLetter = (address: string | undefined, name: string) => {
  const source = address?.replace(/^0x/i, '') || name;
  return (source.trim().charAt(0) || '?').toUpperCase();
};
