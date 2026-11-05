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

export type ChatMenuOptions = {
  archived: boolean;
  pinned: boolean;
  onToggleArchive: () => void;
  onTogglePin: () => void;
};

/**
 * Меню чата в списке по долгому нажатию. Пункта два плюс «Отмена», то есть
 * три кнопки: это предел алерта на Android, поэтому внутренняя шторка не нужна.
 */
export const showChatMenu = ({
  archived,
  pinned,
  onToggleArchive,
  onTogglePin,
}: ChatMenuOptions): void => {
  const archiveLabel = archived ? 'Вернуть из архива' : 'Архивировать';
  const pinLabel = pinned ? 'Открепить' : 'Закрепить';
  if (Platform.OS === 'ios') {
    ActionSheetIOS.showActionSheetWithOptions(
      { options: [pinLabel, archiveLabel, 'Отмена'], cancelButtonIndex: 2 },
      index => {
        if (index === 0) {
          onTogglePin();
        } else if (index === 1) {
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
      { text: pinLabel, onPress: onTogglePin },
      { text: archiveLabel, onPress: onToggleArchive },
      { text: 'Отмена', style: 'cancel' },
    ],
    { cancelable: true },
  );
};
