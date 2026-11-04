// Stand-in for react-native-haptic-feedback (a native module).
export const trigger = jest.fn();
export const HapticFeedbackTypes = {
  impactLight: 'impactLight',
  impactMedium: 'impactMedium',
};

export default { trigger };
