import React from 'react';
import { Text } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import MessageStatusIcon from '../src/components/chat/MessageStatusIcon';
import type { MessageStatus } from '../src/store/useChatStore';

const render = (status: MessageStatus) => {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  act(() => {
    tree = ReactTestRenderer.create(<MessageStatusIcon status={status} />);
  });
  const dots = tree.root
    .findAll(node => node.props.testID === 'status-dot', {
      deep: true,
    })
    .filter(node => typeof node.type !== 'string');
  return { tree, dots };
};

it.each([
  ['pending', 0, 'Sending'],
  ['sent', 1, 'Sent'],
  ['mesh', 1, 'Sent via Bluetooth'],
  ['read', 2, 'Read'],
  ['failed', 0, 'Not sent'],
  ['searching', 0, 'Отправлено в эфир (поиск пути)'],
] as const)('%s shows %i dot(s)', (status, dotCount, label) => {
  const { tree, dots } = render(status);

  expect(dots).toHaveLength(dotCount);
  expect(
    tree.root.findByProps({ testID: `status-${status}` }).props
      .accessibilityLabel,
  ).toBe(label);
});

it('spells out that a message is still looking for a path', () => {
  const { tree } = render('searching');
  const texts = tree.root.findAllByType(Text).map(node => node.props.children);
  expect(texts).toContain('Отправлено в эфир (поиск пути)');
});

it('shows the red "!" only when sending failed', () => {
  const texts = (status: MessageStatus) =>
    render(status)
      .tree.root.findAll(node => node.props.children === '!')
      .filter(node => typeof node.type !== 'string');

  expect(texts('failed').length).toBeGreaterThan(0);
  expect(texts('sent')).toHaveLength(0);
});
