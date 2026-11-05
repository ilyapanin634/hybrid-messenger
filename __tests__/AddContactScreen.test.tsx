import React from 'react';
import { Alert, ScrollView } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { JsonRpcProvider } from 'ethers';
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
  useChatStore.setState({
    chats: [],
    contacts: {},
    messages: {},
    currentChatId: null,
  });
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

    expect(byId('address-error').props.children).toMatch(/адрес кошелька/);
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

    expect(byId('address-error').props.children).toMatch(
      /Не удалось сохранить/,
    );
    expect(useChatStore.getState().chats).toHaveLength(0);
    expect(navigation.replace).not.toHaveBeenCalled();
  });

  it('saves the nickname to the address book', async () => {
    const save = jest.spyOn(DatabaseService, 'saveContact').mockResolvedValue();
    const { type, pressAdd } = renderScreen();

    type('name-input', '  Маша  ');
    type('address-input', LOWER);
    await pressAdd();

    expect(save).toHaveBeenCalledWith(LOWER, 'Маша');
    expect(useChatStore.getState().contacts).toEqual({ [LOWER]: 'Маша' });
    expect(useChatStore.getState().chats[0].name).toBe('Маша');
  });

  it('adds no address book entry when no nickname is given', async () => {
    const save = jest.spyOn(DatabaseService, 'saveContact').mockResolvedValue();
    const { type, pressAdd } = renderScreen();

    type('address-input', LOWER);
    await pressAdd();

    expect(save).not.toHaveBeenCalled();
  });

  it('renames an existing chat when a nickname is given for its address', async () => {
    jest.spyOn(DatabaseService, 'saveContact').mockResolvedValue();
    useChatStore.setState({
      chats: [
        {
          id: 'chat-existing',
          name: '0xd8Da…f1a3',
          lastMessage: '',
          unreadCount: 0,
          peerAddress: LOWER,
        },
      ],
    });
    const { navigation, type, pressAdd } = renderScreen();

    type('name-input', 'Маша');
    type('address-input', CHECKSUMMED);
    await pressAdd();

    expect(createChatSpy).not.toHaveBeenCalled();
    expect(useChatStore.getState().chats[0].name).toBe('Маша');
    expect(navigation.replace).toHaveBeenCalledWith('Chat', {
      chatId: 'chat-existing',
    });
  });

  it('shows the address book under the form, and no list when it is empty', () => {
    const empty = renderScreen();
    expect(empty.tree.root.findAllByProps({ testID: 'contact-list' })).toEqual(
      [],
    );

    act(() => useChatStore.setState({ contacts: { [LOWER]: 'Маша' } }));

    expect(
      empty.tree.root.findAllByProps({ testID: `contact-${LOWER}` }).length,
    ).toBeGreaterThan(0);
  });

  describe('keeping the edited contact above the keyboard', () => {
    const layout = (y: number) => ({ nativeEvent: { layout: { y } } });

    const prepare = async () => {
      const screen = renderScreen();
      act(() => useChatStore.setState({ contacts: { [LOWER]: 'Маша' } }));
      const { byId } = screen;
      // Список на 300 от начала контента, строка на 120 внутри списка.
      act(() => {
        byId('contact-list').props.onLayout(layout(300));
        byId(`contact-${LOWER}`).props.onLayout(layout(120));
      });
      const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo');
      const press = (id: string) =>
        act(async () => {
          await byId(id).props.onPress();
        });
      return { ...screen, scrollTo, press };
    };

    it('scrolls to the row at once, for an already open keyboard', async () => {
      const { scrollTo, press } = await prepare();

      await press(`contact-edit-${LOWER}`);

      expect(scrollTo).toHaveBeenCalledWith({ y: 404 });
    });

    it('scrolls again once the keyboard has shrunk the view', async () => {
      const { byId, scrollTo, press } = await prepare();
      await press(`contact-edit-${LOWER}`);
      scrollTo.mockClear();

      act(() => byId('add-contact-scroll').props.onLayout());

      expect(scrollTo).toHaveBeenCalledWith({ y: 404 });
    });

    it('leaves the scroll alone after the edit ends', async () => {
      const { byId, scrollTo, press } = await prepare();
      await press(`contact-edit-${LOWER}`);
      await press(`contact-cancel-${LOWER}`);
      scrollTo.mockClear();

      act(() => byId('add-contact-scroll').props.onLayout());

      expect(scrollTo).not.toHaveBeenCalled();
    });

    it('does not scroll when the form itself resizes', async () => {
      const { byId, scrollTo } = await prepare();

      act(() => byId('add-contact-scroll').props.onLayout());

      expect(scrollTo).not.toHaveBeenCalled();
    });
  });

  it('disables Add until an address is entered', () => {
    const { byId, type } = renderScreen();

    expect(byId('add-button').props.disabled).toBe(true);
    type('address-input', LOWER);
    expect(byId('add-button').props.disabled).toBe(false);
  });
});

