import { trigger } from 'react-native-haptic-feedback';
import { hapticLight } from '../src/services/Haptics';

const triggerMock = trigger as jest.Mock;

beforeEach(() => triggerMock.mockReset());

it('plays a light impact that respects the system setting', () => {
  hapticLight();

  expect(triggerMock).toHaveBeenCalledWith('impactLight', {
    enableVibrateFallback: true,
    ignoreAndroidSystemSettings: false,
  });
});

it('never throws when the device has no haptics', () => {
  triggerMock.mockImplementation(() => {
    throw new Error('no haptics');
  });

  expect(() => hapticLight()).not.toThrow();
});
