// Три функции чата на экране: реакции (ряд по долгому нажатию, плашки под
// пузырём), геолокация (вложение → отправка, карточка, «открыть в картах») и
// групповые чаты (список чатов, шапка с участниками, CreateGroupScreen).
import React from 'react';
import { ActionSheetIOS, Alert, Linking, Platform, Text } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import Geolocation from 'react-native-geolocation-service';
import ChatScreen from '../src/screens/ChatScreen';
import ChatListScreen from '../src/screens/ChatListScreen';
import CreateGroupScreen, {
  groupCandidates,
} from '../src/screens/CreateGroupScreen';
import MessageActionsSheet from '../src/components/chat/MessageActionsSheet';
import GroupMembersSheet from '../src/components/chat/GroupMembersSheet';
import { membersLabel } from '../src/components/chat/groupLabels';
import {
  useChatStore,
  type Chat,
  type Message,
} from '../src/store/useChatStore';
import * as MessengerService from '../src/MessengerService';
import * as MessengerReactions from '../src/MessengerReactions';
import * as MessengerGroups from '../src/MessengerGroups';

const mockNavigate = jest.fn();

jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return { SafeAreaView: View };
});

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: mockNavigate }),
}));

jest.mock('../src/MessengerService', () => ({
  sendMessage: jest.fn(async () => 'sent'),
  sendMediaMessage: jest.fn(async () => 'sent'),
  MediaSendError: class MediaSendError extends Error {},
}));

jest.mock('../src/MessengerReactions', () => ({
  reactToMessage: jest.fn(async () => {}),
}));

jest.mock('../src/MessengerKeyExchange', () => ({
  announceWalletKey: jest.fn(async () => {}),
}));

jest.mock('../src/MessengerGroups', () => {
  class GroupCreateError extends Error {}
  return { GroupCreateError, createGroup: jest.fn() };
});

const ALICE = '0x1111111111111111111111111111111111111111';
const BOB = '0x2222222222222222222222222222222222222222';
const geo = Geolocation as unknown as {
  requestAuthorization: jest.Mock;
  getCurrentPosition: jest.Mock;
};

const mounted: ReactTestRenderer.ReactTestRenderer[] = [];
const keep = (tree: ReactTestRenderer.ReactTestRenderer) => {
  mounted.push(tree);
  return tree;
};

const renderChat = (chatId: string) => {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  act(() => {
    tree = ReactTestRenderer.create(
      <ChatScreen
        navigation={{ goBack: jest.fn() } as never}
        route={{ key: 'Chat', name: 'Chat', params: { chatId } }}
      />,
    );
  });
  return keep(tree);
};

const texts = (tree: ReactTestRenderer.ReactTestRenderer) =>
  tree.root
    .findAllByType(Text)
    .map(node => [node.props.children].flat().join(''));

const msg = (overrides: Partial<Message>): Message => ({
  id: 'm1',
  chatId: 'c1',
  text: 'Hi',
  senderId: ALICE,
  timestamp: Date.now() - 60_000,
  status: 'sent',
  ...overrides,
});

const directChat: Chat = {
  id: 'c1',
  name: 'Alice',
  lastMessage: '',
  unreadCount: 0,
  peerAddress: ALICE,
};
const groupChat: Chat = {
  id: 'g1',
  name: 'Поход',
  lastMessage: '',
  unreadCount: 0,
  groupId: 'group-xyz',
  participants: [ALICE, BOB],
};

const originalOS = Platform.OS;

// Импорт стора запускает hydrate(); сначала дожидаемся его.
beforeAll(() => new Promise(resolve => setImmediate(resolve)));

beforeEach(() => {
  useChatStore.setState({
    chats: [directChat, groupChat],
    messages: { c1: [], g1: [] },
    currentChatId: null,
  });
});

afterEach(() => {
  act(() => mounted.splice(0).forEach(tree => tree.unmount()));
  Platform.OS = originalOS;
  jest.clearAllMocks();
  jest.restoreAllMocks();
});

