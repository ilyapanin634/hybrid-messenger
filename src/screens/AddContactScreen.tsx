import React, { useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { getAddress, isAddress } from 'ethers';
import { useChatStore } from '../store/useChatStore';
import type { RootStackParamList } from '../navigation/types';
import { useTheme, useThemedStyles } from '../theme/useTheme';
import type { Palette } from '../theme/colors';
import PressableScale from '../components/PressableScale';

type AddContactScreenProps = NativeStackScreenProps<
  RootStackParamList,
  'AddContact'
>;

// Returns the EIP-55 checksummed address, or null if `input` isn't a valid
// Ethereum address. Purely local: nothing is looked up on the network.
export const normalizePeerAddress = (input: string): string | null => {
  const trimmed = input.trim();
  if (!isAddress(trimmed)) {
    return null;
  }
  return getAddress(trimmed);
};

const shortAddress = (address: string) =>
  `${address.slice(0, 6)}…${address.slice(-4)}`;

export default function AddContactScreen({
  navigation,
}: AddContactScreenProps) {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const createChat = useChatStore(state => state.createChat);
  const [address, setAddress] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // `saving` is state, so a second tap in the same frame still sees false and
  // would create the same contact twice. A ref changes synchronously.
  const submitting = useRef(false);

  const canSubmit = address.trim().length > 0 && !saving;

  const addContact = async () => {
    if (submitting.current) {
      return;
    }
    const peerAddress = normalizePeerAddress(address);
    if (!peerAddress) {
      setError(
        'Enter a valid wallet address (0x followed by 40 hex characters).',
      );
      return;
    }

    // Read the store now, not the render's `chats`: a chat may have been
    // created since (an incoming message from this address).
    const existing = useChatStore
      .getState()
      .chats.find(
        chat => chat.peerAddress?.toLowerCase() === peerAddress.toLowerCase(),
      );
    if (existing) {
      navigation.replace('Chat', { chatId: existing.id });
      return;
    }

    submitting.current = true;
    setSaving(true);
    setError(null);
    try {
      const chat = await createChat(
        name.trim() || shortAddress(peerAddress),
        peerAddress,
      );
      navigation.replace('Chat', { chatId: chat.id });
    } catch {
      setError('Could not save the contact. Please try again.');
      setSaving(false);
      submitting.current = false;
    }
  };

  return (
    <SafeAreaView style={styles.container} edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <PressableScale
          style={styles.backButton}
          onPress={() => navigation.goBack()}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel="Back to chats"
        >
          <Text style={styles.backButtonText}>‹ Back</Text>
        </PressableScale>
        <Text style={styles.headerTitle}>New contact</Text>
      </View>
      <KeyboardAvoidingView
        style={styles.form}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <Text style={styles.label}>Wallet address</Text>
        <TextInput
          style={[
            styles.input,
            styles.addressInput,
            error ? styles.inputError : null,
          ]}
          value={address}
          onChangeText={text => {
            setAddress(text);
            setError(null);
          }}
          placeholder="0x…"
          placeholderTextColor={colors.textSecondary}
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          autoFocus
          testID="address-input"
        />
        {error ? (
          <Text style={styles.errorText} testID="address-error">
            {error}
          </Text>
        ) : (
          <Text style={styles.hint}>
            Messages to this contact are sent over XMTP to this address.
          </Text>
        )}

        <Text style={styles.label}>Name (optional)</Text>
        <TextInput
          style={styles.input}
          value={name}
          onChangeText={setName}
          placeholder="Alice"
          placeholderTextColor={colors.textSecondary}
          returnKeyType="done"
          onSubmitEditing={canSubmit ? addContact : undefined}
          testID="name-input"
        />

        <PressableScale
          style={[styles.addButton, !canSubmit && styles.addButtonDisabled]}
          onPress={addContact}
          disabled={!canSubmit}
          accessibilityRole="button"
          testID="add-button"
        >
          <Text style={styles.addButtonText}>{saving ? 'Adding…' : 'Add'}</Text>
        </PressableScale>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const createStyles = (c: Palette) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: c.background,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: c.background,
      paddingHorizontal: 16,
      paddingTop: 16,
      paddingBottom: 8,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
    },
    backButton: {
      paddingVertical: 10,
      paddingRight: 12,
    },
    backButtonText: {
      fontSize: 16,
      fontWeight: '600',
      color: c.primary,
    },
    headerTitle: {
      flex: 1,
      fontSize: 24,
      fontWeight: '700',
      color: c.text,
    },
    form: {
      flex: 1,
      paddingHorizontal: 16,
      paddingTop: 16,
    },
    label: {
      fontSize: 14,
      fontWeight: '600',
      color: c.text,
      marginTop: 12,
      marginBottom: 6,
    },
    input: {
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
      borderRadius: 12,
      paddingHorizontal: 12,
      paddingVertical: 10,
      fontSize: 16,
      color: c.text,
    },
    addressInput: {
      fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }),
      fontSize: 14,
    },
    inputError: {
      borderColor: c.error,
    },
    hint: {
      fontSize: 12,
      color: c.textSecondary,
      marginTop: 6,
    },
    errorText: {
      fontSize: 12,
      color: c.error,
      marginTop: 6,
    },
    addButton: {
      backgroundColor: c.primary,
      borderRadius: 12,
      paddingVertical: 14,
      alignItems: 'center',
      marginTop: 24,
    },
    addButtonDisabled: {
      backgroundColor: c.primaryDisabled,
    },
    addButtonText: {
      color: c.onPrimary,
      fontSize: 16,
      fontWeight: '600',
    },
  });
