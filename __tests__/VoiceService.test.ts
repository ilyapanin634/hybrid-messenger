import { PermissionsAndroid, Platform } from 'react-native';
import AudioRecorderPlayer from 'react-native-audio-recorder-player';
import * as FileSystem from 'expo-file-system/legacy';
import {
  MAX_VOICE_MS,
  MIN_VOICE_MS,
  VoicePermissionError,
  cancelRecording,
  formatDuration,
  isRecording,
  parseVoiceDuration,
  startRecording,
  stopRecording,
  voiceFileName,
} from '../src/services/VoiceService';

const recorder = AudioRecorderPlayer as unknown as Record<string, jest.Mock>;
const fsFiles = (FileSystem as unknown as { files: Map<string, unknown> })
  .files;
const FILE = 'file:///data/documents/media/recording.m4a';
const originalOS = Platform.OS;

beforeEach(async () => {
  Platform.OS = 'ios';
  // Предыдущий тест мог оставить запись открытой: закрываем её перед подготовкой.
  await cancelRecording();
  jest.clearAllMocks();
  fsFiles.clear();
  fsFiles.set(FILE, { size: 24_000, base64: '' });
});

afterEach(() => {
  Platform.OS = originalOS;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('helpers', () => {
  it('builds a file name that carries the length, and reads it back', () => {
    const name = voiceFileName(1_700_000_000_000, 12_400.4);

    expect(name).toBe('voice-1700000000000-12400ms.m4a');
    expect(parseVoiceDuration(name)).toBe(12_400);
    expect(parseVoiceDuration('1699-1700-voice-5ms.m4a')).toBeNull();
    expect(parseVoiceDuration('song.mp3')).toBeNull();
  });

  it.each([
    [0, '0:00'],
    [7_400, '0:07'],
    [83_000, '1:23'],
    [600_000, '10:00'],
    [-5, '0:00'],
  ])('formats %d ms as %s', (ms, label) => {
    expect(formatDuration(ms)).toBe(label);
  });
});

describe('startRecording', () => {
  it('records mono AAC into the app media folder, with a plain path', async () => {
    await startRecording();

    expect(FileSystem.makeDirectoryAsync).toHaveBeenCalled();
    const [path, settings, metering] = recorder.startRecorder.mock.calls[0];
    expect(path).toBe('/data/documents/media/recording.m4a');
    expect(path).not.toContain('file:');
    expect(settings).toMatchObject({
      AudioChannels: 1,
      AudioEncodingBitRate: 32000,
      AVFormatIDKeyIOS: 'aac',
    });
    expect(metering).toBe(false);
    expect(isRecording()).toBe(true);
  });

  it('refuses a second recording at the same time', async () => {
    await startRecording();

    await expect(startRecording()).rejects.toThrow('Already recording');
    expect(recorder.startRecorder).toHaveBeenCalledTimes(1);
  });

  it('refuses a second start while the first is still warming up', async () => {
    let ready: () => void = () => {};
    recorder.startRecorder.mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          ready = resolve;
        }),
    );

    const first = startRecording();
    await expect(startRecording()).rejects.toThrow('Already recording');
    await new Promise(resolve => setImmediate(resolve));
    ready();
    await first;

    expect(recorder.startRecorder).toHaveBeenCalledTimes(1);
  });

  it('closes the microphone if the chat was left while it was starting', async () => {
    let ready: () => void = () => {};
    recorder.startRecorder.mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          ready = resolve;
        }),
    );

    const attempt = startRecording();
    await new Promise(resolve => setImmediate(resolve));
    await cancelRecording();
    ready();

    await expect(attempt).rejects.toThrow('cancelled');
    expect(recorder.stopRecorder).toHaveBeenCalled();
    expect(isRecording()).toBe(false);
    expect(recorder.addRecordBackListener).not.toHaveBeenCalled();
  });

  it('asks for the microphone on Android and stops if refused', async () => {
    Platform.OS = 'android';
    const request = jest
      .spyOn(PermissionsAndroid, 'request')
      .mockResolvedValue('denied');

    const attempt = startRecording();

    await expect(attempt).rejects.toBeInstanceOf(VoicePermissionError);
    expect(request).toHaveBeenCalledWith('android.permission.RECORD_AUDIO');
    expect(recorder.startRecorder).not.toHaveBeenCalled();
    expect(isRecording()).toBe(false);
  });

  it('records on Android once the microphone is allowed', async () => {
    Platform.OS = 'android';
    jest.spyOn(PermissionsAndroid, 'request').mockResolvedValue('granted');

    await startRecording();

    expect(recorder.startRecorder).toHaveBeenCalledTimes(1);
  });

  it('does not touch the microphone permission API on iOS', async () => {
    const request = jest.spyOn(PermissionsAndroid, 'request');
    await startRecording();
    expect(request).not.toHaveBeenCalled();
  });

  it('is not recording if the recorder fails to start', async () => {
    recorder.startRecorder.mockRejectedValueOnce(new Error('busy'));

    await expect(startRecording()).rejects.toThrow('busy');
    expect(isRecording()).toBe(false);
  });

  it('reports elapsed time, and the limit only once', async () => {
    const onTick = jest.fn();
    const onLimit = jest.fn();
    await startRecording({ onTick, onLimit });
    const tick = recorder.addRecordBackListener.mock.calls[0][0];

    tick({ currentPosition: 1500 });
    tick({ currentPosition: MAX_VOICE_MS });
    tick({ currentPosition: MAX_VOICE_MS + 100 });

    expect(onTick.mock.calls.map(call => call[0])).toEqual([
      1500,
      MAX_VOICE_MS,
      MAX_VOICE_MS + 100,
    ]);
    expect(onLimit).toHaveBeenCalledTimes(1);
  });
});

