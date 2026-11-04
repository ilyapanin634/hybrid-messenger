import React, { useEffect, useMemo, useState } from 'react';
import { StatusBar } from 'react-native';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import ChatListScreen from './src/screens/ChatListScreen';
import ChatScreen from './src/screens/ChatScreen';
import AddContactScreen from './src/screens/AddContactScreen';
import ProfileScreen from './src/screens/ProfileScreen';
import OnboardingScreen from './src/screens/OnboardingScreen';
import { isOnboardingDone } from './src/services/OnboardingService';
import { buildNavigationTheme } from './src/theme/navigationTheme';
import { useTheme, useThemeStore } from './src/theme/useTheme';
import type { RootStackParamList } from './src/navigation/types';
import { startServices } from './src/MessengerService';

const Stack = createNativeStackNavigator<RootStackParamList>();

// Opening a chat slides it in from the right (and back out on "Back").
export const CHAT_SCREEN_OPTIONS = {
  animation: 'slide_from_right',
  animationDuration: 280,
} as const;

export default function App() {
  // null until the saved flag is read, so the right first screen is chosen
  // without flashing the chat list at a new user.
  const [onboarded, setOnboarded] = useState<boolean | null>(null);
  const { colors, isDark } = useTheme();
  const navigationTheme = useMemo(() => buildNavigationTheme(colors), [colors]);

  useEffect(() => {
    let cancelled = false;
    // The saved theme is read together with the flag, so the first frame is
    // already in the right colors (no light flash for a dark-mode user).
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
    // Bluetooth may be off or permission denied: the app still works online.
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
            // Native transition (UI thread), the same on both platforms;
            // Android's default would otherwise be a fade.
            options={CHAT_SCREEN_OPTIONS}
          />
          <Stack.Screen name="AddContact" component={AddContactScreen} />
          <Stack.Screen name="Profile" component={ProfileScreen} />
        </Stack.Navigator>
      </NavigationContainer>
    </SafeAreaProvider>
  );
}