describe('reactions', () => {
  it('the long-press sheet shows ❤️ 👍 🔥 😂 😮 and a tap reacts', async () => {
    useChatStore.setState({ messages: { c1: [msg({ id: 'in1' })], g1: [] } });
    const tree = renderChat('c1');

    act(() => {
      tree.root.findByProps({ testID: 'bubble-in1' }).props.onLongPress();
    });
    const row = tree.root.findByProps({ testID: 'reaction-row' });
    expect(
      row
        .findAllByType(Text)
        .map(node => node.props.children)
        .join(' '),
    ).toBe('❤️ 👍 🔥 😂 😮');

    await act(async () => {
      tree.root.findByProps({ testID: 'react-🔥' }).props.onPress();
    });

    expect(MessengerReactions.reactToMessage).toHaveBeenCalledWith(
      'c1',
      'in1',
      '🔥',
    );
    expect(tree.root.findAllByType(MessageActionsSheet)[0].props.visible).toBe(
      false,
    );
  });

  it('highlights your current reaction in the sheet', () => {
    useChatStore.setState({
      messages: { c1: [msg({ id: 'in1', reactions: { me: '😂' } })], g1: [] },
    });
    const tree = renderChat('c1');

    act(() => {
      tree.root.findByProps({ testID: 'bubble-in1' }).props.onLongPress();
    });

    expect(
      tree.root.findAllByProps({ testID: 'react-😂' })[0].props
        .accessibilityState,
    ).toEqual({ selected: true });
  });

  it('draws chips with counts under the bubble; a tap toggles yours', async () => {
    useChatStore.setState({
      messages: {
        c1: [
          msg({
            id: 'in1',
            reactions: { me: '❤️', [ALICE]: '❤️', [BOB]: '👍' },
          }),
        ],
        g1: [],
      },
    });
    const tree = renderChat('c1');

    const pills = tree.root.findByProps({ testID: 'reaction-pills' });
    expect(texts(tree)).toEqual(expect.arrayContaining(['❤️', '2', '👍']));
    const heart = pills.findAll(
      node =>
        node.props.testID === 'reaction-pill-❤️' &&
        typeof node.props.onPress === 'function',
    )[0];
    expect(heart.props.accessibilityState).toEqual({ selected: true });

    await act(async () => heart.props.onPress());

    expect(MessengerReactions.reactToMessage).toHaveBeenCalledWith(
      'c1',
      'in1',
      '❤️',
    );
  });

  it('no chips without reactions', () => {
    useChatStore.setState({ messages: { c1: [msg({ id: 'in1' })], g1: [] } });
    const tree = renderChat('c1');

    expect(tree.root.findAllByProps({ testID: 'reaction-pills' })).toHaveLength(
      0,
    );
  });
});

describe('location', () => {
  const MOSCOW_TEXT = '[LOCATION:55.751244:37.618423]';

  beforeEach(() => {
    geo.requestAuthorization.mockResolvedValue('granted');
    geo.getCurrentPosition.mockImplementation(success =>
      success({
        coords: { latitude: 55.751244, longitude: 37.618423 },
        timestamp: 0,
      }),
    );
  });

  it('«Геолокация» in the attach menu sends [LOCATION:lat:lon]', async () => {
    Platform.OS = 'ios';
    jest
      .spyOn(ActionSheetIOS, 'showActionSheetWithOptions')
      .mockImplementation((_options, callback) => callback(3));
    const tree = renderChat('c1');

    await act(async () => {
      tree.root.findByProps({ testID: 'attach-button' }).props.onPress();
    });

    expect(geo.requestAuthorization).toHaveBeenCalledWith('whenInUse');
    expect(MessengerService.sendMessage).toHaveBeenCalledWith(
      'c1',
      MOSCOW_TEXT,
    );
  });

  it('works from the Android sheet too', async () => {
    Platform.OS = 'android';
    jest
      .spyOn(require('react-native').PermissionsAndroid, 'requestMultiple')
      .mockResolvedValue({
        'android.permission.ACCESS_FINE_LOCATION': 'granted',
        'android.permission.ACCESS_COARSE_LOCATION': 'granted',
      });
    const tree = renderChat('c1');

    act(() => {
      tree.root.findByProps({ testID: 'attach-button' }).props.onPress();
    });
    await act(async () => {
      tree.root.findByProps({ testID: 'action-location' }).props.onPress();
    });

    expect(MessengerService.sendMessage).toHaveBeenCalledWith(
      'c1',
      MOSCOW_TEXT,
    );
  });

  it('a refused permission tells the user and sends nothing', async () => {
    Platform.OS = 'ios';
    geo.requestAuthorization.mockResolvedValue('denied');
    jest
      .spyOn(ActionSheetIOS, 'showActionSheetWithOptions')
      .mockImplementation((_options, callback) => callback(3));
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const tree = renderChat('c1');

    await act(async () => {
      tree.root.findByProps({ testID: 'attach-button' }).props.onPress();
    });

    expect(alert).toHaveBeenCalledWith(
      'Геолокация не отправлена',
      'Нет доступа к геолокации. Разрешите его в настройках телефона.',
    );
    expect(MessengerService.sendMessage).not.toHaveBeenCalled();
  });

  it('draws a location message as a card that opens the maps app', async () => {
    Platform.OS = 'android';
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    useChatStore.setState({
      messages: { c1: [msg({ id: 'loc', text: MOSCOW_TEXT })], g1: [] },
    });
    const tree = renderChat('c1');

    const card = tree.root.findByProps({ testID: 'location-card' });
    expect(texts(tree)).toContain('55.751244, 37.618423');
    // Сырой маркер никогда не показывается текстом.
    expect(texts(tree).some(text => text.includes('[LOCATION'))).toBe(false);
    await act(async () => {
      card
        .findAll(
          node =>
            node.props.testID === 'location-open' &&
            typeof node.props.onPress === 'function',
        )[0]
        .props.onPress();
    });

    expect(open).toHaveBeenCalledWith(
      'geo:55.751244,37.618423?q=55.751244,37.618423',
    );
  });

  it('text around the marker stays plain text', () => {
    useChatStore.setState({
      messages: { c1: [msg({ id: 't', text: `look ${MOSCOW_TEXT}` })], g1: [] },
    });
    const tree = renderChat('c1');

    expect(tree.root.findAllByProps({ testID: 'location-card' })).toHaveLength(
      0,
    );
  });
});

