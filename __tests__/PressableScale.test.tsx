import React from 'react';
import { Text } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import PressableScale, {
  PRESSED_OPACITY,
  PRESSED_SCALE,
} from '../src/components/PressableScale';

const render = (
  props: Partial<React.ComponentProps<typeof PressableScale>>,
) => {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  act(() => {
    tree = ReactTestRenderer.create(
      <PressableScale testID="button" accessibilityLabel="Send" {...props}>
        <Text>Send</Text>
      </PressableScale>,
    );
  });
  return tree;
};

const button = (tree: ReactTestRenderer.ReactTestRenderer) =>
  tree.root.findByProps({ testID: 'button' });

it('renders its children and passes accessibility props through', () => {
  const tree = render({ accessibilityRole: 'button' });

  expect(tree.root.findByType(Text).props.children).toBe('Send');
  expect(button(tree).props.accessibilityLabel).toBe('Send');
  expect(button(tree).props.accessibilityRole).toBe('button');
});

it('calls onPress and onLongPress', () => {
  const onPress = jest.fn();
  const onLongPress = jest.fn();
  const tree = render({ onPress, onLongPress });

  act(() => button(tree).props.onPress());
  act(() => button(tree).props.onLongPress());

  expect(onPress).toHaveBeenCalledTimes(1);
  expect(onLongPress).toHaveBeenCalledTimes(1);
});

it("still calls the caller's onPressIn and onPressOut", () => {
  const onPressIn = jest.fn();
  const onPressOut = jest.fn();
  const tree = render({ onPressIn, onPressOut });

  act(() => button(tree).props.onPressIn({}));
  act(() => button(tree).props.onPressOut({}));

  expect(onPressIn).toHaveBeenCalled();
  expect(onPressOut).toHaveBeenCalled();
});

it('keeps the caller style and adds the animated opacity/scale (at rest: none)', () => {
  const tree = render({ style: { marginLeft: 8 } });
  // Внутренний анимированный Pressable получает [стиль вызывающего, анимированный стиль].
  const inner = tree.root.findAll(
    node => node.props.testID === 'button' && Array.isArray(node.props.style),
  )[0];
  const [own, animated] = inner.props.style;

  expect(own).toEqual({ marginLeft: 8 });
  expect(animated).toMatchObject({ opacity: 1, transform: [{ scale: 1 }] });
});

it('passes disabled through', () => {
  const tree = render({ disabled: true, onPress: jest.fn() });
  expect(button(tree).props.disabled).toBe(true);
});

it('presses visibly but subtly by default', () => {
  expect(PRESSED_SCALE).toBeGreaterThan(0.9);
  expect(PRESSED_SCALE).toBeLessThan(1);
  expect(PRESSED_OPACITY).toBeGreaterThan(0.5);
  expect(PRESSED_OPACITY).toBeLessThan(1);
});
