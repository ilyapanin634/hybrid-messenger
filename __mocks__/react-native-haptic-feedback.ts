// Замена react-native-haptic-feedback (нативный модуль).
export const trigger = jest.fn();
export const HapticFeedbackTypes = {
  impactLight: 'impactLight',
  impactMedium: 'impactMedium',
};

export default { trigger };
