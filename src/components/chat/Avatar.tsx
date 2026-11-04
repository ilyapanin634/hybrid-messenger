import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../theme/useTheme';
import { avatarColor, avatarLetter } from './chatItems';

type AvatarProps = {
  address?: string;
  name: string;
  size?: number;
};

/** Круглый аватар, цвет считается из адреса кошелька прямо на устройстве. */
export default function Avatar({ address, name, size = 28 }: AvatarProps) {
  const { colors } = useTheme();
  return (
    <View
      style={[
        styles.avatar,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: avatarColor(address ?? name),
        },
      ]}
      testID="avatar"
    >
      <Text
        style={[
          styles.letter,
          { fontSize: size * 0.45, color: colors.onPrimary },
        ]}
      >
        {avatarLetter(address, name)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  avatar: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  letter: {
    fontWeight: '700',
  },
});
