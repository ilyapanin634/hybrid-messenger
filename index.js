/**
 * @format
 */

// Первым: XMTP SDK ждёт глобальный Buffer (см. src/polyfills.ts).
import './src/polyfills';
// Должен загрузиться раньше всего, что импортирует ethers (см. WalletService).
import 'react-native-get-random-values';
import { AppRegistry } from 'react-native';
import App from './App';
import { name as appName } from './app.json';
import { registerNotificationBackgroundHandler } from './src/services/NotificationService';
import { registerPushBackgroundHandler } from './src/services/PushService';

registerNotificationBackgroundHandler();
registerPushBackgroundHandler();

AppRegistry.registerComponent(appName, () => App);
