import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { MessageStatus } from '../../store/useChatStore';
import { useThemedStyles } from '../../theme/useTheme';
import type { Palette } from '../../theme/colors';

// Минимальные отметки доставки из обычных View, чтобы на любом устройстве
// выглядели одинаково и не требовали библиотеки иконок или шрифта:
// pending = часы, sent = одна точка, read = две точки, failed = красный "!".

export const STATUS_DESCRIPTIONS: Record<MessageStatus, string> = {
  pending: 'Sending',
  sent: 'Sent',
  mesh: 'Sent via Bluetooth',
  searching: 'Отправлено в эфир (поиск пути)',
  failed: 'Not sent',
  read: 'Read',
};

const Dot = () => {
  const styles = useThemedStyles(createStyles);
  return <View style={styles.dot} testID="status-dot" />;
};

const Clock = () => {
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.clock}>
      <View style={[styles.hand, styles.hourHand]} />
      <View style={[styles.hand, styles.minuteHand]} />
    </View>
  );
};

export default function MessageStatusIcon({
  status,
}: {
  status: MessageStatus;
}) {
  const styles = useThemedStyles(createStyles);
  return (
    <View
      style={styles.container}
      accessible
      accessibilityLabel={STATUS_DESCRIPTIONS[status]}
      testID={`status-${status}`}
    >
      {status === 'pending' || status === 'searching' ? <Clock /> : null}
      {status === 'searching' ? (
        <Text style={[styles.via, styles.searching]}>
          {STATUS_DESCRIPTIONS.searching}
        </Text>
      ) : null}
      {status === 'sent' || status === 'mesh' ? <Dot /> : null}
      {status === 'read' ? (
        <>
          <Dot />
          <View style={styles.dotGap} />
          <Dot />
        </>
      ) : null}
      {status === 'mesh' ? <Text style={styles.via}>Bluetooth</Text> : null}
      {status === 'failed' ? (
        <View style={styles.failed}>
          <Text style={styles.failedMark}>!</Text>
        </View>
      ) : null}
    </View>
  );
}

const DOT_SIZE = 5;
const CLOCK_SIZE = 12;
const CLOCK_BORDER = 1.2;
const HAND = 1.2;
// Центр внутренней области часов (внутри рамки).
const CENTER = (CLOCK_SIZE - 2 * CLOCK_BORDER) / 2;

const createStyles = (c: Palette) =>
  StyleSheet.create({
    container: {
      flexDirection: 'row',
      alignItems: 'center',
      marginLeft: 4,
    },
    clock: {
      width: CLOCK_SIZE,
      height: CLOCK_SIZE,
      borderRadius: CLOCK_SIZE / 2,
      borderWidth: CLOCK_BORDER,
      borderColor: c.textSecondary,
    },
    hand: {
      position: 'absolute',
      backgroundColor: c.textSecondary,
      borderRadius: HAND / 2,
    },
    // Длинная подпись не должна выталкивать время за край пузыря.
    searching: {
      flexShrink: 1,
    },
    // Стрелка на 12.
    hourHand: {
      width: HAND,
      height: CENTER - 1,
      left: CENTER - HAND / 2,
      top: 1,
    },
    // Стрелка на 3.
    minuteHand: {
      height: HAND,
      width: CENTER - 1,
      top: CENTER - HAND / 2,
      left: CENTER,
    },
    // Маленький и мягкий, чтобы не спорить с текстом сообщения.
    dot: {
      width: DOT_SIZE,
      height: DOT_SIZE,
      borderRadius: DOT_SIZE / 2,
      backgroundColor: c.primary,
      opacity: 0.85,
    },
    dotGap: {
      width: 2,
    },
    via: {
      fontSize: 10,
      color: c.textSecondary,
      marginLeft: 3,
    },
    failed: {
      width: 14,
      height: 14,
      borderRadius: 7,
      backgroundColor: c.error,
      alignItems: 'center',
      justifyContent: 'center',
    },
    failedMark: {
      color: c.onPrimary,
      fontSize: 10,
      fontWeight: '800',
      lineHeight: 12,
    },
  });
