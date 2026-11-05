import React from 'react';
import { ActionSheetIOS, Alert, Platform, Text } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import ChatListScreen from '../src/screens/ChatListScreen';
import GroupMembersSheet from '../src/components/chat/GroupMembersSheet';
import { DatabaseService } from '../src/services/DatabaseService';
import { sortChats } from '../src/store/chatOrder';
import { SAVED_CHAT_ID } from '../src/store/savedMessages';
import { useChatStore, type Chat } from '../src/store/useChatStore';
import { filterChats } from '../src/components/chat/chatSearch';

jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return { SafeAreaView: View };
});
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: jest.fn() }),
}));

const PEER = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
const peerKey = PEER.toLowerCase();

const chat = (id: string, extra: Partial<Chat> = {}): Chat => ({
  id,
  name: id,
  lastMessage: '',
  unreadCount: 0,
  ...extra,
});
const ids = (chats: Chat[]) => chats.map(item => item.id);
const saved = chat(SAVED_CHAT_ID);

beforeAll(() => new Promise(resolve => setImmediate(resolve)));

beforeEach(() => {
  useChatStore.setState({ chats: [], contacts: {}, messages: {} });
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('sortChats', () => {
  it('puts Saved Messages first, then pinned, keeping the order inside each', () => {
    const sorted = sortChats([
      chat('a'),
      chat('b', { isPinned: true }),
      chat('c'),
      saved,
      chat('d', { isPinned: true }),
    ]);

    expect(ids(sorted)).toEqual([SAVED_CHAT_ID, 'b', 'd', 'a', 'c']);
  });

  it('does not mutate its input', () => {
    const input = [chat('a'), chat('b', { isPinned: true })];
    sortChats(input);
    expect(ids(input)).toEqual(['a', 'b']);
  });
});

describe('pinning in the store', () => {
  it('moves a pinned chat up and writes to SQLite first', async () => {
    const write = jest.spyOn(DatabaseService, 'setChatPinned');
    write.mockResolvedValue();
    useChatStore.setState({ chats: [saved, chat('a'), chat('b')] });

    await useChatStore.getState().setChatPinned('b', true);

    expect(write).toHaveBeenCalledWith('b', true);
    expect(ids(useChatStore.getState().chats)).toEqual([
      SAVED_CHAT_ID,
      'b',
      'a',
    ]);
  });

  it('keeps the screen unchanged when SQLite fails', async () => {
    jest
      .spyOn(DatabaseService, 'setChatPinned')
      .mockRejectedValue(new Error('disk full'));
    useChatStore.setState({ chats: [chat('a'), chat('b')] });

    await expect(
      useChatStore.getState().setChatPinned('b', true),
    ).rejects.toThrow('disk full');

    expect(useChatStore.getState().chats[1].isPinned).toBeUndefined();
  });

  it('keeps a new chat below the pinned ones', async () => {
    jest.spyOn(DatabaseService, 'createChat').mockResolvedValue();
    useChatStore.setState({ chats: [chat('p', { isPinned: true })] });

    const created = await useChatStore.getState().createChat('New', PEER);

    expect(ids(useChatStore.getState().chats)).toEqual(['p', created.id]);
  });

  it('restores the pinned order after a restart', async () => {
    jest
      .spyOn(DatabaseService, 'getAllChats')
      .mockResolvedValue([chat('a'), chat('b', { isPinned: true }), saved]);
    jest
      .spyOn(DatabaseService, 'getMessagesForChatPaginated')
      .mockResolvedValue([]);

    await useChatStore.getState().hydrate();

    expect(ids(useChatStore.getState().chats)).toEqual([
      SAVED_CHAT_ID,
      'b',
      'a',
    ]);
  });
});

describe('address book in the store', () => {
  let write: jest.SpyInstance;
  beforeEach(() => {
    write = jest.spyOn(DatabaseService, 'saveContact').mockResolvedValue();
  });

  it('renames only the direct chat with this address, in any case', async () => {
    useChatStore.setState({
      chats: [
        chat('direct', { name: '0xd8dA…6045', peerAddress: peerKey }),
        chat('other', { peerAddress: '0x1111' }),
        chat('group', { name: 'Команда', groupId: 'g1' }),
      ],
    });

    await useChatStore.getState().saveContact(PEER, '  Маша ');

    expect(write).toHaveBeenCalledWith(peerKey, 'Маша');
    const names = useChatStore.getState().chats.map(item => item.name);
    expect(names).toEqual(['Маша', 'other', 'Команда']);
  });

  it('changes the nickname when the contact is saved again', async () => {
    await useChatStore.getState().saveContact(PEER, 'Маша');
    await useChatStore.getState().saveContact(PEER, 'Мария');

    expect(useChatStore.getState().contacts).toEqual({ [peerKey]: 'Мария' });
  });

  it('rejects an empty nickname without touching SQLite', async () => {
    await expect(
      useChatStore.getState().saveContact(PEER, '   '),
    ).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
  });

  it('leaves the store unchanged when SQLite fails', async () => {
    write.mockRejectedValue(new Error('disk full'));

    await expect(
      useChatStore.getState().saveContact(PEER, 'Маша'),
    ).rejects.toThrow('disk full');

    expect(useChatStore.getState().contacts).toEqual({});
  });

  it('names a chat created by an incoming message after the contact', async () => {
    jest.spyOn(DatabaseService, 'createChat').mockResolvedValue();
    useChatStore.setState({ contacts: { [peerKey]: 'Маша' } });

    const created = await useChatStore
      .getState()
      .createChat('0xd8dA…6045', PEER);

    expect(created.name).toBe('Маша');
  });

  it('applies a nickname saved while the chat was being written', async () => {
    let finish!: () => void;
    jest.spyOn(DatabaseService, 'createChat').mockReturnValue(
      new Promise<void>(resolve => {
        finish = resolve;
      }),
    );

    const creating = useChatStore.getState().createChat('0xd8dA…6045', PEER);
    await useChatStore.getState().saveContact(PEER, 'Маша');
    finish();

    expect((await creating).name).toBe('Маша');
    expect(useChatStore.getState().chats[0].name).toBe('Маша');
  });

  it('keeps the short name for an address that is not in the book', async () => {
    jest.spyOn(DatabaseService, 'createChat').mockResolvedValue();

    const created = await useChatStore
      .getState()
      .createChat('0xd8dA…6045', PEER);

    expect(created.name).toBe('0xd8dA…6045');
  });

  it('loads the book on start', async () => {
    jest.spyOn(DatabaseService, 'getAllChats').mockResolvedValue([]);
    jest
      .spyOn(DatabaseService, 'getContacts')
      .mockResolvedValue({ [peerKey]: 'Маша' });

    await useChatStore.getState().hydrate();

    expect(useChatStore.getState().contacts).toEqual({ [peerKey]: 'Маша' });
  });

  it('finds a chat by nickname in the chat search', async () => {
    useChatStore.setState({
      chats: [chat('direct', { name: '0xd8dA…6045', peerAddress: peerKey })],
    });

    await useChatStore.getState().saveContact(PEER, 'Маша');

    expect(ids(filterChats(useChatStore.getState().chats, 'маш'))).toEqual([
      'direct',
    ]);
  });
});

describe('ChatListScreen', () => {
  const originalOS = Platform.OS;
  afterEach(() => {
    Platform.OS = originalOS;
  });

  const render = () => {
    let tree!: ReactTestRenderer.ReactTestRenderer;
    act(() => {
      tree = ReactTestRenderer.create(<ChatListScreen />);
    });
    return tree;
  };

  it('pins from the long press menu on Android', async () => {
    Platform.OS = 'android';
    jest.spyOn(DatabaseService, 'setChatPinned').mockResolvedValue();
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    useChatStore.setState({ chats: [chat('a'), chat('b')] });
    const tree = render();

    act(() =>
      tree.root.findByProps({ testID: 'chat-row-b' }).props.onLongPress(),
    );
    const buttons = alert.mock.calls[0][2] ?? [];
    // Больше трёх кнопок Android не покажет.
    expect(buttons).toHaveLength(3);
    expect(buttons[0].text).toBe('Закрепить');
    await act(async () => {
      buttons[0].onPress?.();
    });

    expect(ids(useChatStore.getState().chats)).toEqual(['b', 'a']);
    expect(tree.root.findAllByProps({ testID: 'pin-icon-b' })).not.toEqual([]);
    expect(tree.root.findAllByProps({ testID: 'pin-icon-a' })).toEqual([]);
    tree.unmount();
  });

  it('unpins from the action sheet on iOS', async () => {
    Platform.OS = 'ios';
    const write = jest.spyOn(DatabaseService, 'setChatPinned');
    write.mockResolvedValue();
    const sheet = jest
      .spyOn(ActionSheetIOS, 'showActionSheetWithOptions')
      .mockImplementation((_options, callback) => callback(0));
    useChatStore.setState({ chats: [chat('a', { isPinned: true })] });
    const tree = render();

    await act(async () => {
      tree.root.findByProps({ testID: 'chat-row-a' }).props.onLongPress();
    });

    expect(sheet.mock.calls[0][0].options[0]).toBe('Открепить');
    expect(write).toHaveBeenCalledWith('a', false);
    tree.unmount();
  });

  it('offers no menu on Saved Messages', () => {
    useChatStore.setState({ chats: [saved] });
    const tree = render();

    expect(
      tree.root.findByProps({ testID: `chat-row-${SAVED_CHAT_ID}` }).props
        .onLongPress,
    ).toBeUndefined();
    tree.unmount();
  });
});

describe('GroupMembersSheet', () => {
  it('shows the nickname of a known member and the address of the rest', () => {
    const stranger = '0x1111111111111111111111111111111111111111';
    useChatStore.setState({ contacts: { [peerKey]: 'Маша' } });
    let tree!: ReactTestRenderer.ReactTestRenderer;
    act(() => {
      tree = ReactTestRenderer.create(
        <GroupMembersSheet
          visible
          participants={[PEER, stranger]}
          onClose={() => {}}
        />,
      );
    });

    const labels = tree.root
      .findAllByType(Text)
      .map(node => String(node.props.children));
    expect(labels).toContain('Маша');
    expect(labels).toContain(stranger);
    expect(labels).not.toContain(PEER);
    tree.unmount();
  });
});
