import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useThemedStyles } from '../../theme/useTheme';
import type { Palette } from '../../theme/colors';

/** Centered day separator, e.g. "Today" or "October 12". */
export default function DateChip({ label }: { label: string }) {
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.row} accessibilityRole="header">
      <View style={styles.chip}>
        <Text style={styles.label}>{label}</Text>
      </View>
    </View>
  );
}

const createStyles = (c: Palette) =>
  StyleSheet.create({
    row: {
      alignItems: 'center',
      marginVertical: 12,
    },
    chip: {
      backgroundColor: c.primarySoft,
      borderRadius: 12,
      paddingHorizontal: 12,
      paddingVertical: 4,
    },
    label: {
      fontSize: 12,
      fontWeight: '600',
      color: c.primaryStrong,
    },
  });
