import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import PressableScale from '../PressableScale';
import { summarizeReactions, type Reactions } from '../../store/reactions';
import { useThemedStyles } from '../../theme/useTheme';
import type { Palette } from '../../theme/colors';

type ReactionPillsProps = {
  reactions?: Reactions;
  isMine: boolean;
  // Тап по чипу переключает вашу реакцию с этим эмодзи.
  onToggle?: (emoji: string) => void;
};

/**
 * Маленькие скруглённые чипы под пузырём: по одному на эмодзи, со счётчиком,
 * если его выбрали несколько человек. Ваша реакция подсвечена.
 */
export default function ReactionPills({
  reactions,
  isMine,
  onToggle,
}: ReactionPillsProps) {
  const styles = useThemedStyles(createStyles);
  const summary = summarizeReactions(reactions);
  if (summary.length === 0) {
    return null;
  }
  return (
    <View
      style={[styles.row, isMine ? styles.rowMine : null]}
      testID="reaction-pills"
    >
      {summary.map(({ emoji, count, mine }) => (
        <PressableScale
          key={emoji}
          style={[styles.pill, mine ? styles.pillMine : null]}
          onPress={() => onToggle?.(emoji)}
          accessibilityRole="button"
          accessibilityLabel={`Реакция ${emoji}, ${count}`}
          accessibilityState={{ selected: mine }}
          testID={`reaction-pill-${emoji}`}
        >
          <Text style={styles.emoji}>{emoji}</Text>
          {count > 1 ? (
            <Text style={[styles.count, mine ? styles.countMine : null]}>
              {count}
            </Text>
          ) : null}
        </PressableScale>
      ))}
    </View>
  );
}

const createStyles = (c: Palette) =>
  StyleSheet.create({
    row: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      // Чипы слегка заходят под край пузыря.
      marginTop: -6,
      marginHorizontal: 6,
    },
    rowMine: {
      justifyContent: 'flex-end',
    },
    pill: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: 26,
      paddingHorizontal: 7,
      marginRight: 4,
      marginTop: 2,
      borderRadius: 13,
      backgroundColor: c.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    pillMine: {
      backgroundColor: c.primarySoft,
      borderColor: c.primary,
    },
    emoji: {
      fontSize: 14,
    },
    count: {
      marginLeft: 3,
      fontSize: 12,
      fontWeight: '600',
      color: c.textSecondary,
    },
    countMine: {
      color: c.primary,
    },
  });
