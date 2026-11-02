import { create } from 'zustand';
import AudioRecorderPlayer from 'react-native-audio-recorder-player';

// One voice message plays at a time. Bubbles read this store to draw their
// button and progress bar.
type PlayerState = {
  // The file being played or paused; null when idle.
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
    // Release the native player once a track has finished.
    AudioRecorderPlayer.stopPlayer().catch(() => {});
  });
};

/**
 * Play/pause for one voice message: starts it (stopping any other), pauses it
 * while playing, resumes it while paused.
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
