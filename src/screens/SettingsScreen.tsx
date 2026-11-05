import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../navigation/types';
import {
  loadRetentionDays,
  runRetentionCleanup,
  saveRetentionDays,
  type RetentionDays,
} from '../services/RetentionService';
import { exportHistory } from '../services/ExportService';
import { useChatStore } from '../store/useChatStore';
import { useTheme, useThemedStyles } from '../theme/useTheme';
import type { Palette } from '../theme/colors';
import PressableScale from '../components/PressableScale';
import DataStorageSection from '../components/settings/DataStorageSection';
import RetentionSelector from '../components/settings/RetentionSelector';
import { createSettingsStyles } from '../components/settings/settingsStyles';

type SettingsScreenProps = NativeStackScreenProps<
  RootStackParamList,
  'Settings'
>;

export const EXPORT_WARNING =
  'Файл не зашифрован. Передавайте его только безопасным способом.';

/** «Приватность» (автоудаление), данные и хранилище, экспорт истории в JSON. */
export default function SettingsScreen({ navigation }: SettingsScreenProps) {
  const styles = useThemedStyles(createStyles);
  const shared = useThemedStyles(createSettingsStyles);
  const { colors } = useTheme();
  // undefined, пока сохранённое значение не прочитано.
  const [retention, setRetention] = useState<RetentionDays | undefined>();
  const [cleaning, setCleaning] = useState(false);
  const [exporting, setExporting] = useState(false);
  // Состояние меняется только в следующем кадре, а повторное нажатие в том
  // же кадре запустило бы второй экспорт или вторую очистку.
  const busy = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    loadRetentionDays().then(days => {
      if (mounted.current) {
        setRetention(days);
      }
    });
    return () => {
      mounted.current = false;
    };
  }, []);

  // Сохраняет срок и сразу чистит базу, затем перечитывает чаты в стор,
  // чтобы удалённые сообщения пропали и с экрана.
  const applyRetention = async (days: RetentionDays) => {
    if (busy.current) {
      return;
    }
    busy.current = true;
    setCleaning(true);
    try {
      await saveRetentionDays(days);
      setRetention(days);
      if (days !== null) {
        await runRetentionCleanup();
        await useChatStore.getState().hydrate();
      }
    } catch {
      Alert.alert(
        'Настройка не применена',
        'Не удалось сохранить срок или удалить старые сообщения. Попробуйте ещё раз.',
      );
    } finally {
      busy.current = false;
      if (mounted.current) {
        setCleaning(false);
      }
    }
  };

  const chooseRetention = (days: RetentionDays) => {
    if (days === retention || busy.current) {
      return;
    }
    if (days === null) {
      applyRetention(null);
      return;
    }
    // Удаление необратимо — спрашиваем, прежде чем стереть уже имеющееся.
    Alert.alert(
      'Автоудаление сообщений',
      `Сообщения старше ${days} дней будут удалены с этого телефона сейчас и затем при каждом запуске. Вернуть их будет нельзя. Избранное не затрагивается.`,
      [
        { text: 'Отмена', style: 'cancel' },
        {
          text: 'Включить',
          style: 'destructive',
          onPress: () => {
            applyRetention(days);
          },
        },
      ],
    );
  };

  const runExport = async () => {
    if (busy.current) {
      return;
    }
    busy.current = true;
    setExporting(true);
    try {
      await exportHistory();
    } catch {
      // Только общая фраза: в тексте ошибки может оказаться путь к файлу.
      Alert.alert('Экспорт не удался', 'Не удалось подготовить файл.');
    } finally {
      busy.current = false;
      if (mounted.current) {
        setExporting(false);
      }
    }
  };

  const confirmExport = () => {
    Alert.alert('Экспорт истории', EXPORT_WARNING, [
      { text: 'Отмена', style: 'cancel' },
      {
        text: 'Экспортировать',
        onPress: () => {
          runExport();
        },
      },
    ]);
  };

  return (
    <SafeAreaView style={styles.container} edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <PressableScale
          onPress={() => navigation.goBack()}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel="Назад"
          testID="settings-back"
        >
          <Text style={styles.back}>‹ Back</Text>
        </PressableScale>
        <Text style={styles.title}>Настройки</Text>
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        <Text style={shared.section}>Приватность</Text>
        <Text style={shared.label}>Автоудаление сообщений</Text>
        <RetentionSelector
          value={retention}
          disabled={cleaning}
          onChange={chooseRetention}
          testPrefix="retention"
        />
        <Text style={shared.hint} testID="retention-hint">
          {cleaning
            ? 'Удаляю старые сообщения…'
            : retention
            ? `Сообщения старше ${retention} дней удаляются с этого телефона при каждом запуске. У собеседников они остаются, Избранное не удаляется.`
            : 'Сообщения хранятся, пока вы не удалите их сами.'}
        </Text>

        <DataStorageSection />

        <Text style={shared.section}>Резервная копия</Text>
        <PressableScale
          style={[shared.button, exporting && shared.buttonDisabled]}
          onPress={confirmExport}
          disabled={exporting}
          accessibilityRole="button"
          testID="export-button"
        >
          {exporting ? (
            <ActivityIndicator color={colors.onPrimary} />
          ) : (
            <Text style={shared.buttonText}>Экспортировать данные (JSON)</Text>
          )}
        </PressableScale>
        <Text style={styles.warning} testID="export-warning">
          {EXPORT_WARNING} В файле вся переписка с этого телефона (без вложений
          и без ключей).
        </Text>
      </ScrollView>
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
    warning: {
      fontSize: 13,
      color: c.error,
      marginTop: 8,
    },
  });
