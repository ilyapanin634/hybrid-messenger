import React from 'react';
import { View } from 'react-native';

// Настоящий пикер запускает таймеры и анимации, которые переживают тест. Эта
// заглушка просто рендерит его пропсы, чтобы тест мог открыть пикер и выбрать эмодзи.
type Props = {
  open: boolean;
  onClose: () => void;
  onEmojiSelected: (emoji: { emoji: string }) => void;
  theme?: unknown;
};

export default function EmojiPicker({
  open,
  onClose,
  onEmojiSelected,
  theme,
}: Props) {
  return open ? (
    <View testID="emoji-picker" {...{ onClose, onEmojiSelected, theme }} />
  ) : null;
}
