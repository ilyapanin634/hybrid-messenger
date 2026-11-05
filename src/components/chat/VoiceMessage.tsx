import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import PressableScale from '../PressableScale';
import { togglePlayback, usePlayer } from '../../services/VoicePlayer';
import {
  formatDuration,
  parseVoiceDuration,
} from '../../services/VoiceService';
import { useTheme } from '../../theme/useTheme';

type VoiceMessageProps = {
  uri: string;
  name: string;
  isMine: boolean;
  onLongPress?: () => void;
  // Запись не запустилась: родитель проверит, не удалён ли файл.
  onPlaybackError?: () => void;
};

// Play/pause из View, как и остальные иконки (шрифта иконок нет).
function PlayIcon({ color }: { color: string }) {
  return <View style={[styles.triangle, { borderLeftColor: color }]} />;
}

function PauseIcon({ color }: { color: string }) {
  return (
    <View style={styles.pause}>
      <View style={[styles.bar, { backgroundColor: color }]} />
      <View style={[styles.bar, { backgroundColor: color }]} />
    </View>
  );
}

export default function VoiceMessage({
  uri,
  name,
  isMine,
  onLongPress,
  onPlaybackError,
}: VoiceMessageProps) {
  const { colors } = useTheme();
  const active = usePlayer(state => state.uri === uri);
  const playing = usePlayer(state => state.uri === uri && state.playing);
  const positionMs = usePlayer(state =>
    state.uri === uri ? state.positionMs : 0,
  );
  const playerDurationMs = usePlayer(state =>
    state.uri === uri ? state.durationMs : 0,
  );

  // Длительность зашита в имя файла; плеер узнаёт её только после старта.
  const durationMs = playerDurationMs || parseVoiceDuration(name) || 0;
  const progress = durationMs > 0 ? Math.min(1, positionMs / durationMs) : 0;
  const color = isMine ? colors.bubbleMineText : colors.bubbleTheirsAccent;
  const trackColor = isMine ? colors.bubbleMineTrack : colors.bubbleTheirsTrack;

  return (
    <View style={styles.row} testID="voice-message">
      <PressableScale
        onPress={() => {
          togglePlayback(uri).catch(() => {
            console.warn('Could not play audio');
            onPlaybackError?.();
          });
        }}
        onLongPress={onLongPress}
        delayLongPress={350}
        style={[styles.button, { borderColor: color }]}
        accessibilityRole="button"
        accessibilityLabel={playing ? 'Пауза' : 'Воспроизвести'}
        testID="voice-toggle"
      >
        {playing ? <PauseIcon color={color} /> : <PlayIcon color={color} />}
      </PressableScale>
      <View style={styles.body}>
        <View
          style={[styles.track, { backgroundColor: trackColor }]}
          testID="voice-track"
        >
          <View
            style={[
              styles.fill,
              {
                backgroundColor: color,
                width: `${Math.round(progress * 100)}%`,
              },
            ]}
            testID="voice-progress"
          />
        </View>
        <Text
          style={[
            styles.time,
            { color: isMine ? colors.bubbleMineMuted : colors.textSecondary },
          ]}
          testID="voice-time"
        >
          {active
            ? `${formatDuration(positionMs)} / ${formatDuration(durationMs)}`
            : formatDuration(durationMs)}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', minWidth: 200 },
  button: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
  },
  triangle: {
    width: 0,
    height: 0,
    marginLeft: 3,
    borderTopWidth: 7,
    borderBottomWidth: 7,
    borderLeftWidth: 11,
    borderTopColor: 'transparent',
    borderBottomColor: 'transparent',
  },
  pause: { flexDirection: 'row' },
  bar: { width: 4, height: 14, borderRadius: 1, marginHorizontal: 2 },
  body: { flex: 1 },
  track: { height: 4, borderRadius: 2, overflow: 'hidden' },
  fill: { height: 4 },
  time: { fontSize: 12, marginTop: 4 },
});
