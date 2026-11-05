import React from 'react';
import {
  ActionSheetIOS,
  Alert,
  AppState,
  Image,
  Platform,
  ScrollView,
  Text,
} from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import ChatScreen from '../src/screens/ChatScreen';
import MessageBubble from '../src/components/chat/MessageBubble';
import MessageActionsSheet from '../src/components/chat/MessageActionsSheet';
import DateChip from '../src/components/chat/DateChip';
import { formatTime } from '../src/components/chat/chatItems';
import { useChatStore, type Message } from '../src/store/useChatStore';
import * as MediaService from '../src/services/MediaService';
import * as VoiceService from '../src/services/VoiceService';
import { usePlayer } from '../src/services/VoicePlayer';
import { DatabaseService } from '../src/services/DatabaseService';
import * as MessengerService from '../src/MessengerService';
import { trigger as hapticTrigger } from 'react-native-haptic-feedback';
import { FlashList } from '@shopify/flash-list';
import { BlurView } from '@react-native-community/blur';
import { StyleSheet } from 'react-native';

jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return { SafeAreaView: View };
});

jest.mock('../src/MessengerService', () => ({
  sendMessage: jest.fn(async () => 'sent'),
  sendMediaMessage: jest.fn(async () => 'sent'),
  MediaSendError: class MediaSendError extends Error {},
}));

const PEER = '0xd8Da6BF26964Af9d7eeD9E10C3C4A5F7B0e1f1a3';
const HOUR = 60 * 60 * 1000;
const now = Date.now();
// Фиксированные минуты от начала текущего дня, чтобы тест не падал сразу после полуночи.
const startOfToday = new Date(now).setHours(0, 0, 0, 0);
const today = (minute: number) => startOfToday + (60 - minute) * 60 * 1000;

const history: Message[] = [
  {
    id: 'old',
    chatId: 'c1',
    text: 'Last week',
    senderId: PEER,
    timestamp: now - 7 * 24 * HOUR,
  },
  {
    id: 'in1',
    chatId: 'c1',
    text: 'Hi!',
    senderId: PEER,
    timestamp: today(30),
  },
  {
    id: 'in2',
    chatId: 'c1',
    text: 'Are you there?',
    senderId: PEER,
    timestamp: today(29),
  },
  {
    id: 'out1',
    chatId: 'c1',
    text: 'Sending',
    senderId: 'me',
    timestamp: today(20),
    status: 'pending',
  },
  {
    id: 'out2',
    chatId: 'c1',
    text: 'Done',
    senderId: 'me',
    timestamp: today(19),
    status: 'sent',
  },
  {
    id: 'out3',
    chatId: 'c1',
    text: 'Oops',
    senderId: 'me',
    timestamp: today(18),
    status: 'failed',
  },
  {
    id: 'out4',
    chatId: 'c1',
    text: 'Offline',
    senderId: 'me',
    timestamp: today(17),
    status: 'mesh',
  },
];

const mounted: ReactTestRenderer.ReactTestRenderer[] = [];

const renderChat = () => {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  act(() => {
    tree = ReactTestRenderer.create(
      <ChatScreen
        navigation={{ goBack: jest.fn() } as never}
        route={{ key: 'Chat', name: 'Chat', params: { chatId: 'c1' } }}
      />,
    );
  });
  mounted.push(tree);
  return tree;
};

const texts = (tree: ReactTestRenderer.ReactTestRenderer) =>
  tree.root
    .findAllByType(Text)
    .map(node => [node.props.children].flat().join(''));

const bubbles = (tree: ReactTestRenderer.ReactTestRenderer) =>
  tree.root.findAllByType(MessageBubble);

// Меню сообщения по долгому нажатию (первый MessageActionsSheet).
const actionsSheet = (tree: ReactTestRenderer.ReactTestRenderer) =>
  tree.root.findAllByType(MessageActionsSheet)[0];

// Импорт стора запускает hydrate(); сначала дожидаемся его.
beforeAll(() => new Promise(resolve => setImmediate(resolve)));

beforeEach(() => {
  // Предыдущие вызовы restoreAllMocks() стирают jest.fn, который RN ставит сюда.
  jest
    .spyOn(AppState, 'addEventListener')
    .mockReturnValue({ remove: jest.fn() } as never);
  useChatStore.setState({
    chats: [
      {
        id: 'c1',
        name: 'Alice',
        lastMessage: '',
        unreadCount: 0,
        peerAddress: PEER,
      },
    ],
    messages: { c1: history },
    currentChatId: null,
  });
});

afterEach(() => {
  act(() => mounted.splice(0).forEach(tree => tree.unmount()));
  jest.clearAllMocks();
});

it('shows a date chip for each day', () => {
  const tree = renderChat();

  const labels = tree.root
    .findAllByType(DateChip)
    .map(chip => chip.props.label);
  expect(labels).toHaveLength(2);
  // Перевёрнутый список рендерит самые новые строки первыми.
  expect(labels[0]).toBe('Today');
});

