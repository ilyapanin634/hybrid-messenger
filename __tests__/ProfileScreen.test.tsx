import React from 'react';
import { Alert, Text } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import NetInfo from '@react-native-community/netinfo';
import * as Clipboard from 'expo-clipboard';
import ProfileScreen from '../src/screens/ProfileScreen';
import * as AccountService from '../src/services/AccountService';

jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return { SafeAreaView: View };
});

jest.mock('../src/services/AccountService', () => ({
  getWalletAddress: jest.fn(),
  getSeedPhrase: jest.fn(),
  signOut: jest.fn(),
}));

const ADDRESS = '0xd8dA6BF26964aF9D7eEd9e10C3C4A5F7B0e1f1a3';
const PHRASE =
  'abandon ability able about above absent absorb abstract absurd abuse access accident';
const account = AccountService as jest.Mocked<typeof AccountService>;
const useNetInfo = NetInfo.useNetInfo as jest.Mock;

const navigation = { goBack: jest.fn(), reset: jest.fn() };
const mounted: ReactTestRenderer.ReactTestRenderer[] = [];

const render = async () => {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = ReactTestRenderer.create(
      <ProfileScreen
        navigation={navigation as never}
        route={{ key: 'Profile', name: 'Profile' }}
      />,
    );
  });
  mounted.push(tree);
  return tree;
};

const press = (tree: ReactTestRenderer.ReactTestRenderer, testID: string) =>
  act(async () => {
    await tree.root.findByProps({ testID }).props.onPress();
  });

const textOf = (node: ReactTestRenderer.ReactTestInstance) =>
  node
    .findAllByType(Text)
    .map(item => [item.props.children].flat().join(''))
    .join('|');

beforeEach(() => {
  jest.clearAllMocks();
  account.getWalletAddress.mockResolvedValue(ADDRESS);
  account.getSeedPhrase.mockResolvedValue(PHRASE);
  account.signOut.mockResolvedValue();
  useNetInfo.mockReturnValue({ isConnected: true, isInternetReachable: true });
});

afterEach(() => {
  act(() => mounted.splice(0).forEach(tree => tree.unmount()));
  jest.restoreAllMocks();
});

it('shows the wallet address and copies it', async () => {
  const tree = await render();

  expect(
    tree.root.findByProps({ testID: 'wallet-address' }).props.children,
  ).toBe(ADDRESS);
  await press(tree, 'copy-address');

  expect(Clipboard.setStringAsync).toHaveBeenCalledWith(ADDRESS);
  expect(textOf(tree.root.findByProps({ testID: 'copy-address' }))).toBe(
    'Скопировано',
  );
});

it('cannot copy before the address has loaded', async () => {
  account.getWalletAddress.mockReturnValue(new Promise(() => {}));
  const tree = await render();

  expect(tree.root.findByProps({ testID: 'copy-address' }).props.disabled).toBe(
    true,
  );
});

it.each([
  [{ isConnected: true, isInternetReachable: true }, 'Онлайн'],
  [{ isConnected: true, isInternetReachable: null }, 'Онлайн'],
  [{ isConnected: false, isInternetReachable: false }, 'Офлайн'],
])('shows the network as %j -> %s', async (state, label) => {
  useNetInfo.mockReturnValue(state);
  const tree = await render();

  expect(textOf(tree.root.findByProps({ testID: 'network-status' }))).toBe(
    label,
  );
});

