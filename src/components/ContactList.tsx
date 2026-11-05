import React, { useMemo, useRef, useState } from 'react';
import {
  Alert,
  StyleSheet,
  Text,
  TextInput,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import PressableScale from './PressableScale';
import { useChatStore } from '../store/useChatStore';
import { shortAddress } from '../store/shortAddress';
import { useTheme, useThemedStyles } from '../theme/useTheme';
import type { Palette } from '../theme/colors';

// Столько же, сколько у названия группы: длиннее в строке списка не прочитать.
export const MAX_NICKNAME = 64;

const SAVE_FAILED = 'Не удалось сохранить изменения. Попробуйте ещё раз.';

// Удаление необратимо только для ника: чат и сообщения остаются, и человек
// должен это знать, чтобы не бояться потерять переписку.
const confirmDelete = (nickname: string, onConfirm: () => void) =>
  Alert.alert(
    `Удалить контакт ${nickname}?`,
    'Чат и сообщения останутся, но вместо имени будет показан адрес.',
    [
      { text: 'Отмена', style: 'cancel' },
      { text: 'Удалить', style: 'destructive', onPress: onConfirm },
    ],
    { cancelable: true },
  );

type ContactRowProps = {
  address: string;
  nickname: string;
  editing: boolean;
  // `rowY` — положение строки внутри списка.
  onEdit: (rowY: number) => void;
  onEditEnd: () => void;
  onError: (message: string | null) => void;
};

function ContactRow({
  address,
  nickname,
  editing,
  onEdit,
  onEditEnd,
  onError,
}: ContactRowProps) {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const [draft, setDraft] = useState(nickname);
  // Запись идёт асинхронно: второй тап в том же кадре не должен начать вторую.
  const busy = useRef(false);
  const rowY = useRef(0);
  const trackRow = (event: LayoutChangeEvent) => {
    rowY.current = event.nativeEvent.layout.y;
  };

  const run = async (work: () => Promise<void>) => {
    if (busy.current) {
      return;
    }
    busy.current = true;
    onError(null);
    try {
      await work();
    } catch {
      onError(SAVE_FAILED);
    } finally {
      busy.current = false;
    }
  };

  const save = () =>
    run(async () => {
      await useChatStore.getState().saveContact(address, draft);
      onEditEnd();
    });

  const remove = () =>
    confirmDelete(nickname, () =>
      run(() => useChatStore.getState().deleteContact(address)),
    );

  if (editing) {
    return (
      <View
        style={styles.row}
        onLayout={trackRow}
        testID={`contact-${address}`}
      >
        <TextInput
          style={styles.input}
          value={draft}
          onChangeText={setDraft}
          maxLength={MAX_NICKNAME}
          placeholderTextColor={colors.textSecondary}
          autoFocus
          returnKeyType="done"
          onSubmitEditing={draft.trim() ? save : undefined}
          testID={`contact-input-${address}`}
        />
        <PressableScale
          style={styles.action}
          onPress={save}
          disabled={!draft.trim()}
          accessibilityRole="button"
          testID={`contact-save-${address}`}
        >
          <Text style={[styles.link, !draft.trim() && styles.linkDisabled]}>
            Сохранить
          </Text>
        </PressableScale>
        <PressableScale
          style={styles.action}
          onPress={onEditEnd}
          accessibilityRole="button"
          testID={`contact-cancel-${address}`}
        >
          <Text style={styles.linkMuted}>Отмена</Text>
        </PressableScale>
      </View>
    );
  }

  return (
    <View style={styles.row} onLayout={trackRow} testID={`contact-${address}`}>
      <View style={styles.info}>
        <Text style={styles.nickname} numberOfLines={1}>
          {nickname}
        </Text>
        <Text style={styles.address}>{shortAddress(address)}</Text>
      </View>
      <PressableScale
        style={styles.action}
        onPress={() => {
          setDraft(nickname);
          onEdit(rowY.current);
        }}
        accessibilityRole="button"
        testID={`contact-edit-${address}`}
      >
        <Text style={styles.link}>Изменить</Text>
      </PressableScale>
      <PressableScale
        style={styles.action}
        onPress={remove}
        accessibilityRole="button"
        testID={`contact-delete-${address}`}
      >
        <Text style={styles.linkDanger}>Удалить</Text>
      </PressableScale>
    </View>
  );
}

type ContactListProps = {
  // Положение редактируемой строки в прокручиваемом контенте экрана (null —
  // правка закончилась). Экран прокручивает к ней, чтобы поле не оказалось
  // под клавиатурой: прокрутка принадлежит ему, а не списку.
  onEditingRow?: (contentY: number | null) => void;
};

/**
 * Адресная книга: просмотр, смена ника и удаление. Ник правится прямо в строке:
 * Alert.prompt есть только на iOS, поэтому системное окно ввода здесь не подходит.
 */
export default function ContactList({ onEditingRow }: ContactListProps) {
  const styles = useThemedStyles(createStyles);
  const contacts = useChatStore(state => state.contacts);
  // Одновременно правится одна строка, поэтому её адрес хранит список.
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const listY = useRef(0);
  const entries = useMemo(
    () => Object.entries(contacts).sort(([, a], [, b]) => a.localeCompare(b)),
    [contacts],
  );

  if (entries.length === 0) {
    return null;
  }
  return (
    <View
      style={styles.list}
      onLayout={event => {
        listY.current = event.nativeEvent.layout.y;
      }}
      testID="contact-list"
    >
      <Text style={styles.title}>Контакты</Text>
      {error ? (
        <Text style={styles.error} testID="contact-error">
          {error}
        </Text>
      ) : null}
      {entries.map(([address, nickname]) => (
        <ContactRow
          // Состояние строки (черновик ника) принадлежит этому контакту.
          key={address}
          address={address}
          nickname={nickname}
          editing={editing === address}
          onEdit={rowY => {
            setEditing(address);
            onEditingRow?.(listY.current + rowY);
          }}
          onEditEnd={() => {
            setEditing(null);
            setError(null);
            onEditingRow?.(null);
          }}
          onError={setError}
        />
      ))}
    </View>
  );
}

const createStyles = (c: Palette) =>
  StyleSheet.create({
    list: {
      marginTop: 28,
    },
    title: {
      fontSize: 14,
      fontWeight: '600',
      color: c.text,
      marginBottom: 4,
    },
    error: {
      fontSize: 12,
      color: c.error,
      marginBottom: 4,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: 52,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
    },
    info: {
      flex: 1,
    },
    nickname: {
      fontSize: 16,
      fontWeight: '600',
      color: c.text,
    },
    address: {
      fontSize: 12,
      color: c.textSecondary,
      marginTop: 2,
    },
    input: {
      flex: 1,
      paddingVertical: 8,
      fontSize: 16,
      color: c.text,
    },
    action: {
      paddingVertical: 10,
      paddingLeft: 12,
    },
    link: {
      fontSize: 14,
      fontWeight: '600',
      color: c.primary,
    },
    linkDisabled: {
      color: c.primaryDisabled,
    },
    linkMuted: {
      fontSize: 14,
      color: c.textSecondary,
    },
    linkDanger: {
      fontSize: 14,
      fontWeight: '600',
      color: c.error,
    },
  });
