import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import BottomSheet from '../BottomSheet';
import PressableScale from '../PressableScale';
import { REACTION_EMOJIS } from '../../store/reactions';
import { useThemedStyles } from '../../theme/useTheme';
import type { Palette } from '../../theme/colors';

export type SheetAction = {
  key: string;
  label: string;
  destructive?: boolean;
  onPress: () => void;
};

type MessageActionsSheetProps = {
  visible: boolean;
  // Ваша текущая реакция на сообщение, подсвечивается в ряду.
  myReaction?: string;
  onReact?: (emoji: string) => void;
  actions: SheetAction[];
  onClose: () => void;
};

/**
 * Меню сообщения по долгому нажатию: ряд реакций (❤️ 👍 🔥 😂 😮) над
 * действиями (Удалить). Любой выбор сначала закрывает шторку.
 */
export default function MessageActionsSheet({
  visible,
  myReaction,
  onReact,
  actions,
  onClose,
}: MessageActionsSheetProps) {
  const styles = useThemedStyles(createStyles);
  return (
    <BottomSheet visible={visible} onClose={onClose} testID="message-actions">
      {onReact ? (
        <View style={styles.reactions} testID="reaction-row">
          {REACTION_EMOJIS.map(emoji => (
            <PressableScale
              key={emoji}
              style={[
                styles.reaction,
                myReaction === emoji ? styles.reactionChosen : null,
              ]}
              onPress={() => {
                onClose();
                onReact(emoji);
              }}
              accessibilityRole="button"
              accessibilityLabel={`Реакция ${emoji}`}
              accessibilityState={{ selected: myReaction === emoji }}
              testID={`react-${emoji}`}
            >
              <Text style={styles.reactionText}>{emoji}</Text>
            </PressableScale>
          ))}
        </View>
      ) : null}
      {actions.map(action => (
        <PressableScale
          key={action.key}
          style={styles.action}
          onPress={() => {
            onClose();
            action.onPress();
          }}
          accessibilityRole="button"
          testID={`action-${action.key}`}
        >
          <Text
            style={[
              styles.actionText,
              action.destructive ? styles.actionDestructive : null,
            ]}
          >
            {action.label}
          </Text>
        </PressableScale>
      ))}
      <PressableScale
        style={styles.action}
        onPress={onClose}
        accessibilityRole="button"
        testID="action-cancel"
      >
        <Text style={[styles.actionText, styles.cancelText]}>Отмена</Text>
      </PressableScale>
    </BottomSheet>
  );
}

const createStyles = (c: Palette) =>
  StyleSheet.create({
    reactions: {
      flexDirection: 'row',
      justifyContent: 'space-around',
      paddingVertical: 8,
      marginBottom: 8,
      borderRadius: 28,
      backgroundColor: c.surfaceMuted,
    },
    reaction: {
      width: 48,
      height: 48,
      borderRadius: 24,
      alignItems: 'center',
      justifyContent: 'center',
    },
    reactionChosen: {
      backgroundColor: c.primarySoft,
    },
    reactionText: {
      fontSize: 28,
    },
    action: {
      minHeight: 48,
      justifyContent: 'center',
      paddingHorizontal: 8,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.border,
    },
    actionText: {
      fontSize: 17,
      color: c.primary,
      textAlign: 'center',
    },
    actionDestructive: {
      color: c.error,
    },
    cancelText: {
      fontWeight: '600',
      color: c.text,
    },
  });