describe('wallet key when a chat opens', () => {
  const announce = () =>
    require('../src/MessengerKeyExchange').announceWalletKey as jest.Mock;

  afterEach(() => useChatStore.setState({ hiddenRead: false }));

  it('announces our key in a direct chat', () => {
    renderChat('c1');

    expect(announce()).toHaveBeenCalledTimes(1);
    expect(announce()).toHaveBeenCalledWith(ALICE);
  });

  it('does not announce in a group', () => {
    renderChat('g1');

    expect(announce()).not.toHaveBeenCalled();
  });

  it('stays silent in hidden mode, so the peer cannot tell the chat was opened', () => {
    useChatStore.setState({ hiddenRead: true });

    renderChat('c1');

    expect(announce()).not.toHaveBeenCalled();
  });
});

describe('group chat screen', () => {
  it('shows the group name and member count; a tap lists the members', () => {
    const tree = renderChat('g1');

    expect(
      tree.root.findByProps({ testID: 'group-members-count' }).props.children,
    ).toBe('3 участника');
    expect(tree.root.findAllByProps({ testID: 'peer-address' })).toHaveLength(
      0,
    );
    const sheet = () => tree.root.findByType(GroupMembersSheet);
    expect(sheet().props.visible).toBe(false);

    act(() => {
      tree.root
        .findAll(
          node =>
            node.props.testID === 'group-header' &&
            typeof node.props.onPress === 'function',
        )[0]
        .props.onPress();
    });

    expect(sheet().props.visible).toBe(true);
    expect(sheet().props.participants).toEqual([ALICE, BOB]);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Вы', ALICE, BOB]));
  });

  it('peer bubbles in a group show who wrote them', () => {
    useChatStore.setState({
      messages: {
        c1: [],
        g1: [
          msg({ id: 'a1', chatId: 'g1', senderId: ALICE }),
          msg({ id: 'b1', chatId: 'g1', senderId: BOB }),
        ],
      },
    });
    const tree = renderChat('g1');

    expect(tree.root.findByProps({ testID: 'author-a1' }).props.children).toBe(
      '0x1111…1111',
    );
    expect(tree.root.findByProps({ testID: 'author-b1' }).props.children).toBe(
      '0x2222…2222',
    );
  });

  it('names a group author after the address book entry', () => {
    useChatStore.setState({
      contacts: { [ALICE.toLowerCase()]: 'Маша' },
      messages: {
        c1: [],
        g1: [
          msg({ id: 'a1', chatId: 'g1', senderId: ALICE }),
          msg({ id: 'b1', chatId: 'g1', senderId: BOB }),
        ],
      },
    });
    const tree = renderChat('g1');

    expect(tree.root.findByProps({ testID: 'author-a1' }).props.children).toBe(
      'Маша',
    );
    expect(tree.root.findByProps({ testID: 'author-b1' }).props.children).toBe(
      '0x2222…2222',
    );
    act(() => useChatStore.setState({ contacts: {} }));
  });

  it.each(['c1', 'g1'])('marks the pinned chat %s in its header', chatId => {
    const pin = (pinned: boolean) =>
      useChatStore.setState(state => ({
        chats: state.chats.map(chat =>
          chat.id === chatId ? { ...chat, isPinned: pinned } : chat,
        ),
      }));
    useChatStore.setState({ messages: { c1: [], g1: [] } });
    const tree = renderChat(chatId);
    expect(tree.root.findAllByProps({ testID: 'chat-pin-icon' })).toEqual([]);

    act(() => pin(true));
    expect(
      tree.root.findAllByProps({ testID: 'chat-pin-icon' }).length,
    ).toBeGreaterThan(0);
    act(() => pin(false));
  });

  it('a 1:1 chat has no author labels and no member count', () => {
    useChatStore.setState({ messages: { c1: [msg({ id: 'a1' })], g1: [] } });
    const tree = renderChat('c1');

    expect(tree.root.findAllByProps({ testID: 'author-a1' })).toHaveLength(0);
    expect(
      tree.root.findAllByProps({ testID: 'group-members-count' }),
    ).toHaveLength(0);
  });
});

