import React from 'react';
import { Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import BottomSheet from '../BottomSheet';
import Avatar from './Avatar';
import { groupSize, membersLabel } from './groupLabels';
import { useChatStore } from '../../store/useChatStore';
import { useThemedStyles } from '../../theme/useTheme';
import type { Palette } from '../../theme/colors';

type GroupMembersSheetProps = {
  visible: boolean;
  // Остальные участники (адреса с контрольной суммой); вы идёте первым как «Вы».
  participants: string[];
  onClose: () => void;
};

export default function GroupMembersSheet({
  visible,
  participants,
  onClose,
}: GroupMembersSheetProps) {
  const styles = useThemedStyles(createStyles);
  const contacts = useChatStore(state => state.contacts);
  return (
    <BottomSheet visible={visible} onClose={onClose} testID="group-members">
      <Text style={styles.title}>
        Участники · {membersLabel(groupSize(participants))}
      </Text>
      <ScrollView style={styles.list}>
        <View style={styles.row}>
          <Avatar name="Вы" size={36} />
          <Text style={styles.you}>Вы</Text>
        </View>
        {participants.map(address => {
          const label = contacts[address.toLowerCase()] ?? address;
          return (
            <View key={address} style={styles.row} testID={`member-${address}`}>
              <Avatar address={address} name={label} size={36} />
              <Text
                style={styles.address}
                numberOfLines={1}
                ellipsizeMode="middle"
                selectable
              >
                {label}
              </Text>
            </View>
          );
        })}
      </ScrollView>
    </BottomSheet>
  );
}

const createStyles = (c: Palette) =>
  StyleSheet.create({
    title: {
      fontSize: 17,
      fontWeight: '700',
      color: c.text,
      marginBottom: 8,
    },
    list: {
      maxHeight: 360,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 8,
    },
    you: {
      marginLeft: 12,
      fontSize: 16,
      fontWeight: '600',
      color: c.text,
    },
    address: {
      flex: 1,
      marginLeft: 12,
      fontSize: 13,
      color: c.text,
      fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }),
    },
  });