describe('ENS names', () => {
  // Настоящий ethers, подменён только сетевой вызов.
  const resolve = () => jest.spyOn(JsonRpcProvider.prototype, 'resolveName');
  // Нажимает кнопку в окне подтверждения адреса.
  const answerConfirm = (label: string) =>
    jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
      buttons?.find(button => button.text === label)?.onPress?.();
    });

  it('shows the resolved address, then saves the ENS name as the nickname', async () => {
    jest.spyOn(DatabaseService, 'saveContact').mockResolvedValue();
    resolve().mockResolvedValue(LOWER);
    const alert = answerConfirm('Добавить');
    const { navigation, type, pressAdd } = renderScreen();

    type('address-input', ' Alice.ETH ');
    await pressAdd();

    expect(alert.mock.calls[0][1]).toContain(CHECKSUMMED);
    const [chat] = useChatStore.getState().chats;
    expect(chat).toMatchObject({ name: 'alice.eth', peerAddress: CHECKSUMMED });
    expect(navigation.replace).toHaveBeenCalledWith('Chat', {
      chatId: chat.id,
    });
  });

  it('prefers the typed nickname over the ENS name', async () => {
    jest.spyOn(DatabaseService, 'saveContact').mockResolvedValue();
    resolve().mockResolvedValue(LOWER);
    answerConfirm('Добавить');
    const { type, pressAdd } = renderScreen();

    type('name-input', 'Алиса');
    type('address-input', 'alice.eth');
    await pressAdd();

    expect(useChatStore.getState().chats[0].name).toBe('Алиса');
  });

  it('keeps an existing nickname when only the ENS name is entered', async () => {
    const save = jest.spyOn(DatabaseService, 'saveContact').mockResolvedValue();
    resolve().mockResolvedValue(LOWER);
    answerConfirm('Добавить');
    useChatStore.setState({
      contacts: { [LOWER]: 'Маша' },
      chats: [
        {
          id: 'chat-existing',
          name: 'Маша',
          lastMessage: '',
          unreadCount: 0,
          peerAddress: CHECKSUMMED,
        },
      ],
    });
    const { navigation, type, pressAdd } = renderScreen();

    type('address-input', 'alice.eth');
    await pressAdd();

    expect(save).not.toHaveBeenCalled();
    expect(useChatStore.getState().chats[0].name).toBe('Маша');
    expect(navigation.replace).toHaveBeenCalledWith('Chat', {
      chatId: 'chat-existing',
    });
  });

  it('saves nothing when the resolved address is declined', async () => {
    resolve().mockResolvedValue(LOWER);
    answerConfirm('Отмена');
    const { byId, navigation, type, pressAdd } = renderScreen();

    type('address-input', 'alice.eth');
    await pressAdd();

    expect(createChatSpy).not.toHaveBeenCalled();
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(byId('add-button').props.disabled).toBe(false);
  });

  it('treats dismissing the Android dialog as declining', async () => {
    resolve().mockResolvedValue(LOWER);
    jest
      .spyOn(Alert, 'alert')
      .mockImplementation((_t, _m, _b, options) => options?.onDismiss?.());
    const { navigation, type, pressAdd } = renderScreen();

    type('address-input', 'alice.eth');
    await pressAdd();

    expect(navigation.replace).not.toHaveBeenCalled();
  });

  it('shows the error of an unknown name and lets the user retry', async () => {
    resolve().mockResolvedValue(null);
    const { byId, type, pressAdd } = renderScreen();

    type('address-input', 'nobody.eth');
    await pressAdd();

    expect(byId('address-error').props.children).toMatch(/не найдено/);
    expect(byId('add-button').props.disabled).toBe(false);
  });

  it('asks nothing if the user left while the name was resolving', async () => {
    let answer!: (address: string) => void;
    resolve().mockReturnValue(
      new Promise<string>(done => {
        answer = done;
      }),
    );
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const { tree, navigation, byId, type } = renderScreen();
    type('address-input', 'alice.eth');

    let submit!: Promise<void>;
    await act(async () => {
      submit = byId('add-button').props.onPress();
      await new Promise(done => setImmediate(done));
    });
    act(() => tree.unmount());
    mounted.splice(0);
    await act(async () => {
      answer(LOWER);
      await submit;
    });

    expect(alert).not.toHaveBeenCalled();
    expect(navigation.replace).not.toHaveBeenCalled();
  });
});

describe('leaving during the confirmation', () => {
  it('saves nothing if the screen closed while the dialog was open', async () => {
    jest
      .spyOn(JsonRpcProvider.prototype, 'resolveName')
      .mockResolvedValue(LOWER);
    let accept!: () => void;
    jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
      accept = () => buttons?.[1].onPress?.();
    });
    const { tree, navigation, byId, type } = renderScreen();
    type('address-input', 'alice.eth');

    let submit!: Promise<void>;
    await act(async () => {
      submit = byId('add-button').props.onPress();
      await new Promise(done => setImmediate(done));
    });
    act(() => tree.unmount());
    mounted.splice(0);
    await act(async () => {
      accept();
      await submit;
    });

    expect(createChatSpy).not.toHaveBeenCalled();
    expect(navigation.replace).not.toHaveBeenCalled();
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
