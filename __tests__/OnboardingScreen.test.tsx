import React from 'react';
import { Text } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import * as Clipboard from 'expo-clipboard';
import OnboardingScreen from '../src/screens/OnboardingScreen';
import * as AccountService from '../src/services/AccountService';
import { isOnboardingDone } from '../src/services/OnboardingService';
import { __resetStore } from '../__mocks__/async-storage';

jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return { SafeAreaView: View };
});

jest.mock('../src/services/AccountService', () => ({
  getWalletAddress: jest.fn(),
}));

const ADDRESS = '0xd8dA6BF26964aF9D7eEd9e10C3C4A5F7B0e1f1a3';
const getAddress = AccountService.getWalletAddress as jest.Mock;
const navigation = { reset: jest.fn() };

const render = async () => {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = ReactTestRenderer.create(
      <OnboardingScreen
        navigation={navigation as never}
        route={{ key: 'Onboarding', name: 'Onboarding' }}
      />,
    );
  });
  return tree;
};

const texts = (tree: ReactTestRenderer.ReactTestRenderer) =>
  tree.root
    .findAllByType(Text)
    .map(node => [node.props.children].flat().join(''));

const press = (tree: ReactTestRenderer.ReactTestRenderer, testID: string) =>
  act(async () => {
    await tree.root.findByProps({ testID }).props.onPress();
  });

beforeEach(() => {
  __resetStore();
  jest.clearAllMocks();
  getAddress.mockResolvedValue(ADDRESS);
});

it('explains the app and shows the wallet address', async () => {
  const tree = await render();

  const all = texts(tree).join('\n');
  expect(all).toContain('децентрализованный мессенджер');
  expect(all).toContain('зашифрованы');
  expect(all).toContain('XMTP');
  expect(all).toContain('Bluetooth (Mesh)');
  expect(texts(tree)).toContain(ADDRESS);
});

it('copies the address and confirms it', async () => {
  jest.useFakeTimers();
  const tree = await render();

  await press(tree, 'onboarding-copy');

  expect(Clipboard.setStringAsync).toHaveBeenCalledWith(ADDRESS);
  expect(texts(tree)).toContain('Скопировано');
  act(() => {
    jest.advanceTimersByTime(2000);
  });
  expect(texts(tree)).toContain('Скопировать');
  act(() => tree.unmount());
  jest.useRealTimers();
});

it('cannot copy before the address is known', async () => {
  getAddress.mockReturnValue(new Promise(() => {}));
  const tree = await render();

  expect(
    tree.root.findByProps({ testID: 'onboarding-copy' }).props.disabled,
  ).toBe(true);
  expect(texts(tree)).toContain('Создаём ключи…');
});

it('says so, and still lets the user in, when the wallet cannot be read', async () => {
  getAddress.mockRejectedValue(new Error('keychain locked'));
  const tree = await render();

  expect(texts(tree)).toContain('Не удалось получить адрес');
  await press(tree, 'onboarding-start');
  expect(navigation.reset).toHaveBeenCalled();
});

it('saves the flag and opens the chat list on "Начать работу"', async () => {
  const tree = await render();
  expect(await isOnboardingDone()).toBe(false);

  await press(tree, 'onboarding-start');

  expect(await isOnboardingDone()).toBe(true);
  expect(navigation.reset).toHaveBeenCalledWith({
    index: 0,
    routes: [{ name: 'ChatList' }],
  });
});

it('opens the chat list even if the flag cannot be saved', async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  const AsyncStorage = require('@react-native-async-storage/async-storage')
    .default as { setItem: jest.Mock };
  AsyncStorage.setItem.mockRejectedValueOnce(new Error('disk full'));
  const tree = await render();

  await press(tree, 'onboarding-start');

  expect(navigation.reset).toHaveBeenCalled();
});
