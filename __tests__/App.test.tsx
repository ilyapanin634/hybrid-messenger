/**
 * @format
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import App from '../App';
import OnboardingScreen from '../src/screens/OnboardingScreen';
import ChatListScreen from '../src/screens/ChatListScreen';
import { __resetStore } from '../__mocks__/async-storage';

// Настоящий провайдер ничего не рендерит, пока натив не сообщит insets.
jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);

// Настоящий контейнер получает состояние асинхронно и до этого ничего не
// рендерит; здесь хватит простой обёртки.
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  NavigationContainer: ({ children }: { children: React.ReactNode }) =>
    children,
  useNavigation: () => ({ navigate: jest.fn() }),
}));

// Пропсы каждого зарегистрированного экрана с последнего рендера.
const mockScreens: Record<string, { options?: unknown }> = {};

// Настоящему native stack нужны нативные экраны; эта замена рендерит только
// экран из `initialRouteName` — именно это тесты и проверяют.
jest.mock('@react-navigation/native-stack', () => {
  const ReactLib = require('react');
  return {
    createNativeStackNavigator: () => ({
      Screen: () => null,
      Navigator: ({
        initialRouteName,
        children,
      }: {
        initialRouteName: string;
        children: React.ReactElement<{ name: string; component: React.FC }>[];
      }) => {
        ReactLib.Children.toArray(children).forEach(
          (child: React.ReactElement<{ name: string; options?: unknown }>) => {
            mockScreens[child.props.name] = child.props;
          },
        );
        const screen = ReactLib.Children.toArray(children).find(
          (child: React.ReactElement<{ name: string }>) =>
            child.props.name === initialRouteName,
        ) as React.ReactElement<{ component: React.FC }>;
        const Component = screen.props.component;
        return ReactLib.createElement(
          Component as React.ComponentType<object>,
          {
            navigation: {},
            route: { params: {} },
          } as object,
        );
      },
    }),
  };
});

beforeEach(() => __resetStore());

const render = async () => {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<App />);
  });
  return tree;
};

test('renders correctly', async () => {
  await render();
});

test('opens a chat with a slide from the right', async () => {
  await render();

  expect(mockScreens.Chat.options).toEqual({
    animation: 'slide_from_right',
    animationDuration: 280,
  });
  // Остальные экраны оставляют анимацию платформы по умолчанию.
  expect(mockScreens.ChatList.options).toBeUndefined();
});

test('shows the welcome screen on the first launch', async () => {
  const tree = await render();

  expect(tree.root.findAllByType(OnboardingScreen)).toHaveLength(1);
  expect(tree.root.findAllByType(ChatListScreen)).toHaveLength(0);
});

test('goes straight to the chat list once the welcome screen was seen', async () => {
  await AsyncStorage.setItem('onboarding:done', '1');

  const tree = await render();

  expect(tree.root.findAllByType(ChatListScreen)).toHaveLength(1);
  expect(tree.root.findAllByType(OnboardingScreen)).toHaveLength(0);
});
