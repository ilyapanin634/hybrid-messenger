// Поиск по чатам: чистая фильтрация и строка поиска в ChatListScreen.
import React from 'react';
import { Text } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import ChatListScreen from '../src/screens/ChatListScreen';
import { filterChats, normalizeQuery } from '../src/components/chat/chatSearch';
import { useChatStore, type Chat } from '../src/store/useChatStore';

jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return { SafeAreaView: View };
});

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: jest.fn() }),
}));

const chat = (id: string, name: string, extra: Partial<Chat> = {}): Chat => ({
  id,
  name,
  lastMessage: '',
  unreadCount: 0,
  ...extra,
});

const CHATS = [
  chat('saved-messages', 'Saved Messages', { lastMessage: 'список покупок' }),
  chat('a', 'Алиса', { lastMessage: 'Встречаемся в 12?' }),
  chat('b', 'Bob Smith', { lastMessage: 'See you at the PARK' }),
  chat('c', 'Carol', { lastMessage: '📍 Геолокация' }),
  chat('d', 'Дима', { lastMessage: 'старое', isArchived: true }),
];

describe('filterChats', () => {
  it('an empty or blank query returns the same array', () => {
    expect(filterChats(CHATS, '')).toBe(CHATS);
    expect(filterChats(CHATS, '   ')).toBe(CHATS);
  });

  it('matches the chat name, ignoring case (Latin and Cyrillic)', () => {
    expect(filterChats(CHATS, 'BOB').map(c => c.id)).toEqual(['b']);
    expect(filterChats(CHATS, 'алИСА').map(c => c.id)).toEqual(['a']);
  });

  it('matches the last message, ignoring case', () => {
    expect(filterChats(CHATS, 'park').map(c => c.id)).toEqual(['b']);
    expect(filterChats(CHATS, 'встречаемся').map(c => c.id)).toEqual(['a']);
    expect(filterChats(CHATS, 'геолокация').map(c => c.id)).toEqual(['c']);
  });

  it('matches a part of a word, trims spaces and keeps the order', () => {
    expect(filterChats(CHATS, '  s ').map(c => c.id)).toEqual([
      'saved-messages',
      'b',
    ]);
  });

  it('nothing matches: an empty list', () => {
    expect(filterChats(CHATS, 'zzz')).toEqual([]);
  });

  it('normalises the query', () => {
    expect(normalizeQuery('  ПрИвЕт ')).toBe('привет');
  });
});

describe('search bar in the chat list', () => {
  const mounted: ReactTestRenderer.ReactTestRenderer[] = [];
  const render = () => {
    let tree!: ReactTestRenderer.ReactTestRenderer;
    act(() => {
      tree = ReactTestRenderer.create(<ChatListScreen />);
    });
    mounted.push(tree);
    return tree;
  };
  const rowIds = (tree: ReactTestRenderer.ReactTestRenderer) => [
    ...new Set(
      tree.root
        .findAll(
          node =>
            /^chat-row-/.test(String(node.props.testID ?? '')) &&
            typeof node.props.onPress === 'function',
        )
        .map(node => String(node.props.testID).replace('chat-row-', '')),
    ),
  ];
  const type = (tree: ReactTestRenderer.ReactTestRenderer, text: string) =>
    act(() => {
      tree.root
        .findByProps({ testID: 'chat-search-input' })
        .props.onChangeText(text);
    });

  beforeAll(() => new Promise(resolve => setImmediate(resolve)));
  beforeEach(() => {
    useChatStore.setState({ chats: CHATS });
  });
  afterEach(() => {
    act(() => mounted.splice(0).forEach(tree => tree.unmount()));
  });

  it('shows a search field with a magnifier above the list', () => {
    const tree = render();

    expect(
      tree.root.findAllByProps({ testID: 'search-icon' }).length,
    ).toBeGreaterThan(0);
    expect(
      tree.root.findByProps({ testID: 'chat-search-input' }).props.placeholder,
    ).toBe('Поиск');
    expect(rowIds(tree)).toEqual(['saved-messages', 'a', 'b', 'c']);
  });

  it('filters as you type, by name or last message', () => {
    const tree = render();

    type(tree, 'bob');
    expect(rowIds(tree)).toEqual(['b']);

    type(tree, 'ВСТРЕЧ');
    expect(rowIds(tree)).toEqual(['a']);
  });

  it('says so when nothing matches, and the clear button brings all back', () => {
    const tree = render();

    type(tree, 'нет такого');
    expect(rowIds(tree)).toEqual([]);
    expect(
      tree.root
        .findAllByType(Text)
        .some(node => node.props.children === 'Ничего не найдено'),
    ).toBe(true);

    act(() => {
      tree.root
        .findAll(
          node =>
            node.props.testID === 'chat-search-clear' &&
            typeof node.props.onPress === 'function',
        )[0]
        .props.onPress();
    });
    expect(rowIds(tree)).toEqual(['saved-messages', 'a', 'b', 'c']);
    expect(
      tree.root.findAllByProps({ testID: 'chat-search-clear' }),
    ).toHaveLength(0);
  });

  it('searches inside the archive tab only there', () => {
    const tree = render();

    type(tree, 'дима');
    expect(rowIds(tree)).toEqual([]);

    act(() => {
      tree.root
        .findAll(
          node =>
            node.props.testID === 'tab-archive' &&
            typeof node.props.onPress === 'function',
        )[0]
        .props.onPress();
    });
    expect(rowIds(tree)).toEqual(['d']);
  });
});