it('renders the list inverted, newest message first', () => {
  const tree = renderChat();

  const list = tree.root.findByProps({ testID: 'message-list' });
  expect(list.props.inverted).toBe(true);
  const keys = bubbles(tree).map(bubble => bubble.props.item.key);
  expect(keys[0]).toBe(history[history.length - 1].id);
});

it('loads older messages when the end of the list is reached', () => {
  const original = useChatStore.getState().loadOlderMessages;
  const loadOlder = jest.fn().mockResolvedValue(undefined);
  useChatStore.setState({
    loadOlderMessages: loadOlder,
    hasMoreMessages: { c1: true },
  });
  const tree = renderChat();

  act(() => {
    tree.root.findByProps({ testID: 'message-list' }).props.onEndReached();
  });

  expect(loadOlder).toHaveBeenCalledWith('c1');
  act(() => {
    useChatStore.setState({ loadOlderMessages: original, hasMoreMessages: {} });
  });
});

it("doesn't ask for older messages when the history is fully loaded", () => {
  const original = useChatStore.getState().loadOlderMessages;
  const loadOlder = jest.fn().mockResolvedValue(undefined);
  useChatStore.setState({
    loadOlderMessages: loadOlder,
    hasMoreMessages: { c1: false },
  });
  const tree = renderChat();

  act(() => {
    tree.root.findByProps({ testID: 'message-list' }).props.onEndReached();
  });

  expect(loadOlder).not.toHaveBeenCalled();
  act(() => {
    useChatStore.setState({ loadOlderMessages: original, hasMoreMessages: {} });
  });
});

it('shows the send time under every message', () => {
  const tree = renderChat();

  for (const message of history) {
    expect(texts(tree)).toContain(formatTime(message.timestamp));
  }
});

it.each([
  ['out1', 'pending', 'Sending'],
  ['out2', 'sent', 'Sent'],
  ['out3', 'failed', 'Not sent'],
  ['out4', 'mesh', 'Sent via Bluetooth'],
])('marks %s with the %s icon', (id, status, label) => {
  const tree = renderChat();

  const bubble = tree.root.findByProps({ testID: `message-${id}` });
  const icon = bubble.findByProps({ testID: `status-${status}` });
  expect(icon.props.accessibilityLabel).toBe(label);
});

it('shows status icons only on my messages', () => {
  const tree = renderChat();

  const incoming = tree.root.findByProps({ testID: 'message-in1' });
  expect(
    incoming.findAll(node => /^status-/.test(node.props.testID ?? '')),
  ).toHaveLength(0);
});

it("shows the peer's avatar once per group, on its last message", () => {
  const tree = renderChat();

  const withAvatar = bubbles(tree)
    .filter(bubble => bubble.findAllByProps({ testID: 'avatar' }).length > 0)
    .map(bubble => bubble.props.item.key);
  // "old" один в своём дне; "in1" и "in2" образуют одну группу.
  expect(withAvatar).toEqual(['in2', 'old']);
  const letters = tree.root
    .findAllByProps({ testID: 'avatar' })
    .map(avatar => avatar.findByType(Text).props.children);
  expect(new Set(letters)).toEqual(new Set(['D']));
});

it('animates only messages that arrive while the chat is open', () => {
  const tree = renderChat();
  expect(bubbles(tree).every(bubble => !bubble.props.animateIn)).toBe(true);

  act(() => {
    useChatStore.setState({
      messages: {
        c1: [
          ...history,
          {
            id: 'new',
            chatId: 'c1',
            text: 'New!',
            senderId: PEER,
            timestamp: today(1),
          },
        ],
      },
    });
  });

  const animated = bubbles(tree)
    .filter(bubble => bubble.props.animateIn)
    .map(bubble => bubble.props.item.key);
  expect(animated).toEqual(['new']);
});

// FlashList прокручивает через свой внутренний ScrollView: смещение 0
// перевёрнутого списка — самое новое сообщение.
it('scrolls to the latest message when content grows', () => {
  const scrollToEnd = jest
    .spyOn(ScrollView.prototype, 'scrollTo')
    .mockImplementation(() => {});
  const tree = renderChat();

  act(() => {
    tree.root
      .findByProps({ testID: 'message-list' })
      .props.onContentSizeChange(320, 900);
  });

  expect(scrollToEnd).toHaveBeenCalledWith({ x: 0, y: 0, animated: true });
  scrollToEnd.mockRestore();
});

it("doesn't yank the user down while they read history", () => {
  const scrollToEnd = jest
    .spyOn(ScrollView.prototype, 'scrollTo')
    .mockImplementation(() => {});
  const tree = renderChat();
  const list = tree.root.findByProps({ testID: 'message-list' });

  act(() => {
    list.props.onScroll({
      nativeEvent: {
        // Список перевёрнут: большое смещение значит, что пролистали вверх, в историю.
        contentOffset: { y: 800 },
        contentSize: { height: 2000 },
        layoutMeasurement: { height: 600 },
      },
    });
    list.props.onContentSizeChange(320, 2100);
  });

  expect(scrollToEnd).not.toHaveBeenCalled();
  scrollToEnd.mockRestore();
});

