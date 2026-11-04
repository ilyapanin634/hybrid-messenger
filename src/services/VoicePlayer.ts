import { create } from 'zustand';
import AudioRecorderPlayer from 'react-native-audio-recorder-player';

// Одновременно играет только одно голосовое. Пузыри читают этот стор, чтобы
// рисовать кнопку и полосу прогресса.
type PlayerState = {
  // Файл, который играет или на паузе; null, когда плеер свободен.
  uri: string | null;
  playing: boolean;
  positionMs: number;
  durationMs: number;
};

export const usePlayer = create<PlayerState>(() => ({
  uri: null,
  playing: false,
  positionMs: 0,
  durationMs: 0,
}));

const IDLE: PlayerState = {
  uri: null,
  playing: false,
  positionMs: 0,
  durationMs: 0,
};

let listening = false;

const listen = () => {
  if (listening) {
    return;
  }
  listening = true;
  AudioRecorderPlayer.addPlayBackListener(meta => {
    usePlayer.setState({
      positionMs: meta.currentPosition,
      durationMs: meta.duration,
    });
  });
  AudioRecorderPlayer.addPlaybackEndListener(() => {
    usePlayer.setState(IDLE);
    // Когда трек доиграл, освобождаем нативный плеер.
    AudioRecorderPlayer.stopPlayer().catch(() => {});
  });
};

/**
 * Play/pause для одного голосового: запускает его (останавливая любое другое),
 * ставит на паузу, если играет, и продолжает, если на паузе.
 */
export const togglePlayback = async (uri: string): Promise<void> => {
  listen();
  const state = usePlayer.getState();

  if (state.uri === uri) {
    if (state.playing) {
      await AudioRecorderPlayer.pausePlayer();
      usePlayer.setState({ playing: false });
    } else {
      await AudioRecorderPlayer.resumePlayer();
      usePlayer.setState({ playing: true });
    }
    return;
  }

  if (state.uri) {
    await AudioRecorderPlayer.stopPlayer().catch(() => {});
  }
  usePlayer.setState({ ...IDLE, uri, playing: true });
  try {
    await AudioRecorderPlayer.startPlayer(uri);
  } catch (error) {
    usePlayer.setState(IDLE);
    throw error;
  }
};

export const stopPlayback = async (): Promise<void> => {
  if (!usePlayer.getState().uri) {
    return;
  }
  usePlayer.setState(IDLE);
  await AudioRecorderPlayer.stopPlayer().catch(() => {});
};