describe('stopRecording', () => {
  it('returns the recording as a media file with its length in the name', async () => {
    jest.useFakeTimers().setSystemTime(1_700_000_000_000);
    await startRecording();
    jest.setSystemTime(1_700_000_007_400);

    const voice = await stopRecording();

    expect(recorder.removeRecordBackListener).toHaveBeenCalled();
    expect(recorder.stopRecorder).toHaveBeenCalled();
    expect(voice).toEqual({
      uri: FILE,
      name: 'voice-1700000000000-7400ms.m4a',
      mime: 'audio/mp4',
      size: 24_000,
      kind: 'audio',
    });
    expect(isRecording()).toBe(false);
  });

  it('caps the length at the maximum', async () => {
    jest.useFakeTimers().setSystemTime(1_700_000_000_000);
    await startRecording();
    jest.setSystemTime(1_700_000_000_000 + MAX_VOICE_MS + 5000);

    expect((await stopRecording())?.name).toContain(`-${MAX_VOICE_MS}ms.`);
  });

  it('throws away a recording that is too short', async () => {
    jest.useFakeTimers().setSystemTime(1_700_000_000_000);
    await startRecording();
    jest.setSystemTime(1_700_000_000_000 + MIN_VOICE_MS - 1);

    expect(await stopRecording()).toBeNull();
    expect(fsFiles.has(FILE)).toBe(false);
  });

  it('does nothing when nothing is recording', async () => {
    expect(await stopRecording()).toBeNull();
    expect(recorder.stopRecorder).not.toHaveBeenCalled();
  });

  it('a second stop does not stop the recorder again', async () => {
    jest.useFakeTimers().setSystemTime(1_700_000_000_000);
    await startRecording();
    jest.setSystemTime(1_700_000_002_000);

    await Promise.all([stopRecording(), stopRecording()]);

    expect(recorder.stopRecorder).toHaveBeenCalledTimes(1);
  });
});

describe('cancelRecording', () => {
  it('stops the recorder and deletes the file', async () => {
    await startRecording();

    await cancelRecording();

    expect(recorder.stopRecorder).toHaveBeenCalled();
    expect(fsFiles.has(FILE)).toBe(false);
    expect(isRecording()).toBe(false);
  });

  it('does nothing when idle', async () => {
    await cancelRecording();
    expect(recorder.stopRecorder).not.toHaveBeenCalled();
  });
});
