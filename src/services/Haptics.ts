import { trigger } from 'react-native-haptic-feedback';

// A light tap felt in the hand: sending a message, long-pressing a bubble.
// Follows the system setting (no vibration if the user turned haptics off)
// and falls back to a short vibration on phones without a haptic engine.
// Never throws: feedback must not break the action it accompanies.
export const hapticLight = (): void => {
  try {
    trigger('impactLight', {
      enableVibrateFallback: true,
      ignoreAndroidSystemSettings: false,
    });
  } catch {
    // No haptics on this device.
  }
};
