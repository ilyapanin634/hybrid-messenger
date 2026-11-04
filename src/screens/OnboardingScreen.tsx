import React, { useEffect, useRef, useState } from 'react';
import { Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../navigation/types';
import { getWalletAddress } from '../services/AccountService';
import { markOnboardingDone } from '../services/OnboardingService';
import { useThemedStyles } from '../theme/useTheme';
import type { Palette } from '../theme/colors';
import PressableScale from '../components/PressableScale';

type OnboardingScreenProps = NativeStackScreenProps<
  RootStackParamList,
  'Onboarding'
>;

const COPIED_MS = 2000;

export default function OnboardingScreen({
  navigation,
}: OnboardingScreenProps) {
  const styles = useThemedStyles(createStyles);
  const [address, setAddress] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    // При самом первом запуске создаёт кошелёк.
    getWalletAddress()
      .then(value => {
        if (!cancelled) {
          setAddress(value);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFailed(true);
        }
      });
    return () => {
      cancelled = true;
      mounted.current = false;
      if (copiedTimer.current) {
        clearTimeout(copiedTimer.current);
      }
    };
  }, []);

  const copyAddress = async () => {
    if (!address) {
      return;
    }
    await Clipboard.setStringAsync(address);
    // Экран мог закрыться, пока шло обращение к буферу обмена: таймер, заведённый
    // сейчас, уже никто не очистит.
    if (!mounted.current) {
      return;
    }
    setCopied(true);
    if (copiedTimer.current) {
      clearTimeout(copiedTimer.current);
    }
    copiedTimer.current = setTimeout(() => setCopied(false), COPIED_MS);
  };

  const start = async () => {
    // Флаг — лишь удобство: если сохранить его не вышло, всё равно идём дальше.
    await markOnboardingDone();
    navigation.reset({ index: 0, routes: [{ name: 'ChatList' }] });
  };

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.title} accessibilityRole="header">
          Добро пожаловать в Hybrid Messenger
        </Text>
        <Text style={styles.body}>
          Это децентрализованный мессенджер. Ваши сообщения зашифрованы.
          Работает через интернет (XMTP) и по Bluetooth (Mesh).
        </Text>

        <Text style={styles.label}>Ваш адрес кошелька</Text>
        <View style={styles.addressBox}>
          <Text
            style={[styles.address, failed && styles.addressFailed]}
            selectable
            testID="onboarding-address"
          >
            {address ??
              (failed ? 'Не удалось получить адрес' : 'Создаём ключи…')}
          </Text>
        </View>
        <PressableScale
          style={[styles.outline, !address && styles.disabled]}
          onPress={copyAddress}
          disabled={!address}
          accessibilityRole="button"
          accessibilityLabel="Скопировать адрес"
          testID="onboarding-copy"
        >
          <Text style={styles.outlineText}>
            {copied ? 'Скопировано' : 'Скопировать'}
          </Text>
        </PressableScale>
        <Text style={styles.hint}>
          Поделитесь адресом, чтобы с вами могли начать чат. Seed-фраза для
          восстановления доступа — в профиле.
        </Text>
      </ScrollView>
      <View style={styles.footer}>
        <PressableScale
          style={styles.button}
          onPress={start}
          accessibilityRole="button"
          testID="onboarding-start"
        >
          <Text style={styles.buttonText}>Начать работу</Text>
        </PressableScale>
      </View>
    </SafeAreaView>
  );
}

const createStyles = (c: Palette) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    content: { padding: 24, paddingTop: 48 },
    title: { fontSize: 28, fontWeight: '700', color: c.text },
    body: { fontSize: 17, lineHeight: 24, color: c.text, marginTop: 16 },
    label: {
      fontSize: 13,
      fontWeight: '600',
      color: c.textSecondary,
      marginTop: 32,
      marginBottom: 8,
    },
    addressBox: {
      backgroundColor: c.surfaceMuted,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 16,
      padding: 14,
    },
    address: {
      fontSize: 14,
      color: c.text,
      fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }),
    },
    addressFailed: { color: c.textSecondary, fontFamily: undefined },
    outline: {
      marginTop: 12,
      height: 48,
      borderRadius: 24,
      borderWidth: 1,
      borderColor: c.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    disabled: { opacity: 0.5 },
    outlineText: { color: c.primary, fontSize: 16, fontWeight: '600' },
    hint: {
      fontSize: 13,
      color: c.textSecondary,
      marginTop: 12,
      lineHeight: 18,
    },
    footer: { padding: 24 },
    button: {
      height: 52,
      borderRadius: 26,
      backgroundColor: c.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    buttonText: { color: c.onPrimary, fontSize: 17, fontWeight: '600' },
  });
