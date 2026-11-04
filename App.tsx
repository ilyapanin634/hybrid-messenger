import React, { useEffect, useMemo, useState } from 'react';
import { StatusBar } from 'react-native';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import ChatListScreen from './src/screens/ChatListScreen';
import ChatScreen from './src/screens/ChatScreen';
import AddContactScreen from './src/screens/AddContactScreen';
import CreateGroupScreen from './src/screens/CreateGroupScreen';
import ProfileScreen from './src/screens/ProfileScreen';
import SettingsScreen from './src/screens/SettingsScreen';
import OnboardingScreen from './src/screens/OnboardingScreen';
import { isOnboardingDone } from './src/services/OnboardingService';
import { buildNavigationTheme } from './src/theme/navigationTheme';
import { useTheme, useThemeStore } from './src/theme/useTheme';
import type { RootStackParamList } from './src/navigation/types';
import { startServices } from './src/MessengerService';

const Stack = createNativeStackNavigator<RootStackParamList>();

export const CHAT_SCREEN_OPTIONS = {
  animation: 'slide_from_right',
  animationDuration: 280,
} as const;

export default function App() {
  // null, пока флаг не прочитан: так сразу выбирается нужный первый экран и
  // новый пользователь не видит мелькнувший список чатов.
  const [onboarded, setOnboarded] = useState<boolean | null>(null);
  const { colors, isDark } = useTheme();
  const navigationTheme = useMemo(() => buildNavigationTheme(colors), [colors]);

  useEffect(() => {
    let cancelled = false;
    // Тема читается вместе с флагом, чтобы первый кадр уже был в нужных
    // цветах (без белой вспышки у тех, кто выбрал тёмную).
    Promise.all([isOnboardingDone(), useThemeStore.getState().hydrate()]).then(
      ([done]) => {
        if (!cancelled) {
          setOnboarded(done);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    // Bluetooth может быть выключен или без разрешения — онлайн приложение
    // всё равно работает.
    startServices();
  }, []);

  if (onboarded === null) {
    return null;
  }

  return (
    <SafeAreaProvider>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} />
      <NavigationContainer theme={navigationTheme}>
        <Stack.Navigator
          initialRouteName={onboarded ? 'ChatList' : 'Onboarding'}
          screenOptions={{
            headerShown: false,
            contentStyle: { backgroundColor: colors.background },
          }}
        >
          <Stack.Screen name="Onboarding" component={OnboardingScreen} />
          <Stack.Screen name="ChatList" component={ChatListScreen} />
          <Stack.Screen
            name="Chat"
            component={ChatScreen}
            // Нативный переход (на UI-потоке), одинаковый на обеих платформах;
            // на Android по умолчанию было бы затухание.
            options={CHAT_SCREEN_OPTIONS}
          />
          <Stack.Screen name="AddContact" component={AddContactScreen} />
          <Stack.Screen name="CreateGroup" component={CreateGroupScreen} />
          <Stack.Screen name="Profile" component={ProfileScreen} />
          <Stack.Screen name="Settings" component={SettingsScreen} />
        </Stack.Navigator>
      </NavigationContainer>
    </SafeAreaProvider>
  );
}
