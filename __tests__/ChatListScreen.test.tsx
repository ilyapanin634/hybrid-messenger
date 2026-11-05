import React from 'react';
import { ActionSheetIOS, Alert, Platform, Text } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import ChatListScreen from '../src/screens/ChatListScreen';
import { DatabaseService } from '../src/services/DatabaseService';
import { useChatStore, type Chat } from '../src/store/useChatStore';

const mockNavigate = jest.fn();

jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return { SafeAreaView: View };
});

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: mockNavigate }),
}));

beforeAll(() => new Promise(resolve => setImmediate(resolve)));

const chat = (id: string, name: string, extra: Partial<Chat> = {}): Chat => ({
  id,
  name,
  lastMessage: '',
  unreadCount: 0,
  ...extra,
});

const originalOS = Platform.OS;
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

beforeEach(() => {
  jest.clearAllMocks();
  useChatStore.setState({
    chats: [
      chat('a', 'Alice'),
      chat('b', 'Bob', { isArchived: true }),
      chat('saved-messages', 'Saved Messages'),
      chat('c', 'Carol', { isArchived: true }),
    ],
  });
});

afterEach(() => {
  Platform.OS = originalOS;
  act(() => mounted.splice(0).forEach(tree => tree.unmount()));
  jest.restoreAllMocks();
});

it('pins Saved Messages at the top with a bookmark icon', () => {
  const tree = render();

  expect(rowIds(tree)).toEqual(['saved-messages', 'a']);

  const saved = tree.root.findByProps({ testID: 'chat-row-saved-messages' });
  expect(
    saved.findAllByProps({ testID: 'bookmark-icon' }).length,
  ).toBeGreaterThan(0);
  const alice = tree.root.findByProps({ testID: 'chat-row-a' });
  expect(alice.findAllByProps({ testID: 'bookmark-icon' })).toHaveLength(0);
  expect(alice.findAllByType(Text)[0].props.children).toBe('A');

  act(() => saved.props.onPress());
  expect(mockNavigate).toHaveBeenCalledWith('Chat', {
    chatId: 'saved-messages',
  });
});

describe('archive tab', () => {
  it('hides archived chats from the main list and shows them under "Архив"', () => {
    const tree = render();
    expect(rowIds(tree)).not.toContain('b');

    const tab = tree.root.findByProps({ testID: 'tab-archive' });
    expect(tab.findAllByType(Text).map(node => node.props.children)).toContain(
      'Архив (2)',
    );
    act(() => tab.props.onPress());

    expect(rowIds(tree)).toEqual(['b', 'c']);

    act(() => tree.root.findByProps({ testID: 'tab-chats' }).props.onPress());
    expect(rowIds(tree)).toEqual(['saved-messages', 'a']);
  });

  it('says so when the archive is empty', () => {
    useChatStore.setState({ chats: [chat('a', 'Alice')] });
    const tree = render();

    act(() => tree.root.findByProps({ testID: 'tab-archive' }).props.onPress());

    expect(
      tree.root.findAllByProps({ testID: 'archive-empty' }).length,
    ).toBeGreaterThan(0);
  });

  it('archives a chat with the swipe action', async () => {
    const save = jest
      .spyOn(DatabaseService, 'setChatArchived')
      .mockResolvedValue();
    const tree = render();

    await act(async () => {
      tree.root.findByProps({ testID: 'archive-action-a' }).props.onPress();
    });

    expect(save).toHaveBeenCalledWith('a', true);
    expect(rowIds(tree)).toEqual(['saved-messages']);
    expect(
      useChatStore.getState().chats.find(c => c.id === 'a')?.isArchived,
    ).toBe(true);
  });

  it('restores an archived chat from the archive tab', async () => {
    const save = jest
      .spyOn(DatabaseService, 'setChatArchived')
      .mockResolvedValue();
    const tree = render();
    act(() => tree.root.findByProps({ testID: 'tab-archive' }).props.onPress());

    await act(async () => {
      tree.root.findByProps({ testID: 'archive-action-b' }).props.onPress();
    });

    expect(save).toHaveBeenCalledWith('b', false);
    expect(rowIds(tree)).toEqual(['c']);
  });

  it('archives with a long press menu on Android', async () => {
    Platform.OS = 'android';
    const save = jest
      .spyOn(DatabaseService, 'setChatArchived')
      .mockResolvedValue();
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const tree = render();

    act(() =>
      tree.root.findByProps({ testID: 'chat-row-a' }).props.onLongPress(),
    );
    const buttons = alert.mock.calls[0][2] ?? [];
    expect(buttons.map(button => button.text)).toEqual([
      'Закрепить',
      'Архивировать',
      'Отмена',
    ]);
    await act(async () => {
      buttons[1].onPress?.();
    });

    expect(save).toHaveBeenCalledWith('a', true);
  });

  it('offers to restore on iOS for an archived chat', async () => {
    Platform.OS = 'ios';
    const save = jest
      .spyOn(DatabaseService, 'setChatArchived')
      .mockResolvedValue();
    const sheet = jest
      .spyOn(ActionSheetIOS, 'showActionSheetWithOptions')
      .mockImplementation((_options, callback) => callback(1));
    const tree = render();
    act(() => tree.root.findByProps({ testID: 'tab-archive' }).props.onPress());

    await act(async () => {
      tree.root.findByProps({ testID: 'chat-row-b' }).props.onLongPress();
    });

    expect(sheet).toHaveBeenCalledWith(
      expect.objectContaining({
        options: ['Закрепить', 'Вернуть из архива', 'Отмена'],
      }),
      expect.any(Function),
    );
    expect(save).toHaveBeenCalledWith('b', false);
  });

  it('cannot archive Saved Messages', () => {
    const tree = render();

    const saved = tree.root.findByProps({ testID: 'chat-row-saved-messages' });
    expect(saved.props.onLongPress).toBeUndefined();
    expect(
      tree.root.findAllByProps({ testID: 'archive-action-saved-messages' }),
    ).toHaveLength(0);
  });
});

it('opens the profile from the header', () => {
  const tree = render();

  act(() =>
    tree.root.findByProps({ testID: 'profile-button' }).props.onPress(),
  );

  expect(mockNavigate).toHaveBeenCalledWith('Profile');
  expect(
    tree.root.findAllByProps({ testID: 'profile-icon' }).length,
  ).toBeGreaterThan(0);
});

describe('list and rows', () => {
  const { FlashList } = require('@shopify/flash-list');

  it('renders the chats in a FlashList', () => {
    useChatStore.setState({
      chats: [chat('a', 'Alice'), chat('b', 'Bob')],
    });
    const tree = render();

    const list = tree.root.findByType(FlashList);
    expect(list.props.data.map((item: Chat) => item.id)).toEqual(['a', 'b']);
    expect(rowIds(tree)).toEqual(expect.arrayContaining(['a', 'b']));
  });

  it('presses a row more gently than a button', () => {
    useChatStore.setState({ chats: [chat('a', 'Alice')] });
    const tree = render();

    const row = tree.root
      .findAll(node => node.props.testID === 'chat-row-a')
      .find(node => node.props.pressedScale !== undefined)!;
    expect(row.props.pressedScale).toBeGreaterThan(0.95);
  });
});
