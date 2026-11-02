import {
  ACTION_WIDTH,
  OPEN_THRESHOLD,
  settleAfterSwipe,
} from '../src/components/chat/SwipeableRow';

describe('settleAfterSwipe', () => {
  it('opens after a long enough drag to the left', () => {
    expect(settleAfterSwipe(-OPEN_THRESHOLD)).toBe('open');
    expect(settleAfterSwipe(-ACTION_WIDTH)).toBe('open');
  });

  it('snaps back after a short drag or a drag to the right', () => {
    expect(settleAfterSwipe(-OPEN_THRESHOLD + 1)).toBe('closed');
    expect(settleAfterSwipe(0)).toBe('closed');
    expect(settleAfterSwipe(80)).toBe('closed');
  });
});
