import React, { useMemo, useRef } from 'react';
import { Animated, PanResponder, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../theme/useTheme';
import PressableScale from '../PressableScale';

type SwipeableRowProps = {
  children: React.ReactNode;
  actionLabel: string;
  onAction: () => void;
  actionTestID?: string;
};

export const ACTION_WIDTH = 96;
// Если утянуть влево дальше этого, действие открывается; меньше — строка возвращается.
export const OPEN_THRESHOLD = 56;

/** Где остановится строка, когда палец отпущен после сдвига на `dx`. */
export const settleAfterSwipe = (dx: number): 'open' | 'closed' =>
  dx <= -OPEN_THRESHOLD ? 'open' : 'closed';

/**
 * Строка, которая сдвигается влево и открывает одно действие. Написана на
 * PanResponder, чтобы приложению не нужна была библиотека жестов (и её
 * нативная настройка).
 */
export default function SwipeableRow({
  children,
  actionLabel,
  onAction,
  actionTestID,
}: SwipeableRowProps) {
  const { colors } = useTheme();
  const offset = useRef(new Animated.Value(0)).current;
  const isOpen = useRef(false);

  const settle = (open: boolean) => {
    isOpen.current = open;
    Animated.spring(offset, {
      toValue: open ? -ACTION_WIDTH : 0,
      useNativeDriver: true,
      bounciness: 0,
    }).start();
  };

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        // Забираем только явно горизонтальные жесты: вертикальные прокручивают список.
        onMoveShouldSetPanResponder: (_event, { dx, dy }) =>
          Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.5,
        onPanResponderTerminationRequest: () => false,
        onPanResponderMove: (_event, { dx }) => {
          const base = isOpen.current ? -ACTION_WIDTH : 0;
          offset.setValue(Math.max(-ACTION_WIDTH, Math.min(0, base + dx)));
        },
        onPanResponderRelease: (_event, { dx }) => {
          const total = (isOpen.current ? -ACTION_WIDTH : 0) + dx;
          settle(settleAfterSwipe(total) === 'open');
        },
        onPanResponderTerminate: () => settle(isOpen.current),
      }),
    // `offset` и `settle` не меняются за всю жизнь строки.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <View style={styles.actionSlot}>
        <PressableScale
          style={[styles.action, { backgroundColor: colors.swipeAction }]}
          onPress={() => {
            settle(false);
            onAction();
          }}
          accessibilityRole="button"
          accessibilityLabel={actionLabel}
          testID={actionTestID}
        >
          <Text style={[styles.actionText, { color: colors.onPrimary }]}>
            {actionLabel}
          </Text>
        </PressableScale>
      </View>
      <Animated.View
        style={[
          styles.content,
          {
            backgroundColor: colors.background,
            transform: [{ translateX: offset }],
          },
        ]}
        {...panResponder.panHandlers}
      >
        {children}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {},
  content: {},
  actionSlot: {
    ...StyleSheet.absoluteFill,
    alignItems: 'flex-end',
  },
  action: {
    width: ACTION_WIDTH,
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionText: {
    fontSize: 14,
    fontWeight: '600',
  },
});
