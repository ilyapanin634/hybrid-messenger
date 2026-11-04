import React, { useMemo, useRef, useState } from 'react';
import {
  FlatList,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useChatStore, type Chat } from '../store/useChatStore';
import { SAVED_CHAT_ID } from '../store/savedMessages';
import type { RootStackParamList } from '../navigation/types';
import { createGroup, GroupCreateError } from '../MessengerGroups';
import { MAX_GROUP_NAME } from '../services/XMTPService';
import Avatar from '../components/chat/Avatar';
import { membersLabel } from '../components/chat/groupLabels';
import { useTheme, useThemedStyles } from '../theme/useTheme';
import type { Palette } from '../theme/colors';
import PressableScale from '../components/PressableScale';

type CreateGroupScreenProps = NativeStackScreenProps<
  RootStackParamList,
  'CreateGroup'
>;

/** Контакты, которых можно добавить в группу: личные чаты с адресом кошелька. */
export const groupCandidates = (chats: Chat[]): Chat[] => {
  const seen = new Set<string>();
  return chats.filter(chat => {
    if (chat.id === SAVED_CHAT_ID || chat.groupId || !chat.peerAddress) {
      return false;
    }
    const key = chat.peerAddress.toLowerCase();
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
};

export default function CreateGroupScreen({
  navigation,
}: CreateGroupScreenProps) {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  // Читаем один раз: списку контактов не нужно следить за каждым новым сообщением.
  const [contacts] = useState(() =>
    groupCandidates(useChatStore.getState().chats),
  );
  const [name, setName] = useState('');
  // Адреса выбранных контактов в нижнем регистре.
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Второй тап в том же кадре не должен создать вторую группу.
  const submitting = useRef(false);

  const chosen = useMemo(
    () =>
      contacts.filter(chat => selected.has(chat.peerAddress!.toLowerCase())),
    [contacts, selected],
  );
  const canSubmit = name.trim().length > 0 && chosen.length > 0 && !saving;

  const toggle = (address: string) => {
    const key = address.toLowerCase();
    setSelected(current => {
      const next = new Set(current);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
    setError(null);
  };

  const submit = async () => {
    if (submitting.current || !canSubmit) {
      return;
    }
    submitting.current = true;
    setSaving(true);
    setError(null);
    try {
      const chat = await createGroup(
        name,
        chosen.map(contact => contact.peerAddress!),
      );
      // Новая группа заменяет этот экран: «Назад» возвращает к списку.
      navigation.replace('Chat', { chatId: chat.id });
    } catch (failure) {
      // Показываем только свои тексты, никогда не сырую ошибку.
      setError(
        failure instanceof GroupCreateError
          ? failure.message
          : 'Не удалось создать группу.',
      );
      setSaving(false);
    } finally {
      submitting.current = false;
    }
  };

  const renderContact = ({ item }: { item: Chat }) => {
    const address = item.peerAddress!;
    const checked = selected.has(address.toLowerCase());
    return (
      <PressableScale
        style={styles.contact}
        pressedScale={0.98}
        pressedOpacity={0.85}
        onPress={() => toggle(address)}
        accessibilityRole="checkbox"
        accessibilityState={{ checked }}
        accessibilityLabel={item.name}
        testID={`contact-${item.id}`}
      >
        <Avatar address={address} name={item.name} size={40} />
        <View style={styles.contactText}>
          <Text style={styles.contactName} numberOfLines={1}>
            {item.name}
          </Text>
          <Text
            style={styles.contactAddress}
            numberOfLines={1}
            ellipsizeMode="middle"
          >
            {address}
          </Text>
        </View>
        <View
          style={[styles.checkbox, checked ? styles.checkboxChecked : null]}
          testID={`checkbox-${item.id}`}
        >
          {checked ? <Text style={styles.checkmark}>✓</Text> : null}
        </View>
      </PressableScale>
    );
  };

  return (
    <SafeAreaView style={styles.container} edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <PressableScale
          style={styles.backButton}
          onPress={() => navigation.goBack()}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel="Назад"
        >
          <Text style={styles.backButtonText}>‹ Back</Text>
        </PressableScale>
        <Text style={styles.headerTitle}>Новая группа</Text>
      </View>
      <KeyboardAvoidingView
        style={styles.body}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={styles.form}>
          <Text style={styles.label}>Название группы</Text>
          <TextInput
            style={styles.input}
            value={name}
            onChangeText={text => {
              setName(text);
              setError(null);
            }}
            placeholder="Например, «Поход»"
            placeholderTextColor={colors.textSecondary}
            maxLength={MAX_GROUP_NAME}
            returnKeyType="done"
            testID="group-name-input"
          />
          <Text style={styles.label}>
            Участники
            {chosen.length > 0 ? ` · выбрано ${chosen.length}` : ''}
          </Text>
        </View>
        <FlatList
          data={contacts}
          keyExtractor={item => item.id}
          renderItem={renderContact}
          extraData={selected}
          style={styles.list}
          keyboardShouldPersistTaps="handled"
          ListEmptyComponent={
            <Text style={styles.empty} testID="no-contacts">
              Нет контактов с адресом кошелька. Сначала добавьте контакт.
            </Text>
          }
          testID="contact-list"
        />
        <SafeAreaView edges={['bottom']} style={styles.footer}>
          {error ? (
            <Text style={styles.errorText} testID="group-error">
              {error}
            </Text>
          ) : (
            <Text style={styles.hint}>
              Группа создаётся в сети XMTP: нужен интернет, и все участники
              должны хотя бы раз заходить в XMTP.
            </Text>
          )}
          <PressableScale
            style={[styles.create, !canSubmit && styles.createDisabled]}
            onPress={submit}
            disabled={!canSubmit}
            accessibilityRole="button"
            testID="create-group-button"
          >
            <Text style={styles.createText}>
              {saving
                ? 'Создаю…'
                : chosen.length > 0
                ? `Создать · ${membersLabel(chosen.length + 1)}`
                : 'Создать группу'}
            </Text>
          </PressableScale>
        </SafeAreaView>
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
    body: {
      flex: 1,
    },
    form: {
      paddingHorizontal: 16,
      paddingTop: 8,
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
    list: {
      flex: 1,
    },
    contact: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 16,
      paddingVertical: 10,
    },
    contactText: {
      flex: 1,
      marginHorizontal: 12,
    },
    contactName: {
      fontSize: 16,
      fontWeight: '600',
      color: c.text,
    },
    contactAddress: {
      fontSize: 12,
      color: c.textSecondary,
      fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }),
      marginTop: 2,
    },
    checkbox: {
      width: 26,
      height: 26,
      borderRadius: 13,
      borderWidth: 2,
      borderColor: c.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    checkboxChecked: {
      backgroundColor: c.primary,
      borderColor: c.primary,
    },
    checkmark: {
      color: c.onPrimary,
      fontSize: 15,
      fontWeight: '700',
    },
    empty: {
      textAlign: 'center',
      color: c.textSecondary,
      marginTop: 32,
      paddingHorizontal: 24,
    },
    footer: {
      paddingHorizontal: 16,
      paddingTop: 8,
      paddingBottom: 12,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.border,
    },
    hint: {
      fontSize: 12,
      color: c.textSecondary,
    },
    errorText: {
      fontSize: 13,
      color: c.error,
    },
    create: {
      backgroundColor: c.primary,
      borderRadius: 12,
      paddingVertical: 14,
      alignItems: 'center',
      marginTop: 12,
    },
    createDisabled: {
      backgroundColor: c.primaryDisabled,
    },
    createText: {
      color: c.onPrimary,
      fontSize: 16,
      fontWeight: '600',
    },
  });
