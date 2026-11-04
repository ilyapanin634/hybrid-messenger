import {
  AVATAR_COLORS,
  avatarColor,
  avatarLetter,
  buildChatItems,
  formatDayLabel,
  formatTime,
  type MessageItem,
} from '../src/components/chat/chatItems';
import type { Message } from '../src/store/useChatStore';

// Даты в локальном времени, чтобы тесты проходили в любом часовом поясе.
const at = (y: number, m: number, d: number, h = 12, min = 0) =>
  new Date(y, m - 1, d, h, min).getTime();

const NOW = at(2026, 10, 29, 18, 30);

const msg = (id: string, timestamp: number, senderId = 'me'): Message => ({
  id,
  text: id,
  senderId,
  timestamp,
  chatId: 'c',
});

describe('formatTime', () => {
  it('formats as zero-padded 24-hour HH:MM', () => {
    expect(formatTime(at(2026, 1, 2, 9, 5))).toBe('09:05');
    expect(formatTime(at(2026, 1, 2, 23, 59))).toBe('23:59');
    expect(formatTime(at(2026, 1, 2, 0, 0))).toBe('00:00');
  });
});

describe('formatDayLabel', () => {
  it.each([
    [at(2026, 10, 29, 0, 1), 'Today'],
    [at(2026, 10, 28, 23, 59), 'Yesterday'],
    [at(2026, 10, 12), 'October 12'],
    [at(2025, 12, 31), 'December 31, 2025'],
  ])('labels %p as %p', (timestamp, label) => {
    expect(formatDayLabel(timestamp, NOW)).toBe(label);
  });
});

describe('buildChatItems', () => {
  it('adds a date chip before the first message of each day', () => {
    const items = buildChatItems(
      [
        msg('a', at(2026, 10, 12, 9)),
        msg('b', at(2026, 10, 12, 21)),
        msg('c', at(2026, 10, 28, 8)),
        msg('d', at(2026, 10, 29, 8)),
      ],
      NOW,
    );

    expect(
      items.map(item => (item.type === 'date' ? item.label : item.key)),
    ).toEqual(['October 12', 'a', 'b', 'Yesterday', 'c', 'Today', 'd']);
  });

  it('returns nothing for an empty chat', () => {
    expect(buildChatItems([], NOW)).toEqual([]);
  });

  it('groups consecutive messages from the same sender on the same day', () => {
    const items = buildChatItems(
      [
        msg('t1', at(2026, 10, 29, 9), '0xpeer'),
        msg('t2', at(2026, 10, 29, 9, 1), '0xpeer'),
        msg('m1', at(2026, 10, 29, 9, 2)),
        msg('t3', at(2026, 10, 29, 9, 3), '0xpeer'),
      ],
      NOW,
    ).filter((item): item is MessageItem => item.type === 'message');

    expect(
      items.map(({ key, isMine, isFirstInGroup, isLastInGroup }) => [
        key,
        isMine,
        isFirstInGroup,
        isLastInGroup,
      ]),
    ).toEqual([
      ['t1', false, true, false],
      ['t2', false, false, true],
      ['m1', true, true, true],
      ['t3', false, true, true],
    ]);
  });

  it('starts a new group on a new day even from the same sender', () => {
    const items = buildChatItems(
      [msg('a', at(2026, 10, 28, 23)), msg('b', at(2026, 10, 29, 1))],
      NOW,
    ).filter((item): item is MessageItem => item.type === 'message');

    expect(
      items.map(item => [item.isFirstInGroup, item.isLastInGroup]),
    ).toEqual([
      [true, true],
      [true, true],
    ]);
  });
});

describe('avatars', () => {
  const address = '0xd8Da6BF26964Af9d7eeD9E10C3C4A5F7B0e1f1a3';

  it('derives a stable palette color from the address, ignoring case', () => {
    expect(AVATAR_COLORS).toContain(avatarColor(address));
    expect(avatarColor(address)).toBe(avatarColor(address.toLowerCase()));
  });

  it('spreads different addresses over the palette', () => {
    const colors = new Set(
      Array.from({ length: 50 }, (_, i) =>
        avatarColor(`0x${i.toString(16).padStart(40, '0')}`),
      ),
    );
    expect(colors.size).toBeGreaterThan(4);
  });

  it('uses the first character after 0x, else the name', () => {
    expect(avatarLetter(address, 'Alice')).toBe('D');
    expect(avatarLetter('0xabc', 'Alice')).toBe('A');
    expect(avatarLetter(undefined, 'bob')).toBe('B');
    expect(avatarLetter(undefined, '  ')).toBe('?');
  });
});
