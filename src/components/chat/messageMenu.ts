import { ActionSheetIOS, Alert, Platform } from 'react-native';

export type AttachChoice = 'photo' | 'video' | 'file' | 'location';

export const ATTACH_LABELS: Record<AttachChoice, string> = {
  photo: 'Фото',
  video: 'Видео',
  file: 'Файл',
  location: 'Геолокация',
};
export const ATTACH_ORDER: AttachChoice[] = [
  'photo',
  'video',
  'file',
  'location',
];

/**
 * Что прикрепить (Фото / Видео / Файл / Геолокация) — нативный action sheet
 * на iOS. Алерты Android показывают не больше трёх кнопок, поэтому на Android
 * те же варианты рисуются во внутренней шторке (ChatScreen, MessageActionsSheet).
 */
export const showAttachMenu = (
  onChoose: (choice: AttachChoice) => void,
): void => {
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
};

/** Меню чата в списке по долгому нажатию. */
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
