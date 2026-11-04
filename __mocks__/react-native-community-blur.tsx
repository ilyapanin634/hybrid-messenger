// Stand-in for @react-native-community/blur: a plain View that keeps the
// blur props, so tests can check them.
import React from 'react';
import { View, type ViewProps } from 'react-native';

export const BlurView = (
  props: ViewProps & { blurType?: string; blurAmount?: number },
) => <View {...props} testID={props.testID ?? 'blur-view'} />;
