// Замена react-native-video (нативный плеер): View, сохраняющий пропсы, и
// `seek`, доступный через ref. Тесты вызывают onEnd/onError из пропсов.
import React, { useImperativeHandle } from 'react';
import { View } from 'react-native';

export const mockSeek = jest.fn();

const Video = React.forwardRef<unknown, Record<string, unknown>>(
  (props, ref) => {
    useImperativeHandle(ref, () => ({ seek: mockSeek }));
    return <View {...props} />;
  },
);

export default Video;
