import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { getAddress, isAddress } from 'ethers';
import {
  EnsResolveError,
  isEnsName,
  resolveEnsName,
} from '../services/EnsService';
import { shortAddress } from '../store/shortAddress';
import { useChatStore } from '../store/useChatStore';
import type { RootStackParamList } from '../navigation/types';
import { useTheme, useThemedStyles } from '../theme/useTheme';
import type { Palette } from '../theme/colors';
import ContactList, { MAX_NICKNAME } from '../components/ContactList';
import PressableScale from '../components/PressableScale';

type AddContactScreenProps = NativeStackScreenProps<
  RootStackParamList,
  'AddContact'
>;

// Возвращает адрес с контрольной суммой EIP-55 или null, если `input` не
// валидный Ethereum-адрес. Только локально: в сеть ничего не уходит.
export const normalizePeerAddress = (input: string): string | null => {
  const trimmed = input.trim();
  if (!isAddress(trimmed)) {
    return null;
  }
  return getAddress(trimmed);
};

// Зазор над строкой контакта, к которой прокручиваем.
const REVEAL_MARGIN = 16;

type Recipient = { address: string; ensName?: string };

/** Ошибка ввода: её текст показывается пользователю как есть. */
class InvalidAddressError extends Error {}

const toRecipient = async (input: string): Promise<Recipient> => {
  if (isEnsName(input)) {
    const { name, address } = await resolveEnsName(input);
    return { address, ensName: name };
  }
  const address = normalizePeerAddress(input);
  if (!address) {
    throw new InvalidAddressError(
      'Введите адрес кошелька (0x и 40 hex-символов) или имя .eth.',
    );
  }
  return { address };
};

