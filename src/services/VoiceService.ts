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

// Голосовые пишутся в файл в хранилище приложения и уходят оттуда только как
// обычное вложение через путь отправки медиа (XMTP). Ничего никуда не
// загружается, а микрофон открыт только между нажатиями «старт» и «стоп».

/** Предел записи: дальше она останавливается сама (чтобы файл влезал во вложение XMTP). */
export const MAX_VOICE_MS = 120_000;
/** Более короткие нажатия считаются случайными и выбрасываются. */
export const MIN_VOICE_MS = 500;
export const VOICE_MIME = 'audio/mp4';

// Моно AAC 32 kbps — около 4 KB в секунду: две минуты ещё влезают в
// XMTP-сообщение (700 KB), а 25 секунд — в лимит Bluetooth 100 KB.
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

/** В доступе к микрофону отказано. Текст ошибки показывается пользователю. */
export class VoicePermissionError extends Error {
  constructor() {
    super('Нет доступа к микрофону. Разрешите его в настройках телефона.');
    this.name = 'VoicePermissionError';
  }
}

/** Длительность зашита в имя файла, так что полученному голосовому не нужны лишние данные. */
export const voiceFileName = (startedAt: number, durationMs: number) =>
  `voice-${startedAt}-${Math.round(durationMs)}ms.m4a`;

/** Длительность в мс из имени, созданного voiceFileName, иначе null. */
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
// Рекордеру нужен обычный путь, а не URL с file://.
const stripScheme = (uri: string) => uri.replace(/^file:\/\//, '');

type ActiveRecording = { startedAt: number; limitReached: boolean };
let active: ActiveRecording | null = null;
// Старт ещё идёт (запрос разрешения, прогрев рекордера). Без этого флага
// второе нажатие открыло бы второй рекордер, а выход из чата в этот момент
// не нашёл бы, что отменять, и микрофон остался бы открытым.
let starting = false;
let cancelRequested = false;

const ensureMicrophone = async (): Promise<void> => {
  if (Platform.OS !== 'android') {
    // iOS спрашивает сам при первом обращении, с текстом из Info.plist.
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
 * Начинает запись в папку медиа. `onTick` получает прошедшее время в мс;
 * `onLimit` срабатывает один раз при достижении MAX_VOICE_MS (после этого
 * вызывающий должен вызвать stopRecording()).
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
      // Чат закрыли, пока рекордер запускался.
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
 * Останавливает запись и отдаёт файл, готовый для
 * MessengerService.sendMediaMessage, или null, если запись не шла или вышла
 * слишком короткой. Потом вызывающий должен удалить файл (deleteMedia):
 * отправка делает свою копию.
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

/** Останавливает и выбрасывает запись (экран закрыли посреди записи). */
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