it('sends through MessengerService and clears the input', () => {
  const tree = renderChat();
  const send = tree.root.findByProps({ testID: 'send-button' });
  expect(send.props.disabled).toBe(true);

  act(() => {
    tree.root
      .findByProps({ testID: 'message-input' })
      .props.onChangeText('  Hello  ');
  });
  act(() => {
    tree.root.findByProps({ testID: 'send-button' }).props.onPress();
  });

  expect(MessengerService.sendMessage).toHaveBeenCalledWith('c1', 'Hello');
  expect(tree.root.findByProps({ testID: 'message-input' }).props.value).toBe(
    '',
  );
});

describe('markdown', () => {
  const renderText = (text: string) => {
    act(() => {
      useChatStore.setState({
        messages: {
          c1: [
            {
              id: 'md',
              chatId: 'c1',
              text,
              senderId: PEER,
              timestamp: today(5),
            },
          ],
        },
      });
    });
    const tree = renderChat();
    return tree.root.findByProps({ testID: 'message-md' });
  };

  it('renders **bold** and *italic* without the markers', () => {
    const bubble = renderText('a **bold** and *italic* word');
    const nodes = bubble.findAllByType(Text);
    const all = nodes.map(n => [n.props.children].flat().join('')).join('|');

    expect(all).toContain('bold');
    expect(all).toContain('italic');
    expect(all).not.toContain('**');
    expect(all).not.toContain('*italic*');
    const bold = nodes.find(n => n.props.children === 'bold');
    expect(JSON.stringify(bold?.props.style)).toContain('"fontWeight":"bold"');
  });

  it('hides ||spoilers|| until they are tapped', () => {
    const bubble = renderText('the answer is ||forty-two|| ok');
    const spoiler = bubble.findByProps({ testID: 'spoiler' });

    expect(spoiler.props.children).toBe('forty-two');
    expect(spoiler.props.accessibilityLabel).toBe('Hidden text, tap to reveal');
    const style = [spoiler.props.style].flat();
    expect(style).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ backgroundColor: '#000000' }),
      ]),
    );

    act(() => spoiler.props.onPress());

    const revealed = bubble.findByProps({ testID: 'spoiler' });
    expect(revealed.props.accessibilityLabel).toBe('forty-two');
    expect(JSON.stringify(revealed.props.style)).not.toContain('"#000000"');
  });

  it('shows text around a spoiler and leaves lone || alone', () => {
    const bubble = renderText('a || b and ||c|| d');
    const spoilers = bubble.findAllByProps({ testID: 'spoiler' });
    // Первая пара палочек открывает спойлер: " b and ".
    expect(spoilers.every(node => node.props.children === ' b and ')).toBe(
      true,
    );

    const lone = renderText('only one || bar');
    expect(lone.findAllByProps({ testID: 'spoiler' })).toHaveLength(0);
  });

  it('does not render remote images', () => {
    const bubble = renderText('![x](https://example.com/a.png)');
    expect(bubble.findAllByType(Image)).toHaveLength(0);
  });
});

describe('deleting a message', () => {
  const originalOS = Platform.OS;
  afterEach(() => {
    Platform.OS = originalOS;
    jest.restoreAllMocks();
  });

  const longPress = (tree: ReactTestRenderer.ReactTestRenderer, id: string) =>
    act(() => {
      tree.root.findByProps({ testID: `bubble-${id}` }).props.onLongPress();
    });

  it.each(['ios', 'android'])(
    'opens the same in-app sheet on %s and deletes on «Удалить»',
    async os => {
      Platform.OS = os as typeof Platform.OS;
      const remove = jest
        .spyOn(DatabaseService, 'deleteMessage')
        .mockResolvedValue(undefined);
      const tree = renderChat();

      longPress(tree, 'out2');
      expect(actionsSheet(tree).props.visible).toBe(true);
      await act(async () => {
        tree.root.findByProps({ testID: 'action-delete' }).props.onPress();
      });

      expect(actionsSheet(tree).props.visible).toBe(false);
      expect(remove).toHaveBeenCalledWith('c1', 'out2', 'Offline');
      expect(
        useChatStore.getState().messages.c1.some(m => m.id === 'out2'),
      ).toBe(false);
      expect(tree.root.findAllByProps({ testID: 'message-out2' })).toHaveLength(
        0,
      );
    },
  );

  it('deletes nothing when the sheet is cancelled', async () => {
    const remove = jest.spyOn(DatabaseService, 'deleteMessage');
    const tree = renderChat();

    longPress(tree, 'out2');
    await act(async () => {
      tree.root.findByProps({ testID: 'action-cancel' }).props.onPress();
    });

    expect(actionsSheet(tree).props.visible).toBe(false);
    expect(remove).not.toHaveBeenCalled();
    expect(useChatStore.getState().messages.c1).toHaveLength(history.length);
  });

  it('closes when the dimmed area is tapped', () => {
    const tree = renderChat();

    longPress(tree, 'in1');
    act(() => {
      tree.root
        .findByProps({ testID: 'message-actions-backdrop' })
        .props.onPress();
    });

    expect(actionsSheet(tree).props.visible).toBe(false);
  });
});

