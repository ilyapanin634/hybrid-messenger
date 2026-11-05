import React from 'react';
import { ActionSheetIOS, Alert, Platform, Text } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import ChatListScreen from '../src/screens/ChatListScreen';
import ContactList from '../src/components/ContactList';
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

describe('sortChats by time', () => {
  it('orders chats inside each group, newest first', () => {
    const sorted = sortChats([
      chat('old', { lastMessageAt: 100 }),
      saved,
      chat('pinned-old', { isPinned: true, lastMessageAt: 10 }),
      chat('new', { lastMessageAt: 300 }),
      chat('pinned-new', { isPinned: true, lastMessageAt: 20 }),
    ]);

    expect(ids(sorted)).toEqual([
      SAVED_CHAT_ID,
      'pinned-new',
      'pinned-old',
      'new',
      'old',
    ]);
  });

  it('keeps Saved Messages first even when another chat is newer', () => {
    const sorted = sortChats([
      chat('a', { isPinned: true, lastMessageAt: 999 }),
      { ...saved, lastMessageAt: 0 },
    ]);

    expect(ids(sorted)).toEqual([SAVED_CHAT_ID, 'a']);
  });
});

describe('position by the last message', () => {
  const inList = () => ids(useChatStore.getState().chats);

  beforeEach(() => {
    jest.spyOn(DatabaseService, 'setChatPinned').mockResolvedValue();
    jest.spyOn(DatabaseService, 'insertMessage').mockResolvedValue();
  });

  it('returns an unpinned chat to its place by time', async () => {
    useChatStore.setState({
      chats: [
        chat('new', { lastMessageAt: 300 }),
        chat('middle', { lastMessageAt: 200 }),
        chat('old', { lastMessageAt: 100 }),
      ],
    });

    await useChatStore.getState().setChatPinned('old', true);
    expect(inList()).toEqual(['old', 'new', 'middle']);

    await useChatStore.getState().setChatPinned('old', false);
    expect(inList()).toEqual(['new', 'middle', 'old']);
  });

  it('counts a message that arrived while the chat was pinned', async () => {
    useChatStore.setState({
      chats: [
        chat('new', { lastMessageAt: 300 }),
        chat('old', { lastMessageAt: 100, isPinned: true }),
      ],
    });

    await useChatStore.getState().addMessage('old', {
      id: 'm1',
      text: 'hi',
      senderId: '0xabc',
      timestamp: 500,
    });
    await useChatStore.getState().setChatPinned('old', false);

    expect(inList()).toEqual(['old', 'new']);
  });

  it('raises a chat when a message arrives, but not above pinned ones', async () => {
    useChatStore.setState({
      chats: [
        chat('pinned', { isPinned: true, lastMessageAt: 1 }),
        chat('new', { lastMessageAt: 300 }),
        chat('old', { lastMessageAt: 100 }),
      ],
    });

    await useChatStore.getState().addMessage('old', {
      id: 'm1',
      text: 'hi',
      senderId: '0xabc',
      timestamp: 500,
    });

    expect(inList()).toEqual(['pinned', 'old', 'new']);
  });

  it('does not lower a chat for a late message with an earlier time', async () => {
    useChatStore.setState({
      chats: [
        chat('a', { lastMessage: 'hi', lastMessageAt: 300 }),
        chat('b', { lastMessage: 'hi', lastMessageAt: 200 }),
      ],
    });

    await useChatStore.getState().addMessage('a', {
      id: 'm1',
      text: 'late',
      senderId: '0xabc',
      timestamp: 50,
    });

    expect(inList()).toEqual(['a', 'b']);
    expect(useChatStore.getState().chats[0].lastMessageAt).toBe(300);
  });

  it('orders chats restored from history by their messages, not by restore time', async () => {
    jest.spyOn(DatabaseService, 'createChat').mockResolvedValue();
    const store = useChatStore.getState();
    const restore = async (address: string, timestamp: number) => {
      const created = await store.createChat('peer', address);
      await store.addMessage(
        created.id,
        { id: `m-${address}`, text: 'old', senderId: address, timestamp },
        { countUnread: false },
      );
      return created.id;
    };

    // Создаётся позже, но его сообщение на год старше.
    const yesterday = await restore('0xaaaa', 2000);
    const lastYear = await restore('0xbbbb', 1000);

    expect(inList()).toEqual([yesterday, lastYear]);
    expect(useChatStore.getState().chats[1].lastMessageAt).toBe(1000);
  });

  it('puts a chat back when its optimistic message fails to save', async () => {
    jest
      .spyOn(DatabaseService, 'insertMessage')
      .mockRejectedValue(new Error('disk full'));
    useChatStore.setState({
      chats: [
        chat('new', { lastMessageAt: 300 }),
        chat('old', { lastMessageAt: 100 }),
      ],
      messages: { old: [] },
    });

    await expect(
      useChatStore
        .getState()
        .addMessage(
          'old',
          { id: 'm1', text: 'hi', senderId: 'me', timestamp: 500 },
          { optimistic: true },
        ),
    ).rejects.toThrow('disk full');

    expect(inList()).toEqual(['new', 'old']);
    expect(useChatStore.getState().chats[1].lastMessageAt).toBe(100);
  });

  it('gives a new chat the current time, above older chats', async () => {
    jest.spyOn(DatabaseService, 'createChat').mockResolvedValue();
    useChatStore.setState({ chats: [chat('old', { lastMessageAt: 100 })] });

    const created = await useChatStore.getState().createChat('New', PEER);

    expect(inList()).toEqual([created.id, 'old']);
    expect(created.lastMessageAt).toBeGreaterThan(100);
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

describe('deleting a contact', () => {
  let remove: jest.SpyInstance;
  beforeEach(() => {
    remove = jest.spyOn(DatabaseService, 'deleteContact').mockResolvedValue();
  });

  it('keeps the chat and returns its name to the address', async () => {
    useChatStore.setState({
      contacts: { [peerKey]: 'Маша', '0x2222': 'Боб' },
      chats: [
        chat('direct', { name: 'Маша', peerAddress: PEER, lastMessage: 'hi' }),
        chat('group', { name: 'Маша', groupId: 'g1' }),
      ],
      messages: { direct: [] },
    });

    await useChatStore.getState().deleteContact(peerKey);

    const state = useChatStore.getState();
    expect(remove).toHaveBeenCalledWith(peerKey, '0xd8dA…6045');
    expect(state.contacts).toEqual({ '0x2222': 'Боб' });
    expect(state.chats[0]).toMatchObject({
      id: 'direct',
      name: '0xd8dA…6045',
      lastMessage: 'hi',
    });
    // Название группы не связано с контактом.
    expect(state.chats[1].name).toBe('Маша');
  });

  it('works for a contact without a chat', async () => {
    useChatStore.setState({ contacts: { [peerKey]: 'Маша' } });

    await useChatStore.getState().deleteContact(PEER);

    expect(remove).toHaveBeenCalledWith(peerKey, '0xd8da…6045');
    expect(useChatStore.getState().contacts).toEqual({});
  });

  it('changes nothing when SQLite fails', async () => {
    remove.mockRejectedValue(new Error('disk full'));
    useChatStore.setState({
      contacts: { [peerKey]: 'Маша' },
      chats: [chat('direct', { name: 'Маша', peerAddress: PEER })],
    });

    await expect(useChatStore.getState().deleteContact(PEER)).rejects.toThrow(
      'disk full',
    );

    expect(useChatStore.getState().contacts).toEqual({ [peerKey]: 'Маша' });
    expect(useChatStore.getState().chats[0].name).toBe('Маша');
  });

  it('a later chat with this address no longer gets the nickname', async () => {
    jest.spyOn(DatabaseService, 'createChat').mockResolvedValue();
    useChatStore.setState({ contacts: { [peerKey]: 'Маша' } });

    await useChatStore.getState().deleteContact(PEER);
    const created = await useChatStore
      .getState()
      .createChat('0xd8dA…6045', PEER);

    expect(created.name).toBe('0xd8dA…6045');
  });
});

describe('ContactList', () => {
  const OTHER = '0x1111111111111111111111111111111111111111';

  const render = () => {
    let tree!: ReactTestRenderer.ReactTestRenderer;
    act(() => {
      tree = ReactTestRenderer.create(<ContactList />);
    });
    const byId = (id: string) => tree.root.findByProps({ testID: id });
    const has = (id: string) =>
      tree.root.findAllByProps({ testID: id }).length > 0;
    const press = (id: string) =>
      act(async () => {
        await byId(id).props.onPress();
      });
    return { tree, byId, has, press };
  };
  const labels = (tree: ReactTestRenderer.ReactTestRenderer) =>
    tree.root.findAllByType(Text).map(node => String(node.props.children));

  beforeEach(() => {
    useChatStore.setState({
      contacts: { [peerKey]: 'Маша', [OTHER]: 'Алиса' },
      chats: [chat('direct', { name: 'Маша', peerAddress: PEER })],
    });
    jest.spyOn(DatabaseService, 'saveContact').mockResolvedValue();
    jest.spyOn(DatabaseService, 'deleteContact').mockResolvedValue();
  });

  it('shows nothing without contacts', () => {
    useChatStore.setState({ contacts: {} });
    const { tree } = render();

    expect(tree.toJSON()).toBeNull();
    tree.unmount();
  });

  it('lists contacts by nickname with a short address', () => {
    const { tree } = render();

    const text = labels(tree);
    expect(text.indexOf('Алиса')).toBeLessThan(text.indexOf('Маша'));
    expect(text).toContain('0xd8da…6045');
    tree.unmount();
  });

  it('edits a nickname in place and renames the chat', async () => {
    const { tree, byId, has, press } = render();

    await press(`contact-edit-${peerKey}`);
    expect(byId(`contact-input-${peerKey}`).props.value).toBe('Маша');
    act(() => byId(`contact-input-${peerKey}`).props.onChangeText('  Мария '));
    await press(`contact-save-${peerKey}`);

    expect(useChatStore.getState().contacts[peerKey]).toBe('Мария');
    expect(useChatStore.getState().chats[0].name).toBe('Мария');
    expect(has(`contact-input-${peerKey}`)).toBe(false);
    tree.unmount();
  });

  it('does not save an empty nickname', async () => {
    const { tree, byId, press } = render();

    await press(`contact-edit-${peerKey}`);
    act(() => byId(`contact-input-${peerKey}`).props.onChangeText('   '));

    expect(byId(`contact-save-${peerKey}`).props.disabled).toBe(true);
    tree.unmount();
  });

  it('discards the draft on cancel', async () => {
    const { tree, byId, press } = render();

    await press(`contact-edit-${peerKey}`);
    act(() => byId(`contact-input-${peerKey}`).props.onChangeText('Другое'));
    await press(`contact-cancel-${peerKey}`);
    await press(`contact-edit-${peerKey}`);

    expect(byId(`contact-input-${peerKey}`).props.value).toBe('Маша');
    expect(useChatStore.getState().contacts[peerKey]).toBe('Маша');
    tree.unmount();
  });

  it('keeps editing and shows an error when saving fails', async () => {
    jest
      .spyOn(DatabaseService, 'saveContact')
      .mockRejectedValue(new Error('disk full'));
    const { tree, byId, has, press } = render();

    await press(`contact-edit-${peerKey}`);
    act(() => byId(`contact-input-${peerKey}`).props.onChangeText('Мария'));
    await press(`contact-save-${peerKey}`);

    expect(has('contact-error')).toBe(true);
    expect(has(`contact-input-${peerKey}`)).toBe(true);
    tree.unmount();
  });

  it('clears the error when the edit is cancelled', async () => {
    jest
      .spyOn(DatabaseService, 'saveContact')
      .mockRejectedValue(new Error('disk full'));
    const { tree, has, press } = render();

    await press(`contact-edit-${peerKey}`);
    await press(`contact-save-${peerKey}`);
    expect(has('contact-error')).toBe(true);
    await press(`contact-cancel-${peerKey}`);

    expect(has('contact-error')).toBe(false);
    tree.unmount();
  });

  it('saves once on a double tap', async () => {
    const save = jest.spyOn(DatabaseService, 'saveContact');
    const { tree, byId, press } = render();

    await press(`contact-edit-${peerKey}`);
    await act(async () => {
      const onPress = byId(`contact-save-${peerKey}`).props.onPress;
      await Promise.all([onPress(), onPress()]);
    });

    expect(save).toHaveBeenCalledTimes(1);
    tree.unmount();
  });

  it('deletes only after confirmation, keeping the chat', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const { tree, has, press } = render();

    await press(`contact-delete-${peerKey}`);
    expect(useChatStore.getState().contacts[peerKey]).toBe('Маша');
    expect(alert.mock.calls[0][1]).toMatch(/останутся/);

    const destroy = alert.mock.calls[0][2]?.find(
      button => button.style === 'destructive',
    );
    await act(async () => {
      destroy?.onPress?.();
    });

    expect(useChatStore.getState().contacts[peerKey]).toBeUndefined();
    expect(useChatStore.getState().chats[0]).toMatchObject({
      id: 'direct',
      name: '0xd8dA…6045',
    });
    expect(has(`contact-${peerKey}`)).toBe(false);
    tree.unmount();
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