describe('chat list', () => {
  const renderList = () => {
    let tree!: ReactTestRenderer.ReactTestRenderer;
    act(() => {
      tree = ReactTestRenderer.create(<ChatListScreen />);
    });
    return keep(tree);
  };

  it('marks groups with the group icon and the member count', () => {
    const tree = renderList();

    const row = tree.root.findAll(
      node =>
        node.props.testID === 'chat-row-g1' &&
        typeof node.props.onPress === 'function',
    )[0];
    expect(row.findAllByProps({ testID: 'group-icon' }).length).toBeGreaterThan(
      0,
    );
    expect(
      tree.root.findByProps({ testID: 'group-size-g1' }).props.children,
    ).toBe('3 участника');
    expect(tree.root.findAllByProps({ testID: 'group-size-c1' })).toHaveLength(
      0,
    );
  });

  it('the group button in the header opens CreateGroup', () => {
    const tree = renderList();

    act(() => {
      tree.root
        .findAll(
          node =>
            node.props.testID === 'create-group-button' &&
            typeof node.props.onPress === 'function',
        )[0]
        .props.onPress();
    });

    expect(mockNavigate).toHaveBeenCalledWith('CreateGroup');
  });

  it('Russian plural for member counts', () => {
    expect([1, 2, 4, 5, 11, 12, 14, 21, 22, 25, 101].map(membersLabel)).toEqual(
      [
        '1 участник',
        '2 участника',
        '4 участника',
        '5 участников',
        '11 участников',
        '12 участников',
        '14 участников',
        '21 участник',
        '22 участника',
        '25 участников',
        '101 участник',
      ],
    );
  });
});

