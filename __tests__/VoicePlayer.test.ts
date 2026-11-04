import AudioRecorderPlayer from 'react-native-audio-recorder-player';
import {
  stopPlayback,
  togglePlayback,
  usePlayer,
} from '../src/services/VoicePlayer';

const player = AudioRecorderPlayer as unknown as Record<string, jest.Mock>;
const A = 'file:///data/documents/media/a.m4a';
const B = 'file:///data/documents/media/b.m4a';

// Слушатели регистрируются один раз, при первом воспроизведении.
let onProgress: (meta: { currentPosition: number; duration: number }) => void;
let onEnd: () => void;

beforeAll(async () => {
  await togglePlayback(A);
  onProgress = player.addPlayBackListener.mock.calls[0][0];
  onEnd = player.addPlaybackEndListener.mock.calls[0][0];
});

beforeEach(async () => {
  await stopPlayback();
  jest.clearAllMocks();
});

it('starts playing and shows the file as active', async () => {
  await togglePlayback(A);

  expect(player.startPlayer).toHaveBeenCalledWith(A);
  expect(usePlayer.getState()).toMatchObject({ uri: A, playing: true });
});

it('pauses and resumes the same message', async () => {
  await togglePlayback(A);

  await togglePlayback(A);
  expect(player.pausePlayer).toHaveBeenCalledTimes(1);
  expect(usePlayer.getState()).toMatchObject({ uri: A, playing: false });

  await togglePlayback(A);
  expect(player.resumePlayer).toHaveBeenCalledTimes(1);
  expect(usePlayer.getState().playing).toBe(true);
  expect(player.startPlayer).toHaveBeenCalledTimes(1);
});

it('plays one message at a time', async () => {
  await togglePlayback(A);

  await togglePlayback(B);

  expect(player.stopPlayer).toHaveBeenCalledTimes(1);
  expect(player.startPlayer).toHaveBeenLastCalledWith(B);
  expect(usePlayer.getState()).toMatchObject({
    uri: B,
    playing: true,
    positionMs: 0,
  });
});

it('follows the progress the player reports', async () => {
  await togglePlayback(A);

  onProgress({ currentPosition: 2500, duration: 10_000 });

  expect(usePlayer.getState()).toMatchObject({
    positionMs: 2500,
    durationMs: 10_000,
  });
});

it('goes idle when the message ends', async () => {
  await togglePlayback(A);
  onProgress({ currentPosition: 10_000, duration: 10_000 });

  onEnd();

  expect(usePlayer.getState()).toEqual({
    uri: null,
    playing: false,
    positionMs: 0,
    durationMs: 0,
  });
});

it('goes idle and reports when the file cannot be played', async () => {
  player.startPlayer.mockRejectedValueOnce(new Error('bad file'));

  await expect(togglePlayback(A)).rejects.toThrow('bad file');

  expect(usePlayer.getState().uri).toBeNull();
});

it('stopPlayback stops the player, and does nothing when idle', async () => {
  await stopPlayback();
  expect(player.stopPlayer).not.toHaveBeenCalled();

  await togglePlayback(A);
  await stopPlayback();
  expect(player.stopPlayer).toHaveBeenCalledTimes(1);
  expect(usePlayer.getState().uri).toBeNull();
});
