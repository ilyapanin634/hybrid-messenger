import React from 'react';
import {
  Pressable,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';

// The app's button: on press it shrinks slightly and fades, then springs back.
// The animation runs on the UI thread (Reanimated), so it stays smooth while
// JS is busy (sending, saving to SQLite).

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

export const PRESSED_SCALE = 0.95;
export const PRESSED_OPACITY = 0.7;
const SPRING = { damping: 18, stiffness: 320, mass: 0.6 };

export type PressableScaleProps = Omit<PressableProps, 'style'> & {
  style?: StyleProp<ViewStyle>;
  /** How far it shrinks while pressed (1 = not at all). */
  pressedScale?: number;
  /** Opacity while pressed. */
  pressedOpacity?: number;
};

export default function PressableScale({
  style,
  pressedScale = PRESSED_SCALE,
  pressedOpacity = PRESSED_OPACITY,
  onPressIn,
  onPressOut,
  disabled,
  children,
  ...rest
}: PressableScaleProps) {
  const pressed = useSharedValue(0);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: 1 - (1 - pressedOpacity) * pressed.value,
    transform: [{ scale: 1 - (1 - pressedScale) * pressed.value }],
  }));

  return (
    <AnimatedPressable
      {...rest}
      disabled={disabled}
      onPressIn={event => {
        pressed.value = withTiming(1, { duration: 90 });
        onPressIn?.(event);
      }}
      onPressOut={event => {
        pressed.value = withSpring(0, SPRING);
        onPressOut?.(event);
      }}
      style={[style, animatedStyle]}
    >
      {children}
    </AnimatedPressable>
  );
}
