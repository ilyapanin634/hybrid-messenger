/**
 * @format
 */

// Must load before anything that imports ethers (see WalletService).
import 'react-native-get-random-values';
import { AppRegistry } from 'react-native';
import App from './App';
import { name as appName } from './app.json';
import { registerNotificationBackgroundHandler } from './src/services/NotificationService';

registerNotificationBackgroundHandler();

AppRegistry.registerComponent(appName, () => App);
