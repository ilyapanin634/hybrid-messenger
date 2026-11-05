import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, Text, View } from 'react-native';
import PressableScale from '../PressableScale';
import RetentionSelector from './RetentionSelector';
import { createSettingsStyles } from './settingsStyles';
import {
  DatabaseService,
  type StorageUsage,
} from '../../services/DatabaseService';
import { formatFileSize } from '../../services/MediaService';
import {
  clearMediaCache,
  loadMediaRetentionDays,
  runMediaRetentionCleanup,
  saveMediaRetentionDays,
  type RetentionDays,
} from '../../services/RetentionService';
import { useTraffic } from '../../services/TrafficService';
import { stopPlayback } from '../../services/VoicePlayer';
import { useChatStore } from '../../store/useChatStore';
import { useTheme, useThemedStyles } from '../../theme/useTheme';
import type { Palette } from '../../theme/colors';

const KEPT_NOTE =
  'Избранное и неотправленные сообщения не затрагиваются, тексты остаются.';

const MEDIA_ROWS = [
  { kind: 'image', label: 'Фото' },
  { kind: 'video', label: 'Видео' },
  { kind: 'audio', label: 'Голосовые' },
  { kind: 'file', label: 'Файлы' },
] as const;

function SizeRow({
  label,
  value,
  testID,
}: {
  label: string;
  value: string;
  testID: string;
}) {
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.row} testID={testID}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue}>{value}</Text>
    </View>
  );
}

/** Раздел настроек «Данные и хранилище»: память, срок хранения медиа, трафик. */
export default function DataStorageSection() {
  const shared = useThemedStyles(createSettingsStyles);
  const { colors } = useTheme();
  // undefined — считаем, null — посчитать не удалось.
  const [usage, setUsage] = useState<StorageUsage | null | undefined>();
  const [retention, setRetention] = useState<RetentionDays | undefined>();
  const [cleaning, setCleaning] = useState(false);
  const sentBytes = useTraffic(state => state.sentBytes);
  const receivedBytes = useTraffic(state => state.receivedBytes);
  // Состояние обновится только в следующем кадре: двойное нажатие запустило
  // бы вторую очистку.
  const busy = useRef(false);
  const mounted = useRef(true);

  const refreshUsage = useCallback(async () => {
    try {
      const next = await DatabaseService.getStorageUsage();
      if (mounted.current) {
        setUsage(next);
      }
    } catch {
      if (mounted.current) {
        setUsage(null);
      }
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    refreshUsage();
    loadMediaRetentionDays().then(days => {
      if (mounted.current) {
        setRetention(days);
      }
    });
    return () => {
      mounted.current = false;
    };
  }, [refreshUsage]);

  // Голосовое останавливается заранее: его файл может оказаться среди
  // удалённых. Стор обновляется точечно, а не через hydrate(): иначе уже
  // прокрученные страницы чата выпали бы из памяти.
  const removeFiles = async (remove: () => Promise<string[]>) => {
    await stopPlayback();
    useChatStore.getState().forgetMediaFiles(await remove());
    await refreshUsage();
  };

  const runExclusive = async (work: () => Promise<void>, failure: string) => {
    if (busy.current) {
      return;
    }
    busy.current = true;
    setCleaning(true);
    try {
      await work();
    } catch {
      // Только общая фраза: в тексте ошибки может оказаться путь к файлу.
      Alert.alert('Не получилось', failure);
    } finally {
      busy.current = false;
      if (mounted.current) {
        setCleaning(false);
      }
    }
  };

  const applyRetention = (days: RetentionDays) =>
    runExclusive(async () => {
      await saveMediaRetentionDays(days);
      setRetention(days);
      if (days !== null) {
        await removeFiles(runMediaRetentionCleanup);
      }
    }, 'Не удалось сохранить срок или удалить старые файлы. Попробуйте ещё раз.');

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
      'Удаление медиа',
      `Файлы старше ${days} дней будут удалены с этого телефона сейчас и затем при каждом запуске. Вернуть их будет нельзя. ${KEPT_NOTE}`,
      [
        { text: 'Отмена', style: 'cancel' },
        {
          text: 'Включить',
          style: 'destructive',
          onPress: () => applyRetention(days),
        },
      ],
    );
  };

  const clearCache = () =>
    runExclusive(
      () => removeFiles(clearMediaCache),
      'Не удалось очистить кэш медиа. Попробуйте ещё раз.',
    );

  const confirmClear = () => {
    Alert.alert(
      'Очистить кэш медиа?',
      `Фото, видео, голосовые и файлы будут удалены с этого телефона. Вернуть их будет нельзя. ${KEPT_NOTE}`,
      [
        { text: 'Отмена', style: 'cancel' },
        { text: 'Очистить', style: 'destructive', onPress: clearCache },
      ],
    );
  };

  return (
    <>
      <Text style={shared.section}>Данные и хранилище</Text>

      <Text style={shared.label}>Память</Text>
      {usage === undefined ? (
        <ActivityIndicator color={colors.primary} testID="usage-loading" />
      ) : usage === null ? (
        <Text style={shared.hint}>Не удалось посчитать занятое место.</Text>
      ) : (
        <>
          {MEDIA_ROWS.map(({ kind, label }) => (
            <SizeRow
              key={kind}
              label={label}
              value={formatFileSize(usage.media[kind].bytes)}
              testID={`usage-${kind}`}
            />
          ))}
          <SizeRow
            label="База сообщений"
            value={formatFileSize(usage.databaseBytes)}
            testID="usage-database"
          />
        </>
      )}
      <PressableScale
        style={[shared.button, cleaning && shared.buttonDisabled]}
        onPress={confirmClear}
        disabled={cleaning}
        accessibilityRole="button"
        testID="clear-media-button"
      >
        {cleaning ? (
          <ActivityIndicator color={colors.onPrimary} />
        ) : (
          <Text style={shared.buttonText}>Очистить кэш медиа</Text>
        )}
      </PressableScale>
      <Text style={shared.hint}>{KEPT_NOTE}</Text>

      <Text style={shared.label}>Удалять медиа старше</Text>
      <RetentionSelector
        value={retention}
        disabled={cleaning}
        onChange={chooseRetention}
        testPrefix="media-retention"
      />
      <Text style={shared.hint} testID="media-retention-hint">
        {retention
          ? `Файлы старше ${retention} дней удаляются с этого телефона при каждом запуске. ${KEPT_NOTE}`
          : 'Файлы хранятся, пока вы не удалите их сами.'}
      </Text>

      <Text style={shared.label}>Трафик за эту сессию</Text>
      <SizeRow
        label="Отправлено"
        value={formatFileSize(sentBytes)}
        testID="traffic-sent"
      />
      <SizeRow
        label="Получено"
        value={formatFileSize(receivedBytes)}
        testID="traffic-received"
      />
      <Text style={shared.hint}>
        Примерно: тексты и файлы через интернет, с момента запуска приложения.
      </Text>
    </>
  );
}

const createStyles = (c: Palette) =>
  StyleSheet.create({
    row: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      paddingVertical: 6,
    },
    rowLabel: { fontSize: 15, color: c.text },
    rowValue: { fontSize: 15, color: c.textSecondary },
  });
