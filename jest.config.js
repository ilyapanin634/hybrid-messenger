module.exports = {
  preset: '@react-native/jest-preset',
  testPathIgnorePatterns: ['/node_modules/', '/everything-claude-code/', '/yay/'],
  modulePathIgnorePatterns: ['<rootDir>/everything-claude-code/', '<rootDir>/yay/'],
  transformIgnorePatterns: [
    'node_modules/(?!(@react-native|@react-navigation|@op-engineering|react-native|react-native-.+)/)',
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
    '^rn-emoji-keyboard$': '<rootDir>/__mocks__/rn-emoji-keyboard.tsx',
    '/ble/peripheralEvents$': '<rootDir>/__mocks__/peripheralEvents.ts',
    '^@react-native-community/netinfo$':
      '<rootDir>/node_modules/@react-native-community/netinfo/jest/netinfo-mock.js',
  },
};