describe('CreateGroupScreen', () => {
  const navigation = { goBack: jest.fn(), replace: jest.fn() };
  const createGroup = MessengerGroups.createGroup as jest.Mock;

  const renderCreate = () => {
    let tree!: ReactTestRenderer.ReactTestRenderer;
    act(() => {
      tree = ReactTestRenderer.create(
        <CreateGroupScreen
          navigation={navigation as never}
          route={{ key: 'CreateGroup', name: 'CreateGroup' } as never}
        />,
      );
    });
    return keep(tree);
  };

  const press = (tree: ReactTestRenderer.ReactTestRenderer, testID: string) =>
    tree.root
      .findAll(
        node =>
          node.props.testID === testID &&
          typeof node.props.onPress === 'function',
      )[0]
      .props.onPress();

  beforeEach(() => {
    useChatStore.setState({
      chats: [
        directChat,
        {
          id: 'c2',
          name: 'Bob',
          lastMessage: '',
          unreadCount: 0,
          peerAddress: BOB,
        },
        groupChat,
        { id: 'demo', name: 'Demo', lastMessage: '', unreadCount: 0 },
        {
          id: 'saved-messages',
          name: 'Saved',
          lastMessage: '',
          unreadCount: 0,
        },
      ],
    });
  });

  it('lists only contacts with an address (no groups, demo or Saved)', () => {
    expect(
      groupCandidates(useChatStore.getState().chats).map(chat => chat.id),
    ).toEqual(['c1', 'c2']);
    const tree = renderCreate();

    expect(
      tree.root.findAllByProps({ testID: 'checkbox-c1' }).length,
    ).toBeGreaterThan(0);
    expect(tree.root.findAllByProps({ testID: 'checkbox-g1' })).toHaveLength(0);
  });

  it('needs a name and at least one person before Create is enabled', () => {
    const tree = renderCreate();
    const button = () =>
      tree.root.findAll(
        node =>
          node.props.testID === 'create-group-button' &&
          node.props.disabled !== undefined,
      )[0];

    expect(button().props.disabled).toBe(true);
    act(() =>
      tree.root
        .findByProps({ testID: 'group-name-input' })
        .props.onChangeText('Поход'),
    );
    expect(button().props.disabled).toBe(true);
    act(() => press(tree, 'contact-c1'));
    expect(button().props.disabled).toBe(false);
  });

  it('checkboxes select several people; a second tap unselects', () => {
    const tree = renderCreate();

    act(() => press(tree, 'contact-c1'));
    act(() => press(tree, 'contact-c2'));
    act(() => press(tree, 'contact-c2'));

    const checked = (id: string) =>
      tree.root.findAll(
        node =>
          node.props.testID === `contact-${id}` &&
          node.props.accessibilityState !== undefined,
      )[0].props.accessibilityState.checked;
    expect(checked('c1')).toBe(true);
    expect(checked('c2')).toBe(false);
  });

  it('creates the group with the chosen addresses and opens it', async () => {
    createGroup.mockResolvedValue({ id: 'new-chat' });
    const tree = renderCreate();

    act(() =>
      tree.root
        .findByProps({ testID: 'group-name-input' })
        .props.onChangeText('Поход'),
    );
    act(() => press(tree, 'contact-c1'));
    act(() => press(tree, 'contact-c2'));
    await act(async () => press(tree, 'create-group-button'));

    expect(createGroup).toHaveBeenCalledWith('Поход', [ALICE, BOB]);
    expect(navigation.replace).toHaveBeenCalledWith('Chat', {
      chatId: 'new-chat',
    });
  });

  it('shows the GroupCreateError text, and only that', async () => {
    createGroup.mockRejectedValueOnce(
      new MessengerGroups.GroupCreateError(
        'Группу можно создать только онлайн',
      ),
    );
    const tree = renderCreate();
    act(() =>
      tree.root
        .findByProps({ testID: 'group-name-input' })
        .props.onChangeText('G'),
    );
    act(() => press(tree, 'contact-c1'));

    await act(async () => press(tree, 'create-group-button'));
    expect(
      tree.root.findByProps({ testID: 'group-error' }).props.children,
    ).toBe('Группу можно создать только онлайн');

    createGroup.mockRejectedValueOnce(new Error('/secret/grpc'));
    await act(async () => press(tree, 'create-group-button'));
    expect(
      tree.root.findByProps({ testID: 'group-error' }).props.children,
    ).toBe('Не удалось создать группу.');
    expect(navigation.replace).not.toHaveBeenCalled();
  });

  it('a double tap creates one group', async () => {
    let finish!: (chat: { id: string }) => void;
    createGroup.mockReturnValue(
      new Promise(resolve => {
        finish = resolve;
      }),
    );
    const tree = renderCreate();
    act(() =>
      tree.root
        .findByProps({ testID: 'group-name-input' })
        .props.onChangeText('G'),
    );
    act(() => press(tree, 'contact-c1'));
    const button = tree.root.findAll(
      node =>
        node.props.testID === 'create-group-button' &&
        typeof node.props.onPress === 'function',
    )[0];

    await act(async () => {
      button.props.onPress();
      button.props.onPress();
      finish({ id: 'x' });
    });

    expect(createGroup).toHaveBeenCalledTimes(1);
  });

  it('says so when there are no contacts to add', () => {
    useChatStore.setState({ chats: [groupChat] });
    const tree = renderCreate();

    expect(
      tree.root.findAllByProps({ testID: 'no-contacts' }).length,
    ).toBeGreaterThan(0);
  });
});
