import React from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useThemedStyles } from '../theme/useTheme';
import type { Palette } from '../theme/colors';

type BottomSheetProps = {
  visible: boolean;
  onClose: () => void;
  children: React.ReactNode;
  testID?: string;
};

/**
 * Панель, которая выезжает снизу поверх затемнённого экрана; закрывается
 * тапом по затемнению или кнопкой «назад». Одинакова на iOS и Android: для
 * меню, которые не умеют нативные шторки (ряд эмодзи, больше трёх вариантов
 * на Android).
 */
export default function BottomSheet({
  visible,
  onClose,
  children,
  testID,
}: BottomSheetProps) {
  const styles = useThemedStyles(createStyles);
  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <View style={styles.root} testID={testID}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Закрыть"
          testID={testID ? `${testID}-backdrop` : undefined}
        />
        <SafeAreaView edges={['bottom', 'left', 'right']} style={styles.sheet}>
          <View style={styles.handle} />
          {children}
        </SafeAreaView>
      </View>
    </Modal>
  );
}

const createStyles = (c: Palette) =>
  StyleSheet.create({
    root: {
      flex: 1,
      justifyContent: 'flex-end',
      backgroundColor: c.overlay,
    },
    sheet: {
      backgroundColor: c.surface,
      borderTopLeftRadius: 20,
      borderTopRightRadius: 20,
      paddingHorizontal: 16,
      paddingBottom: 12,
    },
    handle: {
      alignSelf: 'center',
      width: 36,
      height: 4,
      borderRadius: 2,
      marginTop: 8,
      marginBottom: 12,
      backgroundColor: c.border,
    },
  });
