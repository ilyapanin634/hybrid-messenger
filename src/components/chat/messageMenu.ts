import { ActionSheetIOS, Alert, Platform } from 'react-native';

/**
 * Native menu for a message. iOS has a real action sheet; Android has no such
 * API, so it gets the closest native equivalent, an Alert with buttons.
 */
export const showMessageMenu = (onDelete: () => void): void => {
  if (Platform.OS === 'ios') {
    ActionSheetIOS.showActionSheetWithOptions(
      {
        options: ['Delete', 'Cancel'],
        destructiveButtonIndex: 0,
        cancelButtonIndex: 1,
      },
      index => {
        if (index === 0) {
          onDelete();
        }
      },
    );
    return;
  }
  Alert.alert(
    'Message',
    undefined,
    [
      { text: 'Delete', style: 'destructive', onPress: onDelete },
      { text: 'Cancel', style: 'cancel' },
    ],
    { cancelable: true },
  );
};

export type AttachChoice = 'photo' | 'video' | 'file';

const ATTACH_LABELS: Record<AttachChoice, string> = {
  photo: 'Фото',
  video: 'Видео',
  file: 'Файл',
};
const ATTACH_ORDER: AttachChoice[] = ['photo', 'video', 'file'];

/** What to attach: Фото / Видео / Файл. */
export const showAttachMenu = (
  onChoose: (choice: AttachChoice) => void,
): void => {
  if (Platform.OS === 'ios') {
    ActionSheetIOS.showActionSheetWithOptions(
      {
        options: [...ATTACH_ORDER.map(key => ATTACH_LABELS[key]), 'Отмена'],
        cancelButtonIndex: ATTACH_ORDER.length,
      },
      index => {
        if (index < ATTACH_ORDER.length) {
          onChoose(ATTACH_ORDER[index]);
        }
      },
    );
    return;
  }
  // Android alerts show at most three buttons: dismiss by tapping outside.
  Alert.alert(
    'Прикрепить',
    undefined,
    ATTACH_ORDER.map(key => ({
      text: ATTACH_LABELS[key],
      onPress: () => onChoose(key),
    })),
    { cancelable: true },
  );
};

/** Long-press menu of a chat in the list. */
export const showChatMenu = (
  archived: boolean,
  onToggleArchive: () => void,
): void => {
  const label = archived ? 'Вернуть из архива' : 'Архивировать';
  if (Platform.OS === 'ios') {
    ActionSheetIOS.showActionSheetWithOptions(
      { options: [label, 'Отмена'], cancelButtonIndex: 1 },
      index => {
        if (index === 0) {
          onToggleArchive();
        }
      },
    );
    return;
  }
  Alert.alert(
    'Чат',
    undefined,
    [
      { text: label, onPress: onToggleArchive },
      { text: 'Отмена', style: 'cancel' },
    ],
    { cancelable: true },
  );
};
