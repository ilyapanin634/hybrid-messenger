import React, { useState } from 'react';
import {
  Image,
  Modal,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { fileExists, formatFileSize } from '../../services/MediaService';
import type { Message } from '../../store/useChatStore';
import VideoMessage from './VideoMessage';
import VoiceMessage from './VoiceMessage';
import { useTheme } from '../../theme/useTheme';

type MediaContentProps = {
  message: Message;
  isMine: boolean;
  onLongPress?: () => void;
};

const THUMB_SIZE = 220;

// Лист с подписью, собран из View, как и остальные иконки (шрифта иконок нет).
function FileIcon({ label, color }: { label: string; color: string }) {
  return (
    <View style={[styles.fileIcon, { borderColor: color }]} testID="file-icon">
      <Text style={[styles.fileIconLabel, { color }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

// Файл удалён автоудалением или очисткой кэша. Сообщение и подпись остаются,
// поэтому чат не ломается: на месте вложения только эта плашка.
function RemovedFile({ color }: { color: string }) {
  return (
    <View style={styles.fileCard} testID="media-removed">
      <FileIcon label="✕" color={color} />
      <Text style={[styles.fileName, { color }]}>Файл удален</Text>
    </View>
  );
}

const extensionOf = (name: string) => {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1, dot + 5).toUpperCase() : 'FILE';
};

export default function MediaContent({
  message,
  isMine,
  onLongPress,
}: MediaContentProps) {
  const { colors } = useTheme();
  const [viewerOpen, setViewerOpen] = useState(false);
  const [fileGone, setFileGone] = useState(false);
  const { mediaUrl, mediaKind, mediaName = 'file', mediaSize } = message;
  const color = isMine ? colors.bubbleMineText : colors.bubbleTheirsText;

  // Обычно заглушку определяет пустой mediaUrl. Но файл могли стереть и мимо
  // приложения, поэтому при ошибке показа проверяем диск: сам по себе сбой
  // (например, неподдерживаемый формат) не значит, что файла нет.
  const checkFile = () => {
    if (mediaUrl) {
      fileExists(mediaUrl)
        .then(exists => setFileGone(!exists))
        .catch(() => {});
    }
  };

  if (!mediaUrl || fileGone) {
    return <RemovedFile color={color} />;
  }

  if (mediaKind === 'image') {
    return (
      <>
        <Pressable
          onPress={() => setViewerOpen(true)}
          onLongPress={onLongPress}
          delayLongPress={350}
          accessibilityRole="imagebutton"
          accessibilityLabel={`Photo ${mediaName}, tap to open`}
          testID="media-thumbnail"
        >
          <Image
            source={{ uri: mediaUrl }}
            style={[
              styles.thumbnail,
              { backgroundColor: colors.mediaPlaceholder },
            ]}
            resizeMode="cover"
            onError={checkFile}
            testID="media-image"
          />
        </Pressable>
        <Modal
          visible={viewerOpen}
          transparent={false}
          animationType="fade"
          onRequestClose={() => setViewerOpen(false)}
          statusBarTranslucent
        >
          <StatusBar hidden />
          <Pressable
            style={[
              styles.viewer,
              { backgroundColor: colors.viewerBackground },
            ]}
            onPress={() => setViewerOpen(false)}
            accessibilityRole="button"
            accessibilityLabel="Close photo"
            testID="image-viewer"
          >
            <Image
              source={{ uri: mediaUrl }}
              style={styles.fullImage}
              resizeMode="contain"
              testID="viewer-image"
            />
            <Text style={[styles.viewerClose, { color: colors.onPrimary }]}>
              ✕
            </Text>
          </Pressable>
        </Modal>
      </>
    );
  }

  if (mediaKind === 'audio') {
    return (
      <VoiceMessage
        uri={mediaUrl}
        name={mediaName}
        isMine={isMine}
        onLongPress={onLongPress}
        onPlaybackError={checkFile}
      />
    );
  }

  if (mediaKind === 'video') {
    return (
      <VideoMessage
        uri={mediaUrl}
        name={mediaName}
        size={mediaSize}
        isMine={isMine}
        onLongPress={onLongPress}
        onPlaybackError={checkFile}
      />
    );
  }

  return (
    <View style={styles.fileCard} testID="media-file">
      <FileIcon label={extensionOf(mediaName)} color={color} />
      <View style={styles.fileInfo}>
        <Text style={[styles.fileName, { color }]} numberOfLines={1}>
          {mediaName}
        </Text>
        {mediaSize != null ? (
          <Text
            style={[
              styles.fileSize,
              {
                color: isMine ? colors.bubbleMineMuted : colors.textSecondary,
              },
            ]}
          >
            {formatFileSize(mediaSize)}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  thumbnail: {
    width: THUMB_SIZE,
    height: THUMB_SIZE,
    borderRadius: 12,
  },
  viewer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fullImage: {
    width: '100%',
    height: '100%',
  },
  viewerClose: {
    position: 'absolute',
    top: 40,
    right: 20,
    fontSize: 28,
  },
  fileCard: {
    flexDirection: 'row',
    alignItems: 'center',
    minWidth: 180,
  },
  fileIcon: {
    width: 36,
    height: 44,
    borderWidth: 2,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
  },
  fileIconLabel: {
    fontSize: 9,
    fontWeight: '700',
  },
  fileInfo: {
    flexShrink: 1,
  },
  fileName: {
    fontSize: 15,
    fontWeight: '600',
  },
  fileSize: {
    fontSize: 12,
    marginTop: 2,
  },
});
