import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import PressableScale from '../PressableScale';
import {
  RETENTION_OPTIONS,
  type RetentionDays,
} from '../../services/RetentionService';
import { useThemedStyles } from '../../theme/useTheme';
import type { Palette } from '../../theme/colors';

type RetentionSelectorProps = {
  // undefined, пока сохранённое значение не прочитано.
  value: RetentionDays | undefined;
  disabled: boolean;
  onChange: (days: RetentionDays) => void;
  testPrefix: string;
};

const keyOf = (days: RetentionDays) => (days === null ? 'never' : days);

/** Сегментный переключатель «7 дней / 30 дней / Никогда». */
export default function RetentionSelector({
  value,
  disabled,
  onChange,
  testPrefix,
}: RetentionSelectorProps) {
  const styles = useThemedStyles(createStyles);
  return (
    <View
      style={styles.track}
      accessibilityRole="radiogroup"
      testID={`${testPrefix}-selector`}
    >
      {RETENTION_OPTIONS.map(option => {
        const selected = option.days === value;
        return (
          <PressableScale
            key={keyOf(option.days)}
            style={[styles.segment, selected && styles.segmentSelected]}
            onPress={() => onChange(option.days)}
            disabled={value === undefined || disabled}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected }}
            accessibilityLabel={option.label}
            testID={`${testPrefix}-${keyOf(option.days)}`}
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
  );
}

const createStyles = (c: Palette) =>
  StyleSheet.create({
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
  });