describe('hidden mode button', () => {
  beforeEach(() => {
    useChatStore.setState({ hiddenRead: false });
    jest.spyOn(DatabaseService, 'setUnreadCount').mockResolvedValue();
  });
  afterEach(() => jest.restoreAllMocks());

  it('toggles hidden mode and leaves the chat unread while it is on', async () => {
    useChatStore.setState({
      chats: [
        {
          id: 'c1',
          name: 'Alice',
          lastMessage: '',
          unreadCount: 2,
          peerAddress: PEER,
        },
      ],
    });
    const tree = renderChat();
    const button = () =>
      tree.root.findByProps({ testID: 'hidden-mode-button' });
    expect(button().props.accessibilityState).toEqual({ checked: false });

    // renderChat уже открыл (и прочитал) чат: включаем режим, получаем
    // новое сообщение — оно должно остаться непрочитанным.
    act(() => button().props.onPress());
    expect(useChatStore.getState().hiddenRead).toBe(true);
    expect(button().props.accessibilityState).toEqual({ checked: true });
    expect(
      tree.root.findAllByProps({ testID: 'eye-crossed' }).length,
    ).toBeGreaterThan(0);

    jest.spyOn(DatabaseService, 'insertMessage').mockResolvedValue();
    await act(async () => {
      await useChatStore.getState().addMessage('c1', {
        id: 'late',
        chatId: 'c1',
        text: 'hello?',
        senderId: PEER,
        timestamp: today(1),
      });
    });
    expect(useChatStore.getState().chats[0].unreadCount).toBeGreaterThan(0);

    act(() => button().props.onPress());
    await act(async () => {});
    expect(useChatStore.getState().hiddenRead).toBe(false);
    expect(useChatStore.getState().chats[0].unreadCount).toBe(0);
  });
});

describe('emoji picker', () => {
  it('opens from the smiley button and inserts the emoji into the draft', () => {
    const tree = renderChat();
    expect(tree.root.findAllByProps({ testID: 'emoji-picker' })).toHaveLength(
      0,
    );

    act(() => {
      tree.root
        .findByProps({ testID: 'message-input' })
        .props.onChangeText('Hi ');
    });
    act(() =>
      tree.root.findByProps({ testID: 'emoji-button' }).props.onPress(),
    );
    const picker = tree.root.findByProps({ testID: 'emoji-picker' });
    act(() => picker.props.onEmojiSelected({ emoji: '😀' }));

    expect(tree.root.findByProps({ testID: 'message-input' }).props.value).toBe(
      'Hi 😀',
    );
  });
});

jest.mock('../src/services/MediaService', () => ({
  pickMedia: jest.fn(),
  formatFileSize: jest.requireActual('../src/services/MediaService')
    .formatFileSize,
  deleteMedia: jest.fn(async () => {}),
}));

describe('attachments', () => {
  const originalOS = Platform.OS;
  afterEach(() => {
    Platform.OS = originalOS;
    jest.restoreAllMocks();
  });

  const picked = {
    uri: 'file:///cache/a.pdf',
    name: 'a.pdf',
    mime: 'application/pdf',
    size: 2048,
    kind: 'file' as const,
  };

  const openMenu = (tree: ReactTestRenderer.ReactTestRenderer) =>
    act(() =>
      tree.root.findByProps({ testID: 'attach-button' }).props.onPress(),
    );

  it('offers Фото / Видео / Файл / Геолокация in an ActionSheet on iOS', async () => {
    Platform.OS = 'ios';
    const sheet = jest
      .spyOn(ActionSheetIOS, 'showActionSheetWithOptions')
      .mockImplementation((_options, callback) => callback(2));
    (MediaService.pickMedia as jest.Mock).mockResolvedValue(picked);
    const tree = renderChat();

    await act(async () => openMenu(tree));

    expect(sheet).toHaveBeenCalledWith(
      expect.objectContaining({
        options: ['Фото', 'Видео', 'Файл', 'Геолокация', 'Отмена'],
        cancelButtonIndex: 4,
      }),
      expect.any(Function),
    );
    expect(MediaService.pickMedia).toHaveBeenCalledWith('file');
    expect(MessengerService.sendMediaMessage).toHaveBeenCalledWith(
      'c1',
      picked,
    );
  });

  it('offers the same four choices in an in-app sheet on Android', async () => {
    Platform.OS = 'android';
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    (MediaService.pickMedia as jest.Mock).mockResolvedValue(picked);
    const tree = renderChat();

    openMenu(tree);
    // В Alert на Android максимум три кнопки, поэтому Alert больше не используется.
    expect(alert).not.toHaveBeenCalled();
    const sheet = tree.root.findAllByType(MessageActionsSheet)[1];
    expect(sheet.props.visible).toBe(true);
    expect(
      sheet.props.actions.map((action: { label: string }) => action.label),
    ).toEqual(['Фото', 'Видео', 'Файл', 'Геолокация']);
    await act(async () => {
      tree.root.findByProps({ testID: 'action-photo' }).props.onPress();
    });

    expect(MediaService.pickMedia).toHaveBeenCalledWith('photo');
    expect(MessengerService.sendMediaMessage).toHaveBeenCalledTimes(1);
  });

  it('sends nothing when the picker is cancelled', async () => {
    Platform.OS = 'ios';
    jest
      .spyOn(ActionSheetIOS, 'showActionSheetWithOptions')
      .mockImplementation((_options, callback) => callback(0));
    (MediaService.pickMedia as jest.Mock).mockResolvedValue(null);
    const tree = renderChat();

    await act(async () => openMenu(tree));

    expect(MessengerService.sendMediaMessage).not.toHaveBeenCalled();
  });

  it('shows the Bluetooth size error to the user', async () => {
    Platform.OS = 'ios';
    jest
      .spyOn(ActionSheetIOS, 'showActionSheetWithOptions')
      .mockImplementation((_options, callback) => callback(2));
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    (MediaService.pickMedia as jest.Mock).mockResolvedValue(picked);
    (MessengerService.sendMediaMessage as jest.Mock).mockRejectedValueOnce(
      new MessengerService.MediaSendError(
        'Файл слишком большой для передачи по Bluetooth. Подключитесь к интернету или Wi-Fi Direct',
      ),
    );
    const tree = renderChat();

    await act(async () => openMenu(tree));

    expect(alert).toHaveBeenCalledWith(
      'Файл не отправлен',
      'Файл слишком большой для передачи по Bluetooth. Подключитесь к интернету или Wi-Fi Direct',
    );
  });

  it('shows a generic message for unexpected errors, not the raw one', async () => {
    Platform.OS = 'ios';
    jest
      .spyOn(ActionSheetIOS, 'showActionSheetWithOptions')
      .mockImplementation((_options, callback) => callback(0));
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    (MediaService.pickMedia as jest.Mock).mockRejectedValue(
      new Error('/secret/path failed'),
    );
    const tree = renderChat();

    await act(async () => openMenu(tree));

    expect(alert).toHaveBeenCalledWith(
      'Файл не отправлен',
      'Не удалось отправить файл',
    );
  });
});

