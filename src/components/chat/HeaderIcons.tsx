import React from 'react';
import { StyleSheet, View } from 'react-native';

// Иконки собраны из View, как в MessageStatusIcon: шрифта с иконками в проекте нет.

/** Глаз; с `crossed` его перечёркивает косая черта. */
export function EyeIcon({
  color,
  crossed = false,
}: {
  color: string;
  crossed?: boolean;
}) {
  return (
    <View style={eye.box} testID={crossed ? 'eye-crossed' : 'eye-open'}>
      <View style={[eye.outline, { borderColor: color }]}>
        <View style={[eye.pupil, { backgroundColor: color }]} />
      </View>
      {crossed ? (
        <View style={[eye.slash, { backgroundColor: color }]} />
      ) : null}
    </View>
  );
}

const eye = StyleSheet.create({
  box: {
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  outline: {
    width: 22,
    height: 13,
    borderWidth: 2,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pupil: { width: 6, height: 6, borderRadius: 3 },
  slash: {
    position: 'absolute',
    width: 2.5,
    height: 26,
    borderRadius: 1,
    transform: [{ rotate: '45deg' }],
  },
});

export function BookmarkIcon({
  color,
  size = 24,
  notchColor,
}: {
  color: string;
  size?: number;
  // Фон под иконкой: вырез внизу закладки — это квадрат такого цвета.
  notchColor: string;
}) {
  const width = size * 0.5;
  return (
    <View
      style={{ width, height: size * 0.7, backgroundColor: color }}
      testID="bookmark-icon"
    >
      <View
        // Размеры зависят от пропа `size`.
        // eslint-disable-next-line react-native/no-inline-styles
        style={{
          position: 'absolute',
          bottom: -width * 0.36,
          left: width * 0.14,
          width: width * 0.72,
          height: width * 0.72,
          backgroundColor: notchColor,
          transform: [{ rotate: '45deg' }],
        }}
      />
    </View>
  );
}

export function ProfileIcon({ color }: { color: string }) {
  return (
    <View style={person.box} testID="profile-icon">
      <View style={[person.head, { backgroundColor: color }]} />
      <View style={[person.shoulders, { backgroundColor: color }]} />
    </View>
  );
}

const person = StyleSheet.create({
  box: { width: 24, height: 24, alignItems: 'center' },
  head: { width: 10, height: 10, borderRadius: 5, marginTop: 1 },
  shoulders: {
    width: 20,
    height: 9,
    marginTop: 2,
    borderTopLeftRadius: 10,
    borderTopRightRadius: 10,
  },
});

/** Два человека, один за другим: групповой чат. */
export function GroupIcon({
  color,
  size = 24,
}: {
  color: string;
  size?: number;
}) {
  const scale = size / 24;
  return (
    <View
      style={[group.box, { width: size, height: size }]}
      testID="group-icon"
    >
      {/* Второй человек сзади, поменьше и правее. */}
      <View style={[group.back, { transform: [{ scale }] }]}>
        <View style={[person.head, { backgroundColor: color }]} />
        <View style={[person.shoulders, { backgroundColor: color }]} />
      </View>
      <View style={[group.front, { transform: [{ scale }] }]}>
        <View style={[person.head, { backgroundColor: color }]} />
        <View style={[person.shoulders, { backgroundColor: color }]} />
      </View>
    </View>
  );
}

const group = StyleSheet.create({
  box: { alignItems: 'center', justifyContent: 'center' },
  back: {
    position: 'absolute',
    top: 0,
    left: 6,
    width: 24,
    alignItems: 'center',
    opacity: 0.6,
  },
  front: {
    position: 'absolute',
    top: 3,
    left: -3,
    width: 24,
    alignItems: 'center',
  },
});

export function PinIcon({
  color,
  dotColor,
}: {
  color: string;
  dotColor: string;
}) {
  return (
    <View style={pin.box} testID="pin-icon">
      <View style={[pin.drop, { backgroundColor: color }]}>
        <View style={[pin.dot, { backgroundColor: dotColor }]} />
      </View>
    </View>
  );
}

const pin = StyleSheet.create({
  box: { width: 28, height: 32, alignItems: 'center' },
  // Квадрат с тремя скруглёнными углами, повёрнутый на 45°: капля острием вниз.
  drop: {
    width: 22,
    height: 22,
    marginTop: 2,
    borderTopLeftRadius: 11,
    borderTopRightRadius: 11,
    borderBottomLeftRadius: 11,
    transform: [{ rotate: '45deg' }],
    alignItems: 'center',
    justifyContent: 'center',
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
});

/** Лупа: кольцо и ручка под 45°. */
export function SearchIcon({ color }: { color: string }) {
  return (
    <View style={search.box} testID="search-icon">
      <View style={[search.ring, { borderColor: color }]} />
      <View style={[search.handle, { backgroundColor: color }]} />
    </View>
  );
}

const search = StyleSheet.create({
  box: { width: 18, height: 18 },
  ring: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: 13,
    height: 13,
    borderRadius: 6.5,
    borderWidth: 2,
  },
  handle: {
    position: 'absolute',
    top: 13,
    left: 10.5,
    width: 7,
    height: 2,
    borderRadius: 1,
    transform: [{ rotate: '45deg' }],
  },
});