// Публичный узел может ответить чем угодно, а сообщения пойдут на этот адрес,
// поэтому человек видит его целиком до сохранения. onDismiss срабатывает только
// на Android (касание мимо окна); на iOS окно закрывается лишь кнопками.
const confirmEnsAddress = (name: string, address: string): Promise<boolean> =>
  new Promise(resolve => {
    Alert.alert(
      `Добавить ${name}?`,
      `Этому имени соответствует адрес:\n${address}`,
      [
        { text: 'Отмена', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Добавить', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });

// Ник (или имя ENS, если своего нет) записывается в адресную книгу первым:
// createChat и переименование уже открытого чата берут его оттуда.
const saveRecipient = async (
  { address, ensName }: Recipient,
  typedName: string,
): Promise<string> => {
  // Имя ENS — только запасной вариант: человек просил открыть чат, а не
  // переименовать контакт, которого он уже назвал сам.
  const known = useChatStore.getState().contacts[address.toLowerCase()];
  const nickname = typedName.trim() || (known ? undefined : ensName);
  if (nickname) {
    await useChatStore.getState().saveContact(address, nickname);
  }
  // Читаем стор сейчас, а не `chats` из рендера: чат мог появиться с тех пор
  // (входящее сообщение с этого адреса).
  const store = useChatStore.getState();
  const existing = store.chats.find(
    chat => chat.peerAddress?.toLowerCase() === address.toLowerCase(),
  );
  if (existing) {
    return existing.id;
  }
  const chat = await store.createChat(
    nickname ?? shortAddress(address),
    address,
  );
  return chat.id;
};

export default function AddContactScreen({
  navigation,
}: AddContactScreenProps) {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const [address, setAddress] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // `saving` — это state, поэтому второй тап в том же кадре всё ещё видит false
  // и создал бы тот же контакт дважды. Ref меняется синхронно.
  const submitting = useRef(false);
  // Поиск ENS идёт секунды: если человек ушёл с экрана, не показываем ему
  // подтверждение и не открываем чат поверх того экрана, где он теперь.
  const left = useRef(false);
  useEffect(
    () => () => {
      left.current = true;
    },
    [],
  );

  // KeyboardAvoidingView только сжимает ScrollView, но не прокручивает его:
  // строка внизу осталась бы за новым краем экрана. Поэтому помним цель и
  // прокручиваем дважды: сразу (клавиатура могла быть уже открыта) и когда
  // ScrollView изменил размер (она только что открылась). Прокрутка следует за
  // onLayout, поэтому задержки и таймеры не нужны, а поведение на Android и
  // iOS одинаково. Если контент короче, scrollTo упирается в конец: это верно.
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const revealY = useRef<number | null>(null);
  const reveal = () => {
    if (revealY.current !== null) {
      scroll.current?.scrollTo({
        y: Math.max(0, revealY.current - REVEAL_MARGIN),
      });
    }
  };
  const onEditingRow = (contentY: number | null) => {
    revealY.current = contentY;
    reveal();
  };

  const canSubmit = address.trim().length > 0 && !saving;

  const unlock = () => {
    setSaving(false);
    submitting.current = false;
  };

  const addContact = async () => {
    if (submitting.current) {
      return;
    }
    submitting.current = true;
    setSaving(true);
    setError(null);
    try {
      const recipient = await toRecipient(address);
      if (left.current) {
        return;
      }
      if (
        recipient.ensName &&
        !(await confirmEnsAddress(recipient.ensName, recipient.address))
      ) {
        unlock();
        return;
      }
      if (left.current) {
        return;
      }
      const chatId = await saveRecipient(recipient, name);
      navigation.replace('Chat', { chatId });
    } catch (failure) {
      const shown =
        failure instanceof InvalidAddressError ||
        failure instanceof EnsResolveError;
      setError(
        shown
          ? failure.message
          : 'Не удалось сохранить контакт. Попробуйте ещё раз.',
      );
      unlock();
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
          accessibilityLabel="Назад к чатам"
        >
          <Text style={styles.backButtonText}>‹ Назад</Text>
        </PressableScale>
        <Text style={styles.headerTitle}>Новый контакт</Text>
      </View>
      {/* padding на обеих платформах: Android работает в режиме edge-to-edge, и без
          этого клавиатура закрыла бы строку контакта, которую правят внизу списка. */}
      <KeyboardAvoidingView style={styles.keyboard} behavior="padding">
        {/* handled: иначе первый тап по кнопке при открытой клавиатуре только
            закроет её, а «Сохранить» не сработает. Контактов добавленных вручную
            немного, поэтому виртуальный список здесь не нужен. */}
        <ScrollView
          ref={scroll}
          contentContainerStyle={styles.form}
          keyboardShouldPersistTaps="handled"
          onLayout={reveal}
          testID="add-contact-scroll"
        >
          <Text style={styles.label}>Имя (Никнейм)</Text>
          <TextInput
            style={styles.input}
            value={name}
            onChangeText={setName}
            placeholder="Алиса"
            placeholderTextColor={colors.textSecondary}
            maxLength={MAX_NICKNAME}
            returnKeyType="next"
            autoFocus
            testID="name-input"
          />

          <Text style={styles.label}>Адрес кошелька (0x... или ENS)</Text>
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
            placeholder="0x… или alice.eth"
            placeholderTextColor={colors.textSecondary}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            returnKeyType="done"
            onSubmitEditing={canSubmit ? addContact : undefined}
            testID="address-input"
          />
          {error ? (
            <Text style={styles.errorText} testID="address-error">
              {error}
            </Text>
          ) : (
            <Text style={styles.hint}>
              Ник виден только на этом телефоне. Для имени .eth приложение один
              раз обратится к публичному узлу Ethereum.
            </Text>
          )}

          <PressableScale
            style={[styles.addButton, !canSubmit && styles.addButtonDisabled]}
            onPress={addContact}
            disabled={!canSubmit}
            accessibilityRole="button"
            testID="add-button"
          >
            <Text style={styles.addButtonText}>
              {saving ? 'Добавляем…' : 'Добавить'}
            </Text>
          </PressableScale>

          <ContactList onEditingRow={onEditingRow} />
        </ScrollView>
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
    keyboard: {
      flex: 1,
    },
    form: {
      paddingHorizontal: 16,
      paddingTop: 16,
      paddingBottom: 24,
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