describe('media in bubbles', () => {
  const renderWith = (message: Partial<Message>) => {
    act(() => {
      useChatStore.setState({
        messages: {
          c1: [
            {
              id: 'media',
              chatId: 'c1',
              text: '',
              senderId: PEER,
              timestamp: today(5),
              ...message,
            },
          ],
        },
      });
    });
    return renderChat().root.findByProps({ testID: 'message-media' });
  };

  it('shows a photo as a thumbnail that opens full screen', () => {
    const bubble = renderWith({
      mediaUrl: 'file:///data/documents/media/1-a.jpg',
      mediaKind: 'image',
      mediaName: 'a.jpg',
      mediaSize: 1234,
    });

    const thumb = bubble.findByProps({ testID: 'media-image' });
    expect(thumb.props.source).toEqual({
      uri: 'file:///data/documents/media/1-a.jpg',
    });
    expect(bubble.findAllByProps({ testID: 'viewer-image' })).toHaveLength(0);

    act(() =>
      bubble.findByProps({ testID: 'media-thumbnail' }).props.onPress(),
    );

    const viewer = bubble.findByProps({ testID: 'viewer-image' });
    expect(viewer.props.resizeMode).toBe('contain');

    act(() => bubble.findByProps({ testID: 'image-viewer' }).props.onPress());
    expect(bubble.findAllByProps({ testID: 'viewer-image' })).toHaveLength(0);
  });

  it('shows a document as an icon with its name and size', () => {
    const bubble = renderWith({
      mediaUrl: 'file:///data/documents/media/1-report.pdf',
      mediaKind: 'file',
      mediaName: 'report.pdf',
      mediaSize: 150 * 1024,
    });

    expect(
      bubble.findAllByProps({ testID: 'file-icon' }).length,
    ).toBeGreaterThan(0);
    const labels = bubble.findAllByType(Text).map(node => node.props.children);
    expect(labels).toContain('report.pdf');
    expect(labels).toContain('150 KB');
    expect(labels).toContain('PDF');
    expect(bubble.findAllByProps({ testID: 'media-image' })).toHaveLength(0);
  });

  it('marks a video and still deletes with a long press', async () => {
    const bubble = renderWith({
      mediaUrl: 'file:///data/documents/media/1-clip.mp4',
      mediaKind: 'video',
      mediaName: 'clip.mp4',
      mediaSize: 3 * 1024 * 1024,
    });

    expect(bubble.findAllByType(Text).map(n => n.props.children)).toEqual(
      expect.arrayContaining(['▶', 'clip.mp4', '3.0 MB']),
    );
    act(() =>
      bubble.findByProps({ testID: 'bubble-media' }).props.onLongPress(),
    );
    expect(actionsSheet(mounted[mounted.length - 1]).props.visible).toBe(true);
  });

  it('gives the message field the free width without squeezing the buttons', () => {
    const { root } = renderChat();
    const styleOf = (testID: string) =>
      StyleSheet.flatten(
        root.findAll(n => n.props.testID === testID)[0].props.style,
      );

    expect(styleOf('message-input')).toMatchObject({ flex: 1, minWidth: 0 });
    expect(styleOf('send-button').flexShrink).toBe(0);
    expect(styleOf('attach-button').flexShrink).toBe(0);
  });

  it('shows that a file is being prepared until the send finishes', async () => {
    let finish!: (status: 'sent') => void;
    jest.spyOn(MediaService, 'pickMedia').mockResolvedValue({
      uri: 'file:///v.mp4',
      name: 'v.mp4',
      mime: 'video/mp4',
      size: 10,
      kind: 'video',
    });
    jest.spyOn(MessengerService, 'sendMediaMessage').mockReturnValue(
      new Promise(resolve => {
        finish = resolve;
      }),
    );
    const originalOS = Platform.OS;
    Platform.OS = 'android';
    const { root } = renderChat();
    act(() => root.findByProps({ testID: 'attach-button' }).props.onPress());
    await act(async () => {
      root.findByProps({ testID: 'action-video' }).props.onPress();
    });

    expect(
      root.findAllByProps({ testID: 'attach-busy' }).length,
    ).toBeGreaterThan(0);

    await act(async () => finish('sent'));
    expect(root.findAllByProps({ testID: 'attach-busy' })).toHaveLength(0);
    Platform.OS = originalOS;
  });

  it('keeps the bubble and its caption when the file was removed', () => {
    const bubble = renderWith({
      mediaKind: 'video',
      mediaName: 'clip.mp4',
      text: 'наш отпуск',
    });

    expect(
      bubble.findAllByProps({ testID: 'media-removed' }).length,
    ).toBeGreaterThan(0);
    const labels = bubble
      .findAllByType(Text)
      .map(node => [node.props.children].flat().join(''));
    expect(labels).toContain('Файл удален');
    expect(labels.join(' ')).toContain('наш отпуск');
  });

  it('shows a caption under the media', () => {
    const bubble = renderWith({
      mediaUrl: 'file:///data/documents/media/1-a.jpg',
      mediaKind: 'image',
      mediaName: 'a.jpg',
      text: 'look at **this**',
    });

    expect(
      bubble.findAllByProps({ testID: 'media-image' }).length,
    ).toBeGreaterThan(0);
    expect(
      bubble
        .findAllByType(Text)
        .map(node => [node.props.children].flat().join('')),
    ).toContain('this');
  });
});

