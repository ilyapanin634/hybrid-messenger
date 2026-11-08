import UIKit
import FirebaseCore
internal import Expo

@main
class AppDelegate: ExpoAppDelegate {
  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    // Без GoogleService-Info.plist configure() роняет приложение при запуске.
    if Bundle.main.url(forResource: "GoogleService-Info", withExtension: "plist") != nil {
      FirebaseApp.configure()
    }
    return true
  }
}
