// Замена @react-native-community/blur: обычный View, который сохраняет пропсы
// размытия, чтобы тесты могли их проверить.
import React from 'react';
import { View, type ViewProps } from 'react-native';

export const BlurView = (
  props: ViewProps & { blurType?: string; blurAmount?: number },
) => <View {...props} testID={props.testID ?? 'blur-view'} />;
