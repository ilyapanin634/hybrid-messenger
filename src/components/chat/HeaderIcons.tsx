import React from 'react';
import { StyleSheet, View } from 'react-native';

// Icons drawn from Views, like MessageStatusIcon: no icon font is installed.

/** An eye; with `crossed` a slash goes through it. */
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

/** A bookmark ribbon with a notched bottom. */
export function BookmarkIcon({
  color,
  size = 24,
  notchColor,
}: {
  color: string;
  size?: number;
  // Background behind the icon; the notch is cut out with a square of it.
  notchColor: string;
}) {
  const width = size * 0.5;
  return (
    <View
      style={{ width, height: size * 0.7, backgroundColor: color }}
      testID="bookmark-icon"
    >
      <View
        // Sizes depend on the `size` prop.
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

/** A person: head and shoulders. */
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
