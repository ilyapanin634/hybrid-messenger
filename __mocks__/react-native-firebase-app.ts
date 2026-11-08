// Замена @react-native-firebase/app. По умолчанию Firebase не настроен (как без
// google-services.json); тесты пушей подставляют приложение через mockReturnValue.
export const getApps = jest.fn((): unknown[] => []);