jest.mock('../src/services/VoiceService', () => ({
  ...jest.requireActual('../src/services/VoiceService'),
  startRecording: jest.fn(async () => {}),
  stopRecording: jest.fn(),
  cancelRecording: jest.fn(async () => {}),
}));

describe('voice messages', () => {
  const voice = {
    uri: 'file:///data/documents/media/recording.m4a',
    name: 'voice-1700000000000-7400ms.m4a',
    mime: 'audio/mp4',
    size: 30_000,
    kind: 'audio' as const,
  };
  const startMock = VoiceService.startRecording as jest.Mock;
  const stopMock = VoiceService.stopRecording as jest.Mock;
  const send = MessengerService.sendMediaMessage as jest.Mock;
  const mic = (
    tree:
      | ReactTestRenderer.ReactTestInstance
      | ReactTestRenderer.ReactTestRenderer,
  ) =>
    ('root' in tree ? tree.root : tree).findByProps({ testID: 'mic-button' });
  const tap = (tree: ReactTestRenderer.ReactTestRenderer) =>
    act(async () => {
      await mic(tree).props.onPress();
    });

  beforeEach(() => {
    startMock.mockResolvedValue(undefined);
    stopMock.mockResolvedValue(voice);
  });
  afterEach(() => jest.restoreAllMocks());

  it('starts recording on the first tap and shows the running time', async () => {
    const tree = renderChat();

    await tap(tree);

    expect(startMock).toHaveBeenCalledTimes(1);
    expect(mic(tree).props.accessibilityState).toEqual({ selected: true });
    await act(async () => startMock.mock.calls[0][0].onTick(7400));
    expect(
      mic(tree)
        .findAllByType(Text)
        .map(node => node.props.children)
        .join(''),
    ).toContain('0:07');
  });

  it('stops on the second tap and sends the recording as a media message', async () => {
    const remove = jest
      .spyOn(MediaService, 'deleteMedia')
      .mockResolvedValue(undefined);
    const tree = renderChat();
    await tap(tree);

    await tap(tree);

    expect(stopMock).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith('c1', voice);
    // Временная запись удаляется, когда отправка уже сделала свою копию.
    expect(remove).toHaveBeenCalledWith(voice.uri);
    expect(mic(tree).props.accessibilityState).toEqual({ selected: false });
  });

  it('sends nothing for a recording that was too short', async () => {
    stopMock.mockResolvedValue(null);
    const tree = renderChat();
    await tap(tree);

    await tap(tree);

    expect(send).not.toHaveBeenCalled();
  });

  it('stops and sends by itself when the time limit is reached', async () => {
    const tree = renderChat();
    await tap(tree);

    await act(async () => {
      await startMock.mock.calls[0][0].onLimit();
    });

    expect(stopMock).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith('c1', voice);
  });

  it('explains a refused microphone and does not start recording', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    startMock.mockRejectedValueOnce(new VoiceService.VoicePermissionError());
    const tree = renderChat();

    await tap(tree);

    expect(alert).toHaveBeenCalledWith(
      'Запись не началась',
      expect.stringContaining('микрофону'),
    );
    expect(mic(tree).props.accessibilityState).toEqual({ selected: false });
  });

  it('shows the Bluetooth size error for a long voice message sent offline', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    send.mockRejectedValueOnce(
      new MessengerService.MediaSendError(
        'Файл слишком большой для передачи по Bluetooth.',
      ),
    );
    const tree = renderChat();
    await tap(tree);

    await tap(tree);

    expect(alert).toHaveBeenCalledWith(
      'Голосовое не отправлено',
      'Файл слишком большой для передачи по Bluetooth.',
    );
  });

  it('drops a recording when the app goes to the background', async () => {
    let handler: (state: string) => void = () => {};
    const appState = jest
      .spyOn(AppState, 'addEventListener')
      .mockImplementation((_type, listener) => {
        handler = listener as (state: string) => void;
        return { remove: jest.fn() };
      });
    const tree = renderChat();
    await tap(tree);
    expect(texts(tree)).toContain('● 0:00');
    (VoiceService.cancelRecording as jest.Mock).mockClear();

    act(() => handler('background'));

    expect(VoiceService.cancelRecording).toHaveBeenCalled();
    expect(texts(tree)).not.toContain('● 0:00');
    expect(send).not.toHaveBeenCalled();
    expect(appState).toHaveBeenCalled();
  });

  it('ignores a second tap while the microphone is still starting', async () => {
    let ready: () => void = () => {};
    startMock.mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          ready = resolve;
        }),
    );
    const tree = renderChat();

    let first!: Promise<void>;
    act(() => {
      first = mic(tree).props.onPress();
    });
    await act(async () => {
      await mic(tree).props.onPress();
    });
    await act(async () => {
      ready();
      await first;
    });

    expect(startMock).toHaveBeenCalledTimes(1);
  });

  it('marks no chat as open after the screen closes', () => {
    const tree = renderChat();
    expect(useChatStore.getState().currentChatId).toBe('c1');

    act(() => tree.unmount());
    mounted.splice(mounted.indexOf(tree), 1);

    expect(useChatStore.getState().currentChatId).toBeNull();
  });

  it('drops an unfinished recording when the chat is closed', async () => {
    const tree = renderChat();
    await tap(tree);

    act(() => tree.unmount());
    mounted.splice(mounted.indexOf(tree), 1);

    expect(VoiceService.cancelRecording).toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  describe('playing', () => {
    const uri =
      'file:///data/documents/media/1-voice-1700000000000-12400ms.m4a';
    const renderVoice = () => {
      act(() => {
        useChatStore.setState({
          messages: {
            c1: [
              {
                id: 'voice',
                chatId: 'c1',
                text: '',
                senderId: PEER,
                timestamp: today(5),
                mediaUrl: uri,
                mediaKind: 'audio',
                mediaName: 'voice-1700000000000-12400ms.m4a',
                mediaSize: 50_000,
              },
            ],
          },
        });
      });
      return renderChat().root.findByProps({ testID: 'message-voice' });
    };
    const label = (node: ReactTestRenderer.ReactTestInstance) =>
      node.findByProps({ testID: 'voice-time' }).props.children;

    afterEach(() => {
      act(() =>
        usePlayer.setState({
          uri: null,
          playing: false,
          positionMs: 0,
          durationMs: 0,
        }),
      );
    });

    it('shows a play button, an empty progress bar and the length from the name', () => {
      const bubble = renderVoice();

      expect(
        bubble.findByProps({ testID: 'voice-toggle' }).props.accessibilityLabel,
      ).toBe('Воспроизвести');
      expect(label(bubble)).toBe('0:12');
      expect(
        bubble.findByProps({ testID: 'voice-progress' }).props.style,
      ).toEqual(
        expect.arrayContaining([expect.objectContaining({ width: '0%' })]),
      );
      expect(bubble.findAllByProps({ testID: 'file-icon' })).toHaveLength(0);
    });

    it('plays on tap, shows pause, progress and the time', async () => {
      const bubble = renderVoice();

      await act(async () => {
        await bubble.findByProps({ testID: 'voice-toggle' }).props.onPress();
      });
      act(() => usePlayer.setState({ positionMs: 3000, durationMs: 12_000 }));

      expect(
        bubble.findByProps({ testID: 'voice-toggle' }).props.accessibilityLabel,
      ).toBe('Пауза');
      expect(label(bubble)).toBe('0:03 / 0:12');
      expect(
        bubble.findByProps({ testID: 'voice-progress' }).props.style,
      ).toEqual(
        expect.arrayContaining([expect.objectContaining({ width: '25%' })]),
      );
    });

    it('does not show progress on a message that is not the one playing', async () => {
      const bubble = renderVoice();
      act(() =>
        usePlayer.setState({
          uri: 'file:///other.m4a',
          playing: true,
          positionMs: 5000,
          durationMs: 6000,
        }),
      );

      expect(label(bubble)).toBe('0:12');
      expect(
        bubble.findByProps({ testID: 'voice-toggle' }).props.accessibilityLabel,
      ).toBe('Воспроизвести');
    });

    it('can still be deleted with a long press on the play button', () => {
      const bubble = renderVoice();

      act(() =>
        bubble.findByProps({ testID: 'voice-toggle' }).props.onLongPress(),
      );

      expect(actionsSheet(mounted[mounted.length - 1]).props.visible).toBe(
        true,
      );
    });
  });
});

