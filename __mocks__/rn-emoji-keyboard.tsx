import React from 'react';
import { View } from 'react-native';

// The real picker runs timers and animations that outlive a test. This stub
// renders the picker's props so tests can open it and pick an emoji.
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
