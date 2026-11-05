import { StyleSheet } from 'react-native';
import type { Palette } from '../../theme/colors';

// Общий вид разделов экрана настроек.
export const createSettingsStyles = (c: Palette) =>
  StyleSheet.create({
    section: {
      fontSize: 18,
      fontWeight: '700',
      color: c.text,
      marginTop: 16,
    },
    label: {
      fontSize: 13,
      fontWeight: '600',
      color: c.textSecondary,
      marginTop: 12,
      marginBottom: 6,
    },
    hint: { fontSize: 13, color: c.textSecondary, marginTop: 8 },
    button: {
      marginTop: 12,
      height: 48,
      borderRadius: 24,
      backgroundColor: c.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    buttonDisabled: { backgroundColor: c.primaryDisabled },
    buttonText: { color: c.onPrimary, fontSize: 16, fontWeight: '600' },
  });
