module.exports = {
  preset: '@react-native/jest-preset',
  // FlashList меряет родителя нативно; под Jest это даёт ему фиксированный размер.
  setupFiles: ['<rootDir>/node_modules/@shopify/flash-list/jestSetup.js'],
  // Reanimated 4 / worklets: под Jest подключаем их web-код (не нативный).
  resolver: '<rootDir>/node_modules/react-native-reanimated/jest/resolver.js',
  testPathIgnorePatterns: [
    '/node_modules/',
    '/everything-claude-code/',
    '/yay/',
  ],
  modulePathIgnorePatterns: [
    '<rootDir>/everything-claude-code/',
    '<rootDir>/yay/',
  ],
  transformIgnorePatterns: [
    'node_modules/(?!(@react-native|@react-navigation|@op-engineering|@shopify/flash-list|react-native|react-native-.+)/)',
  ],
  moduleNameMapper: {
    '^@op-engineering/op-sqlite$': '<rootDir>/__mocks__/op-sqlite.ts',
    '^react-native-keychain$': '<rootDir>/__mocks__/react-native-keychain.ts',
    '^@xmtp/react-native-sdk$': '<rootDir>/__mocks__/xmtp-react-native-sdk.ts',
    '^react-native-ble-plx$': '<rootDir>/__mocks__/react-native-ble-plx.ts',
    '^react-native-multi-ble-peripheral$':
      '<rootDir>/__mocks__/react-native-multi-ble-peripheral.ts',
    '^expo-file-system/legacy$':
      '<rootDir>/__mocks__/expo-file-system-legacy.ts',
    '^react-native-image-picker$':
      '<rootDir>/__mocks__/react-native-image-picker.ts',
    '^@react-native-documents/picker$':
      '<rootDir>/__mocks__/react-native-documents-picker.ts',
    '^react-native-audio-recorder-player$':
      '<rootDir>/__mocks__/react-native-audio-recorder-player.ts',
    '^@react-native-async-storage/async-storage$':
      '<rootDir>/__mocks__/async-storage.ts',
    '^expo-clipboard$': '<rootDir>/__mocks__/expo-clipboard.ts',
    '^@notifee/react-native$': '<rootDir>/__mocks__/notifee.ts',
    '^@react-native-firebase/app$':
      '<rootDir>/__mocks__/react-native-firebase-app.ts',
    '^@react-native-firebase/messaging$':
      '<rootDir>/__mocks__/react-native-firebase-messaging.ts',
    '^react-native-background-actions$':
      '<rootDir>/__mocks__/react-native-background-actions.ts',
    '^react-native-reanimated$':
      '<rootDir>/node_modules/react-native-reanimated/mock.js',
    '^react-native-haptic-feedback$':
      '<rootDir>/__mocks__/react-native-haptic-feedback.ts',
    '^@react-native-community/blur$':
      '<rootDir>/__mocks__/react-native-community-blur.tsx',
    '^react-native-geolocation-service$':
      '<rootDir>/__mocks__/react-native-geolocation-service.ts',
    '^react-native-fs$': '<rootDir>/__mocks__/react-native-fs.ts',
    '^react-native-share$': '<rootDir>/__mocks__/react-native-share.ts',
    '^react-native-compressor$':
      '<rootDir>/__mocks__/react-native-compressor.ts',
    '^react-native-video$': '<rootDir>/__mocks__/react-native-video.tsx',
    '^rn-emoji-keyboard$': '<rootDir>/__mocks__/rn-emoji-keyboard.tsx',
    '/ble/peripheralEvents$': '<rootDir>/__mocks__/peripheralEvents.ts',
    '^@react-native-community/netinfo$':
      '<rootDir>/node_modules/@react-native-community/netinfo/jest/netinfo-mock.js',
  },
};