describe('seed phrase', () => {
  it('stays hidden until the user asks, then shows 12 numbered words', async () => {
    const tree = await render();
    await press(tree, 'show-seed');

    expect(account.getSeedPhrase).not.toHaveBeenCalled();
    expect(tree.root.findAllByProps({ testID: 'seed-words' })).toHaveLength(0);

    await press(tree, 'reveal-seed');

    const words = tree.root.findByProps({ testID: 'seed-words' });
    const text = textOf(words);
    expect(text).toContain('1. abandon');
    expect(text).toContain('12. accident');
    expect(words.findAllByType(Text)).toHaveLength(12);
  });

  it('forgets the phrase when the window is closed', async () => {
    const tree = await render();
    await press(tree, 'show-seed');
    await press(tree, 'reveal-seed');

    await press(tree, 'close-seed');
    await press(tree, 'show-seed');

    expect(tree.root.findAllByProps({ testID: 'seed-words' })).toHaveLength(0);
    expect(
      tree.root.findAllByProps({ testID: 'reveal-seed' }).length,
    ).toBeGreaterThan(0);
  });

  it('explains when the wallet has no phrase', async () => {
    account.getSeedPhrase.mockResolvedValue(null);
    const tree = await render();
    await press(tree, 'show-seed');
    await press(tree, 'reveal-seed');

    expect(
      tree.root.findAllByProps({ testID: 'seed-unavailable' }).length,
    ).toBeGreaterThan(0);
    expect(tree.root.findAllByProps({ testID: 'seed-words' })).toHaveLength(0);
  });

  it('never prints the phrase to the console', async () => {
    const spies = (['log', 'info', 'warn', 'error'] as const).map(method =>
      jest.spyOn(console, method).mockImplementation(() => {}),
    );
    const tree = await render();
    await press(tree, 'show-seed');
    await press(tree, 'reveal-seed');

    const logged = spies.flatMap(spy => spy.mock.calls.flat()).join(' ');
    expect(logged).not.toContain('abandon');
  });
});

describe('sign out', () => {
  const confirm = (alert: jest.SpyInstance) => {
    const buttons = alert.mock.calls[0][2] ?? [];
    return buttons.find((button: { text?: string }) => button.text === 'Выйти');
  };

  it('asks first and signs out only after confirmation', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const tree = await render();

    await press(tree, 'sign-out');

    expect(account.signOut).not.toHaveBeenCalled();
    expect(alert.mock.calls[0][1]).toContain('безвозвратно');
    const button = confirm(alert);
    expect(button.style).toBe('destructive');

    await act(async () => {
      await button.onPress();
    });

    expect(account.signOut).toHaveBeenCalledTimes(1);
    expect(navigation.reset).toHaveBeenCalledWith({
      index: 0,
      routes: [{ name: 'Onboarding' }],
    });
  });

  it('does nothing when cancelled', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const tree = await render();
    await press(tree, 'sign-out');

    const cancel = alert.mock.calls[0][2]?.find(
      button => button.text === 'Отмена',
    );
    expect(cancel?.style).toBe('cancel');
    expect(account.signOut).not.toHaveBeenCalled();
  });

  it('reports a failed sign-out', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    account.signOut.mockRejectedValue(new Error('x'));
    const tree = await render();
    await press(tree, 'sign-out');

    await act(async () => {
      await confirm(alert).onPress();
    });

    expect(alert).toHaveBeenLastCalledWith(
      'Ошибка',
      expect.stringContaining('Повторите'),
    );
  });
});

describe('seed phrase races (audit)', () => {
  it('drops a phrase that arrives after the window was closed', async () => {
    let answer!: (phrase: string) => void;
    account.getSeedPhrase.mockReturnValue(
      new Promise<string>(resolve => {
        answer = resolve;
      }),
    );
    const tree = await render();
    await press(tree, 'show-seed');
    // Нажимаем «показать» и закрываем окно, пока keychain не ответил.
    let reveal!: Promise<void>;
    await act(async () => {
      reveal = tree.root.findByProps({ testID: 'reveal-seed' }).props.onPress();
    });
    await press(tree, 'close-seed');
    await act(async () => {
      answer(PHRASE);
      await reveal;
    });

    // При повторном открытии виден шаг «показать», а не сами слова.
    await press(tree, 'show-seed');
    expect(tree.root.findAllByProps({ testID: 'seed-words' })).toHaveLength(0);
    expect(
      tree.root.findAllByProps({ testID: 'reveal-seed' }).length,
    ).toBeGreaterThan(0);
  });
});
