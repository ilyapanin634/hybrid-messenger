import React, { useRef, useState } from 'react';
import { Modal, StatusBar, StyleSheet, Text, View } from 'react-native';
import Video, { type VideoRef } from 'react-native-video';
import PressableScale from '../PressableScale';
import { formatFileSize } from '../../services/MediaService';
import { stopPlayback } from '../../services/VoicePlayer';
import { useTheme, useThemedStyles } from '../../theme/useTheme';
import type { Palette } from '../../theme/colors';

type VideoMessageProps = {
  uri: string;
  name: string;
  size?: number;
  isMine: boolean;
  onLongPress?: () => void;
  // Плеер не смог открыть файл: родитель проверит, не удалён ли он.
  onPlaybackError?: () => void;
};

const CARD_WIDTH = 220;
const CARD_HEIGHT = 124;

/**
 * Карточка видео в чате и полноэкранный плеер.
 *
 * В списке только карточка с иконкой, без кадра из видео: настоящий плеер в
 * каждой строке держал бы декодер и память, а FlashList ещё и переиспользует
 * строки. По той же причине плеер существует, только пока открыт Modal, и
 * закрытие освобождает его. Файл локальный: сеть здесь не участвует.
 */
export default function VideoMessage({
  uri,
  name,
  size,
  isMine,
  onLongPress,
  onPlaybackError,
}: VideoMessageProps) {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const [paused, setPaused] = useState(false);
  const [failed, setFailed] = useState(false);
  const player = useRef<VideoRef>(null);

  const openPlayer = () => {
    // Два звука сразу не нужны: голосовое останавливается.
    stopPlayback().catch(() => {});
    setPaused(false);
    setFailed(false);
    setOpen(true);
  };

  const textColor = isMine ? colors.bubbleMineText : colors.bubbleTheirsText;
  const mutedColor = isMine ? colors.bubbleMineMuted : colors.textSecondary;

  return (
    <>
      <PressableScale
        pressedScale={0.98}
        pressedOpacity={0.85}
        onPress={openPlayer}
        onLongPress={onLongPress}
        delayLongPress={350}
        accessibilityRole="button"
        accessibilityLabel={`Видео ${name}, открыть`}
        testID="video-card"
      >
        <View style={styles.cover}>
          <View style={styles.playCircle}>
            <Text style={styles.playGlyph}>▶</Text>
          </View>
        </View>
        <Text style={[styles.name, { color: textColor }]} numberOfLines={1}>
          {name}
        </Text>
        {size != null ? (
          <Text style={[styles.size, { color: mutedColor }]}>
            {formatFileSize(size)}
          </Text>
        ) : null}
      </PressableScale>

      {open ? (
        <Modal
          visible
          transparent={false}
          animationType="fade"
          onRequestClose={() => setOpen(false)}
          statusBarTranslucent
        >
          <StatusBar hidden />
          <View style={styles.viewer} testID="video-viewer">
            <Video
              ref={player}
              source={{ uri }}
              style={styles.player}
              paused={paused}
              resizeMode="contain"
              onEnd={() => {
                // Досмотрели: кнопка снова запускает с начала.
                player.current?.seek(0);
                setPaused(true);
              }}
              onError={() => {
                setFailed(true);
                onPlaybackError?.();
              }}
              testID="video-player"
            />
            {failed ? (
              <Text style={styles.error}>Не удалось воспроизвести видео</Text>
            ) : (
              <PressableScale
                style={styles.toggle}
                onPress={() => setPaused(value => !value)}
                accessibilityRole="button"
                accessibilityLabel={paused ? 'Воспроизвести' : 'Пауза'}
                testID="video-toggle"
              >
                {paused ? (
                  <Text style={styles.toggleGlyph}>▶</Text>
                ) : (
                  <View style={styles.pause}>
                    <View style={styles.pauseBar} />
                    <View style={styles.pauseBar} />
                  </View>
                )}
              </PressableScale>
            )}
            <PressableScale
              style={styles.close}
              onPress={() => setOpen(false)}
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
              accessibilityRole="button"
              accessibilityLabel="Закрыть видео"
              testID="video-close"
            >
              <Text style={styles.closeGlyph}>✕</Text>
            </PressableScale>
          </View>
        </Modal>
      ) : null}
    </>
  );
}

const createStyles = (c: Palette) =>
  StyleSheet.create({
    cover: {
      width: CARD_WIDTH,
      height: CARD_HEIGHT,
      borderRadius: 12,
      backgroundColor: c.mediaPlaceholder,
      alignItems: 'center',
      justifyContent: 'center',
    },
    playCircle: {
      width: 52,
      height: 52,
      borderRadius: 26,
      backgroundColor: c.overlay,
      alignItems: 'center',
      justifyContent: 'center',
    },
    playGlyph: { color: c.onPrimary, fontSize: 22, marginLeft: 3 },
    name: {
      fontSize: 15,
      fontWeight: '600',
      marginTop: 6,
      maxWidth: CARD_WIDTH,
    },
    size: { fontSize: 12, marginTop: 2 },
    viewer: {
      flex: 1,
      backgroundColor: c.viewerBackground,
      justifyContent: 'center',
    },
    player: { width: '100%', height: '100%' },
    toggle: {
      position: 'absolute',
      bottom: 48,
      alignSelf: 'center',
      width: 64,
      height: 64,
      borderRadius: 32,
      backgroundColor: c.overlay,
      alignItems: 'center',
      justifyContent: 'center',
    },
    toggleGlyph: { color: c.onPrimary, fontSize: 26, marginLeft: 4 },
    pause: { flexDirection: 'row' },
    pauseBar: {
      width: 6,
      height: 24,
      marginHorizontal: 3,
      borderRadius: 2,
      backgroundColor: c.onPrimary,
    },
    error: {
      position: 'absolute',
      bottom: 64,
      alignSelf: 'center',
      color: c.onPrimary,
      fontSize: 15,
    },
    close: { position: 'absolute', top: 40, right: 20 },
    closeGlyph: { color: c.onPrimary, fontSize: 28 },
  });
