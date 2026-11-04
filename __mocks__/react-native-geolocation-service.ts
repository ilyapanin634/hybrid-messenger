// Замена react-native-geolocation-service (нативный модуль). Что вернёт
// getCurrentPosition, тесты задают через mockImplementation.
const Geolocation = {
  requestAuthorization: jest.fn(async () => 'granted'),
  getCurrentPosition: jest.fn(
    (
      success: (position: {
        coords: { latitude: number; longitude: number };
        timestamp: number;
      }) => void,
    ) =>
      success({
        coords: { latitude: 55.751244, longitude: 37.618423 },
        timestamp: 0,
      }),
  ),
  watchPosition: jest.fn(() => 0),
  clearWatch: jest.fn(),
  stopObserving: jest.fn(),
};

export const PositionError = {
  PERMISSION_DENIED: 1,
  POSITION_UNAVAILABLE: 2,
  TIMEOUT: 3,
  PLAY_SERVICE_NOT_AVAILABLE: 4,
  SETTINGS_NOT_SATISFIED: 5,
  INTERNAL_ERROR: -1,
};

export default Geolocation;
