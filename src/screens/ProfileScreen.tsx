import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../navigation/types';
import {
  getSeedPhrase,
  getWalletAddress,
  signOut,
} from '../services/AccountService';
import { useIsOnline } from '../services/NetworkService';
import ThemeSelector from '../components/ThemeSelector';
import { useTheme, useThemedStyles } from '../theme/useTheme';
import type { Palette } from '../theme/colors';
import PressableScale from '../components/PressableScale';

type ProfileScreenProps = NativeStackScreenProps<RootStackParamList, 'Profile'>;

const COPIED_MS = 2000;

export default function ProfileScreen({ navigation }: ProfileScreenProps) {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const online = useIsOnline();
  const [address, setAddress] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [seedOpen, setSeedOpen] = useState(false);
  // null — скрыта, string — сама фраза, false — у этого кошелька фразы нет.
  const [seed, setSeed] = useState<string | false | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    getWalletAddress()
      .then(value => {
        if (!cancelled) {
          setAddress(value);
        }
      })
      .catch(() => console.warn('Could not load the wallet address'));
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

  // Увеличивается при каждом закрытии окна с seed-фразой. Чтение из keychain
  // асинхронное: если окно закрыли (или ушли с экрана) до ответа, фраза не должна
  // потом попасть в state и висеть в памяти скрытой.
  const seedRequest = useRef(0);

  const revealSeed = async () => {
    const request = seedRequest.current;
    try {
      const phrase = (await getSeedPhrase()) ?? false;
      if (mounted.current && request === seedRequest.current) {
        setSeed(phrase);
      }
    } catch {
      if (mounted.current) {
        Alert.alert('Ошибка', 'Не удалось прочитать seed-фразу');
      }
    }
  };

  const closeSeed = () => {
    // Убираем фразу из памяти сразу, как только окно закрылось.
    seedRequest.current += 1;
    setSeed(null);
    setSeedOpen(false);
  };

  const confirmSignOut = () => {
    Alert.alert(
      'Выйти?',
      'Ключи, все чаты, сообщения и файлы на этом устройстве будут удалены безвозвратно. Без seed-фразы доступ к этому адресу не восстановить.',
      [
        { text: 'Отмена', style: 'cancel' },
        {
          text: 'Выйти',
          style: 'destructive',
          onPress: async () => {
            setSigningOut(true);
            try {
              await signOut();
            } catch {
              Alert.alert('Ошибка', 'Выход не завершён до конца. Повторите.');
            } finally {
              setSigningOut(false);
            }
            navigation.reset({ index: 0, routes: [{ name: 'Onboarding' }] });
          },
        },
      ],
    );
  };

  return (
    <SafeAreaView style={styles.container} edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <PressableScale
          onPress={() => navigation.goBack()}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel="Назад"
          testID="profile-back"
        >
          <Text style={styles.back}>‹ Back</Text>
        </PressableScale>
        <Text style={styles.title}>Профиль</Text>
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.label}>Ваш адрес</Text>
        <Text style={styles.address} selectable testID="wallet-address">
          {address ?? '…'}
        </Text>
        <PressableScale
          style={[styles.button, !address && styles.buttonDisabled]}
          onPress={copyAddress}
          disabled={!address}
          accessibilityRole="button"
          testID="copy-address"
        >
          <Text style={styles.buttonText}>
            {copied ? 'Скопировано' : 'Скопировать'}
          </Text>
        </PressableScale>

        <Text style={styles.label}>Сеть</Text>
        <View style={styles.statusRow} testID="network-status">
          <View
            style={[
              styles.dot,
              {
                backgroundColor: online ? colors.success : colors.textSecondary,
              },
            ]}
          />
          <Text style={styles.statusText}>{online ? 'Онлайн' : 'Офлайн'}</Text>
        </View>
        <Text style={styles.hint}>
          {online
            ? 'Сообщения идут через XMTP.'
            : 'Сообщения идут по Bluetooth, неотправленные уйдут при появлении сети.'}
        </Text>

        <Text style={styles.label}>Оформление</Text>
        <ThemeSelector />

        <PressableScale
          style={styles.buttonOutline}
          onPress={() => navigation.navigate('Settings')}
          accessibilityRole="button"
          testID="open-settings"
        >
          <Text style={styles.buttonOutlineText}>
            Настройки: приватность и экспорт
          </Text>
        </PressableScale>

        <PressableScale
          style={styles.buttonOutline}
          onPress={() => setSeedOpen(true)}
          accessibilityRole="button"
          testID="show-seed"
        >
          <Text style={styles.buttonOutlineText}>Показать Seed-фразу</Text>
        </PressableScale>

        <PressableScale
          style={[styles.buttonDanger, signingOut && styles.buttonDisabled]}
          onPress={confirmSignOut}
          disabled={signingOut}
          accessibilityRole="button"
          testID="sign-out"
        >
          {signingOut ? (
            <ActivityIndicator color={colors.onPrimary} />
          ) : (
            <Text style={styles.buttonText}>Выйти</Text>
          )}
        </PressableScale>
      </ScrollView>

      <Modal
        visible={seedOpen}
        animationType="slide"
        transparent
        onRequestClose={closeSeed}
      >
        <View style={styles.backdrop}>
          <View style={styles.sheet} testID="seed-modal">
            <Text style={styles.sheetTitle}>Seed-фраза</Text>
            <Text style={styles.warning}>
              Эти 12 слов — полный доступ к вашему аккаунту. Запишите их на
              бумаге и никому не показывайте. Не делайте скриншот.
            </Text>

            {seed === null ? (
              <PressableScale
                style={styles.button}
                onPress={revealSeed}
                accessibilityRole="button"
                testID="reveal-seed"
              >
                <Text style={styles.buttonText}>Показать</Text>
              </PressableScale>
            ) : seed === false ? (
              <Text style={styles.hint} testID="seed-unavailable">
                У этого кошелька нет seed-фразы: он создан в старой версии
                приложения, где хранился только ключ.
              </Text>
            ) : (
              <View style={styles.words} testID="seed-words">
                {seed.split(' ').map((word, index) => (
                  <Text key={index} style={styles.word}>
                    {index + 1}. {word}
                  </Text>
                ))}
              </View>
            )}

            <PressableScale
              style={styles.buttonOutline}
              onPress={closeSeed}
              accessibilityRole="button"
              testID="close-seed"
            >
              <Text style={styles.buttonOutlineText}>Закрыть</Text>
            </PressableScale>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const createStyles = (c: Palette) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 16,
      paddingTop: 16,
      paddingBottom: 8,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
    },
    back: {
      fontSize: 16,
      fontWeight: '600',
      color: c.primary,
      marginRight: 16,
    },
    title: { fontSize: 24, fontWeight: '700', color: c.text },
    content: { padding: 16 },
    label: {
      fontSize: 13,
      fontWeight: '600',
      color: c.textSecondary,
      marginTop: 20,
      marginBottom: 6,
    },
    address: { fontSize: 14, color: c.text, fontFamily: 'monospace' },
    statusRow: { flexDirection: 'row', alignItems: 'center' },
    dot: { width: 10, height: 10, borderRadius: 5, marginRight: 8 },
    statusText: { fontSize: 16, fontWeight: '600', color: c.text },
    hint: { fontSize: 13, color: c.textSecondary, marginTop: 6 },
    button: {
      marginTop: 12,
      height: 48,
      borderRadius: 24,
      backgroundColor: c.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    buttonDisabled: { opacity: 0.5 },
    buttonText: { color: c.onPrimary, fontSize: 16, fontWeight: '600' },
    buttonOutline: {
      marginTop: 28,
      height: 48,
      borderRadius: 24,
      borderWidth: 1,
      borderColor: c.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    buttonOutlineText: { color: c.primary, fontSize: 16, fontWeight: '600' },
    buttonDanger: {
      marginTop: 12,
      height: 48,
      borderRadius: 24,
      backgroundColor: c.error,
      alignItems: 'center',
      justifyContent: 'center',
    },
    backdrop: {
      flex: 1,
      backgroundColor: c.overlay,
      justifyContent: 'flex-end',
    },
    sheet: {
      backgroundColor: c.surface,
      borderTopLeftRadius: 20,
      borderTopRightRadius: 20,
      padding: 20,
    },
    sheetTitle: { fontSize: 20, fontWeight: '700', color: c.text },
    warning: { fontSize: 14, color: c.error, marginTop: 8 },
    words: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 16 },
    word: {
      width: '50%',
      fontSize: 16,
      color: c.text,
      paddingVertical: 6,
      fontFamily: 'monospace',
    },
  });
