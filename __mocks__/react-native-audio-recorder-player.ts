// Замена Nitro-модуля записи звука: Jest не умеет его загружать. Тесты достают
// переданные ему слушатели из вызовов jest.fn() и дёргают их вручную.
export enum AudioSourceAndroidType {
  MIC = 1,
}
export enum OutputFormatAndroidType {
  MPEG_4 = 2,
}
export enum AudioEncoderAndroidType {
  AAC = 3,
}
export enum AVEncoderAudioQualityIOSType {
  low = 0x20,
}

const AudioRecorderPlayer = {
  startRecorder: jest.fn(async (uri?: string) => uri ?? ''),
  stopRecorder: jest.fn(
    async () => 'file:///data/documents/media/recording.m4a',
  ),
  addRecordBackListener: jest.fn(),
  removeRecordBackListener: jest.fn(),
  startPlayer: jest.fn(async (uri?: string) => uri ?? ''),
  stopPlayer: jest.fn(async () => ''),
  pausePlayer: jest.fn(async () => ''),
  resumePlayer: jest.fn(async () => ''),
  addPlayBackListener: jest.fn(),
  addPlaybackEndListener: jest.fn(),
};

export default AudioRecorderPlayer;
