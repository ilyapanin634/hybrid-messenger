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
  RETENTION_OPTIONS,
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

type SettingsScreenProps = NativeStackScreenProps<
  RootStackParamList,
  'Settings'
>;

export const EXPORT_WARNING =
  'Файл не зашифрован. Передавайте его только безопасным способом.';

const retentionKey = (days: RetentionDays) => (days === null ? 'never' : days);

/** «Приватность» (автоудаление) и экспорт истории в JSON. */
export default function SettingsScreen({ navigation }: SettingsScreenProps) {
  const styles = useThemedStyles(createStyles);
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
      `Сообщения старше ${days} дней будут удалены с этого телефона сейчас и затем при каждом запуске. Вернуть их будет нельзя.`,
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
        <Text style={styles.section}>Приватность</Text>
        <Text style={styles.label}>Автоудаление сообщений</Text>
        <View
          style={styles.track}
          accessibilityRole="radiogroup"
          testID="retention-selector"
        >
          {RETENTION_OPTIONS.map(option => {
            const selected = option.days === retention;
            return (
              <PressableScale
                key={retentionKey(option.days)}
                style={[styles.segment, selected && styles.segmentSelected]}
                onPress={() => chooseRetention(option.days)}
                disabled={retention === undefined || cleaning}
                accessibilityRole="radio"
                accessibilityState={{ checked: selected }}
                accessibilityLabel={option.label}
                testID={`retention-${retentionKey(option.days)}`}
              >
                <Text
                  style={[
                    styles.segmentText,
                    selected && styles.segmentTextSelected,
                  ]}
                  numberOfLines={1}
                >
                  {option.label}
                </Text>
              </PressableScale>
            );
          })}
        </View>
        <Text style={styles.hint} testID="retention-hint">
          {cleaning
            ? 'Удаляю старые сообщения…'
            : retention
            ? `Сообщения старше ${retention} дней удаляются с этого телефона при каждом запуске. У собеседников они остаются.`
            : 'Сообщения хранятся, пока вы не удалите их сами.'}
        </Text>

        <Text style={styles.section}>Резервная копия</Text>
        <PressableScale
          style={[styles.button, exporting && styles.buttonDisabled]}
          onPress={confirmExport}
          disabled={exporting}
          accessibilityRole="button"
          testID="export-button"
        >
          {exporting ? (
            <ActivityIndicator color={colors.onPrimary} />
          ) : (
            <Text style={styles.buttonText}>Экспортировать данные (JSON)</Text>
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
    section: {
      fontSize: 18,
      fontWeight: '700',
      color: c.text,
      marginTop: 16,
    },
    label: {
      fontSize: 13,
      fontWeight: '600',
      color: c.textSecondary,
      marginTop: 12,
      marginBottom: 6,
    },
    track: {
      flexDirection: 'row',
      padding: 4,
      borderRadius: 14,
      backgroundColor: c.primarySoft,
    },
    segment: {
      flex: 1,
      height: 40,
      borderRadius: 10,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 4,
    },
    segmentSelected: { backgroundColor: c.primary },
    segmentText: { fontSize: 14, fontWeight: '600', color: c.textSecondary },
    segmentTextSelected: { color: c.onPrimary },
    hint: { fontSize: 13, color: c.textSecondary, marginTop: 8 },
    button: {
      marginTop: 12,
      height: 48,
      borderRadius: 24,
      backgroundColor: c.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    buttonDisabled: { backgroundColor: c.primaryDisabled },
    buttonText: { color: c.onPrimary, fontSize: 16, fontWeight: '600' },
    warning: {
      fontSize: 13,
      color: c.error,
      marginTop: 8,
    },
  });
