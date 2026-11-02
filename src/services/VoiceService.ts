import { PermissionsAndroid, Platform } from 'react-native';
import AudioRecorderPlayer, {
  AVEncoderAudioQualityIOSType,
  AudioEncoderAndroidType,
  AudioSourceAndroidType,
  OutputFormatAndroidType,
  type AudioSet,
} from 'react-native-audio-recorder-player';
import {
  MEDIA_DIR,
  deleteMedia,
  ensureMediaDir,
  sizeOf,
  type PickedMedia,
} from './MediaService';

// Voice messages are recorded to a file inside the app's own storage and
// never leave it except as an ordinary attachment sent through the media path
// (XMTP). Nothing is uploaded, and the microphone is only open between the
// start and stop taps.

/** Longest recording; it stops by itself here (keeps the file inline-sized). */
export const MAX_VOICE_MS = 120_000;
/** Shorter taps are treated as accidental and thrown away. */
export const MIN_VOICE_MS = 500;
export const VOICE_MIME = 'audio/mp4';

// Mono AAC at 32 kbps: about 4 KB per second, so two minutes still fit in an
// XMTP message (700 KB) and 25 seconds fit the 100 KB Bluetooth limit.
const AUDIO_SET: AudioSet = {
  AudioSourceAndroid: AudioSourceAndroidType.MIC,
  OutputFormatAndroid: OutputFormatAndroidType.MPEG_4,
  AudioEncoderAndroid: AudioEncoderAndroidType.AAC,
  AudioChannels: 1,
  AudioSamplingRate: 22050,
  AudioEncodingBitRate: 32000,
  AVFormatIDKeyIOS: 'aac',
  AVNumberOfChannelsKeyIOS: 1,
  AVSampleRateKeyIOS: 22050,
  AVEncoderAudioQualityKeyIOS: AVEncoderAudioQualityIOSType.low,
};

/** The microphone was refused. The message is meant to be shown. */
export class VoicePermissionError extends Error {
  constructor() {
    super('Нет доступа к микрофону. Разрешите его в настройках телефона.');
    this.name = 'VoicePermissionError';
  }
}

/** The name carries the length, so a received voice message needs no extra data. */
export const voiceFileName = (startedAt: number, durationMs: number) =>
  `voice-${startedAt}-${Math.round(durationMs)}ms.m4a`;

/** Length in ms read from a name made by voiceFileName, else null. */
export const parseVoiceDuration = (name: string): number | null => {
  const match = /^voice-\d+-(\d+)ms\./.exec(name);
  return match ? Number(match[1]) : null;
};

/** 83000 -> "1:23". */
export const formatDuration = (ms: number): string => {
  const total = Math.max(0, Math.round(ms / 1000));
  const seconds = String(total % 60).padStart(2, '0');
  return `${Math.floor(total / 60)}:${seconds}`;
};

const RECORDING_FILE = `${MEDIA_DIR}recording.m4a`;
// The recorder wants a plain path, not a file:// URL.
const stripScheme = (uri: string) => uri.replace(/^file:\/\//, '');

type ActiveRecording = { startedAt: number; limitReached: boolean };
let active: ActiveRecording | null = null;
// A start is in flight (permission prompt, recorder warming up). Without this
// a second tap would open a second recorder, and leaving the chat meanwhile
// would find nothing to cancel and leave the microphone open.
let starting = false;
let cancelRequested = false;

const ensureMicrophone = async (): Promise<void> => {
  if (Platform.OS !== 'android') {
    // iOS asks by itself the first time, using Info.plist's description.
    return;
  }
  const result = await PermissionsAndroid.request(
    PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
  );
  if (result !== PermissionsAndroid.RESULTS.GRANTED) {
    throw new VoicePermissionError();
  }
};

export const isRecording = () => active !== null;

/**
 * Starts recording into the app's media folder. `onTick` gets the elapsed time
 * in ms; `onLimit` fires once when MAX_VOICE_MS is reached (the caller should
 * then call stopRecording()).
 */
export const startRecording = async (
  callbacks: { onTick?: (ms: number) => void; onLimit?: () => void } = {},
): Promise<void> => {
  if (active || starting) {
    throw new Error('Already recording');
  }
  starting = true;
  cancelRequested = false;
  try {
    await ensureMicrophone();
    await ensureMediaDir();

    const recording: ActiveRecording = {
      startedAt: Date.now(),
      limitReached: false,
    };
    await AudioRecorderPlayer.startRecorder(
      stripScheme(RECORDING_FILE),
      AUDIO_SET,
      false,
    );
    if (cancelRequested) {
      // The chat was closed while the recorder was starting.
      await AudioRecorderPlayer.stopRecorder().catch(() => {});
      await deleteMedia(RECORDING_FILE).catch(() => {});
      throw new Error('Recording was cancelled');
    }
    active = recording;
    AudioRecorderPlayer.addRecordBackListener(meta => {
      callbacks.onTick?.(meta.currentPosition);
      if (meta.currentPosition >= MAX_VOICE_MS && !recording.limitReached) {
        recording.limitReached = true;
        callbacks.onLimit?.();
      }
    });
  } finally {
    starting = false;
  }
};

/**
 * Stops and returns the recording as a file ready for
 * MessengerService.sendMediaMessage, or null if nothing was recording or it
 * was too short. The caller should delete the file (deleteMedia) afterwards:
 * sending makes its own copy.
 */
export const stopRecording = async (): Promise<PickedMedia | null> => {
  const current = active;
  if (!current) {
    return null;
  }
  active = null;
  AudioRecorderPlayer.removeRecordBackListener();
  try {
    await AudioRecorderPlayer.stopRecorder();
  } catch (error) {
    await deleteMedia(RECORDING_FILE).catch(() => {});
    throw error;
  }

  const durationMs = Math.min(Date.now() - current.startedAt, MAX_VOICE_MS);
  if (durationMs < MIN_VOICE_MS) {
    await deleteMedia(RECORDING_FILE).catch(() => {});
    return null;
  }
  return {
    uri: RECORDING_FILE,
    name: voiceFileName(current.startedAt, durationMs),
    mime: VOICE_MIME,
    size: await sizeOf(RECORDING_FILE),
    kind: 'audio',
  };
};

/** Stops and discards the recording (the screen was closed mid-recording). */
export const cancelRecording = async (): Promise<void> => {
  if (starting) {
    cancelRequested = true;
  }
  if (!active) {
    return;
  }
  active = null;
  AudioRecorderPlayer.removeRecordBackListener();
  await AudioRecorderPlayer.stopRecorder().catch(() => {});
  await deleteMedia(RECORDING_FILE).catch(() => {});
};
