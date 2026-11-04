import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { Palette, ThemeMode } from '../theme/colors';
import { useTheme, useThemedStyles } from '../theme/useTheme';
import PressableScale from './PressableScale';

export const THEME_OPTIONS: ReadonlyArray<{ mode: ThemeMode; label: string }> =
  [
    { mode: 'system', label: 'Как в системе' },
    { mode: 'light', label: 'Светлая' },
    { mode: 'dark', label: 'Тёмная' },
  ];

/** Сегментный переключатель: как в системе, или принудительно Light / Dark. */
export default function ThemeSelector() {
  const styles = useThemedStyles(createStyles);
  const { mode, setMode } = useTheme();

  return (
    <View
      style={styles.track}
      accessibilityRole="radiogroup"
      testID="theme-selector"
    >
      {THEME_OPTIONS.map(option => {
        const selected = option.mode === mode;
        return (
          <PressableScale
            key={option.mode}
            style={[styles.segment, selected && styles.segmentSelected]}
            onPress={() => {
              setMode(option.mode);
            }}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected }}
            accessibilityLabel={option.label}
            testID={`theme-${option.mode}`}
          >
            <Text
              style={[styles.label, selected && styles.labelSelected]}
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
    segmentSelected: {
      backgroundColor: c.primary,
    },
    label: {
      fontSize: 14,
      fontWeight: '600',
      color: c.textSecondary,
    },
    labelSelected: {
      color: c.onPrimary,
    },
  });