describe('feel: haptics, glass header, list and input', () => {
  const haptic = hapticTrigger as jest.Mock;

  beforeEach(() => haptic.mockClear());

  const type = (tree: ReactTestRenderer.ReactTestRenderer, text: string) =>
    act(() => {
      tree.root
        .findByProps({ testID: 'message-input' })
        .props.onChangeText(text);
    });

  it('gives a light haptic tap when a message is sent', () => {
    const tree = renderChat();
    type(tree, 'Hello');

    act(() => {
      tree.root.findByProps({ testID: 'send-button' }).props.onPress();
    });

    expect(haptic).toHaveBeenCalledTimes(1);
    expect(haptic).toHaveBeenCalledWith('impactLight', expect.any(Object));
  });

  it('no haptic when there is nothing to send', () => {
    const tree = renderChat();
    type(tree, '   ');

    act(() => {
      tree.root.findByProps({ testID: 'send-button' }).props.onPress();
    });

    expect(haptic).not.toHaveBeenCalled();
  });

  it('gives a haptic tap on a long press on a bubble', () => {
    jest
      .spyOn(ActionSheetIOS, 'showActionSheetWithOptions')
      .mockImplementation(() => {});
    const tree = renderChat();

    act(() => {
      tree.root.findByProps({ testID: 'bubble-in1' }).props.onLongPress();
    });

    expect(haptic).toHaveBeenCalledTimes(1);
  });

  it('draws the header as frosted glass that follows the theme', () => {
    const tree = renderChat();
    const blur = tree.root.findByType(BlurView);

    expect(blur.props.blurType).toBe('light');
    expect(blur.props.blurAmount).toBeGreaterThan(0);
    const header = tree.root.findByProps({ testID: 'chat-header' });
    // Висит поверх списка (absolute) с полупрозрачной подложкой.
    const style = StyleSheet.flatten(header.props.style);
    expect(style.position).toBe('absolute');
    expect(String(style.backgroundColor)).toMatch(/^rgba\(/);
  });

  it('keeps room under the floating header for the oldest message', () => {
    const tree = renderChat();

    act(() => {
      tree.root
        .findByProps({ testID: 'chat-header' })
        .props.onLayout({ nativeEvent: { layout: { height: 96 } } });
    });

    const footer = tree.root.findByType(FlashList).props.ListFooterComponent;
    expect(StyleSheet.flatten(footer.props.style).height).toBe(96);
  });

  it('renders messages in an inverted FlashList, recycling chips and bubbles apart', () => {
    const tree = renderChat();
    const list = tree.root.findByType(FlashList);

    expect(list.props.inverted).toBe(true);
    expect(list.props.getItemType({ type: 'date' })).toBe('date');
    expect(list.props.getItemType({ type: 'message' })).toBe('message');
  });

  it('has a large, rounded input with a soft shadow', () => {
    const tree = renderChat();
    const style = StyleSheet.flatten(
      tree.root.findByProps({ testID: 'message-input' }).props.style,
    );

    expect(style.minHeight).toBeGreaterThanOrEqual(52);
    expect(style.borderRadius).toBe(style.minHeight / 2);
    expect(style.shadowOpacity).toBeGreaterThan(0);
    expect(style.elevation).toBeGreaterThan(0);
  });
});

describe('double taps (audit)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('sends once when Send is tapped twice in the same frame', () => {
    (MessengerService.sendMessage as jest.Mock).mockClear();
    const tree = renderChat();
    act(() => {
      tree.root
        .findByProps({ testID: 'message-input' })
        .props.onChangeText('Hello');
    });

    // Оба нажатия срабатывают до того, как React перерисует экран с очищенным черновиком.
    act(() => {
      const send = tree.root.findByProps({ testID: 'send-button' }).props
        .onPress;
      send();
      send();
    });

    expect(MessengerService.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('opens one picker when the attach menu fires twice', async () => {
    const pick = MediaService.pickMedia as jest.Mock;
    pick.mockClear();
    let choose!: (value: null) => void;
    pick.mockReturnValue(
      new Promise(resolve => {
        choose = resolve;
      }),
    );
    let attach!: (choice: string) => Promise<void>;
    jest
      .spyOn(ActionSheetIOS, 'showActionSheetWithOptions')
      .mockImplementation((_options, callback) => {
        // Сохраняем обработчик: тест вызывает его дважды.
        attach = () => Promise.resolve(callback(2));
      });
    const tree = renderChat();
    act(() =>
      tree.root.findByProps({ testID: 'attach-button' }).props.onPress(),
    );

    await act(async () => {
      attach('file');
      attach('file');
      choose(null);
    });

    expect(pick).toHaveBeenCalledTimes(1);
  });
});
