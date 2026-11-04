import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import AddContactScreen, {
  normalizePeerAddress,
} from '../src/screens/AddContactScreen';
import { useChatStore } from '../src/store/useChatStore';
import { DatabaseService } from '../src/services/DatabaseService';

jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return { SafeAreaView: View };
});

const LOWER = '0xd8da6bf26964af9d7eed9e10c3c4a5f7b0e1f1a3';
const CHECKSUMMED = '0xd8Da6BF26964Af9d7eeD9E10C3C4A5F7B0e1f1a3';

const mounted: ReactTestRenderer.ReactTestRenderer[] = [];

const renderScreen = () => {
  const navigation = { replace: jest.fn(), goBack: jest.fn() };
  let tree!: ReactTestRenderer.ReactTestRenderer;
  act(() => {
    tree = ReactTestRenderer.create(
      <AddContactScreen
        navigation={navigation as never}
        route={{ key: 'AddContact', name: 'AddContact' }}
      />,
    );
  });
  mounted.push(tree);
  const byId = (id: string) => tree.root.findByProps({ testID: id });
  const type = (id: string, text: string) =>
    act(() => byId(id).props.onChangeText(text));
  const pressAdd = () =>
    act(async () => {
      await byId('add-button').props.onPress();
    });
  return { tree, navigation, byId, type, pressAdd };
};

let createChatSpy: jest.SpyInstance;

// Импорт стора запускает hydrate(); ждём его, иначе он затрёт состояние,
// которое готовит тест.
beforeAll(() => new Promise(resolve => setImmediate(resolve)));

beforeEach(() => {
  useChatStore.setState({ chats: [], messages: {}, currentChatId: null });
  createChatSpy = jest.spyOn(DatabaseService, 'createChat').mockResolvedValue();
});

afterEach(() => {
  // Размонтируем, чтобы сброс стора в следующем тесте не перерисовывал этот экран.
  act(() => mounted.splice(0).forEach(tree => tree.unmount()));
  jest.restoreAllMocks();
});

describe('normalizePeerAddress', () => {
  it('checksums a valid address and trims whitespace', () => {
    expect(normalizePeerAddress(`  ${LOWER}  `)).toBe(CHECKSUMMED);
  });

  it('accepts an address typed without the 0x prefix', () => {
    expect(normalizePeerAddress(LOWER.slice(2))).toBe(CHECKSUMMED);
  });

  it.each([
    '',
    '0x123',
    '0xZZda6bf26964af9d7eed9e10c3c4a5f7b0e1f1a3',
    // Смешанный регистр с неверной контрольной суммой — скорее всего опечатка.
    '0xD8da6bf26964af9d7eed9e10c3c4a5f7b0e1f1a3',
  ])('rejects %p', input => {
    expect(normalizePeerAddress(input)).toBeNull();
  });
});

describe('AddContactScreen', () => {
  it('creates a chat with the address as peerAddress and opens it', async () => {
    const { navigation, type, pressAdd } = renderScreen();

    type('address-input', LOWER);
    type('name-input', '  Alice  ');
    await pressAdd();

    const [chat] = useChatStore.getState().chats;
    expect(chat).toMatchObject({ name: 'Alice', peerAddress: CHECKSUMMED });
    expect(createChatSpy).toHaveBeenCalledWith(
      expect.objectContaining({ id: chat.id, peerAddress: CHECKSUMMED }),
    );
    expect(navigation.replace).toHaveBeenCalledWith('Chat', {
      chatId: chat.id,
    });
  });

  it('names the chat after the short address when no name is given', async () => {
    const { type, pressAdd } = renderScreen();

    type('address-input', LOWER);
    await pressAdd();

    expect(useChatStore.getState().chats[0].name).toBe('0xd8Da…f1a3');
  });

  it('shows an error and saves nothing for an invalid address', async () => {
    const { byId, navigation, type, pressAdd } = renderScreen();

    type('address-input', '0x123');
    await pressAdd();

    expect(byId('address-error').props.children).toMatch(/valid wallet/);
    expect(createChatSpy).not.toHaveBeenCalled();
    expect(navigation.replace).not.toHaveBeenCalled();
  });

  it('opens the existing chat instead of adding a duplicate', async () => {
    useChatStore.setState({
      chats: [
        {
          id: 'chat-existing',
          name: 'Alice',
          lastMessage: '',
          unreadCount: 0,
          peerAddress: CHECKSUMMED,
        },
      ],
    });
    const { navigation, type, pressAdd } = renderScreen();

    type('address-input', LOWER);
    await pressAdd();

    expect(createChatSpy).not.toHaveBeenCalled();
    expect(navigation.replace).toHaveBeenCalledWith('Chat', {
      chatId: 'chat-existing',
    });
  });

  it('keeps the user on the screen when saving fails', async () => {
    createChatSpy.mockRejectedValue(new Error('disk full'));
    const { byId, navigation, type, pressAdd } = renderScreen();

    type('address-input', LOWER);
    await pressAdd();

    expect(byId('address-error').props.children).toMatch(/Could not save/);
    expect(useChatStore.getState().chats).toHaveLength(0);
    expect(navigation.replace).not.toHaveBeenCalled();
  });

  it('disables Add until an address is entered', () => {
    const { byId, type } = renderScreen();

    expect(byId('add-button').props.disabled).toBe(true);
    type('address-input', LOWER);
    expect(byId('add-button').props.disabled).toBe(false);
  });
});

describe('double taps (audit)', () => {
  it('creates the contact once when "Add" is tapped twice quickly', async () => {
    let finish!: () => void;
    createChatSpy.mockReturnValue(
      new Promise<void>(resolve => {
        finish = resolve;
      }),
    );
    const { byId, type } = renderScreen();
    type('address-input', LOWER);

    // Оба нажатия приходят до того, как закончится первое сохранение (и до перерисовки).
    await act(async () => {
      const add = byId('add-button').props.onPress;
      const first = add();
      const second = add();
      finish();
      await Promise.all([first, second]);
    });

    expect(createChatSpy).toHaveBeenCalledTimes(1);
    expect(
      useChatStore
        .getState()
        .chats.filter(chat => chat.peerAddress === CHECKSUMMED),
    ).toHaveLength(1);
  });
});
