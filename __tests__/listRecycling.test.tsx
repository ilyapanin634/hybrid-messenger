// FlashList recycles row components: the same mounted component gets the
// props of another message or chat. Nothing that belongs to one item may
// carry over to the next (audit regression tests).
import React from 'react';
import { Text } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import MessageBubble from '../src/components/chat/MessageBubble';
import type { ChatItem } from '../src/components/chat/chatItems';
import type { Message } from '../src/store/useChatStore';

const message = (id: string, text: string): Message => ({
  id,
  chatId: 'c1',
  text,
  senderId: '0xd8Da6BF26964Af9d7eeD9E10C3C4A5F7B0e1f1a3',
  timestamp: 1_700_000_000_000,
  status: 'sent',
});

const item = (m: Message): ChatItem =>
  ({
    type: 'message',
    key: m.id,
    message: m,
    isMine: false,
    isFirstInGroup: true,
    isLastInGroup: true,
  } as ChatItem);

const bubble = (
  m: Message,
  onShown: (id: string) => void,
  animateIn = false,
) => (
  <MessageBubble
    item={item(m) as never}
    peerName="Alice"
    animateIn={animateIn}
    onShown={onShown}
  />
);

it('reports every message it shows, not only the first one it was mounted for', () => {
  const onShown = jest.fn();
  let tree!: ReactTestRenderer.ReactTestRenderer;
  act(() => {
    tree = ReactTestRenderer.create(bubble(message('a', 'first'), onShown));
  });
  // Recycled: same component instance, another message.
  act(() => tree.update(bubble(message('b', 'second'), onShown)));

  expect(onShown.mock.calls.map(call => call[0])).toEqual(['a', 'b']);
  act(() => tree.unmount());
});

it('does not carry a revealed spoiler over to another message', () => {
  const onShown = jest.fn();
  let tree!: ReactTestRenderer.ReactTestRenderer;
  act(() => {
    tree = ReactTestRenderer.create(
      bubble(message('a', 'see ||secret one||'), onShown),
    );
  });
  const spoiler = () => tree.root.findByProps({ testID: 'spoiler' });
  act(() => spoiler().props.onPress());
  expect(spoiler().props.accessibilityLabel).toBe('secret one');

  act(() => tree.update(bubble(message('b', 'see ||secret two||'), onShown)));

  // The new message's spoiler starts hidden.
  expect(spoiler().props.accessibilityLabel).toBe('Hidden text, tap to reveal');
  expect(
    tree.root
      .findAllByType(Text)
      .some(node => node.props.children === 'secret two'),
  ).toBe(true);
  act(() => tree.unmount());
});
