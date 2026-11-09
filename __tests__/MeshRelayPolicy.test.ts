import {
  ACTIVE_PROBE_COOLDOWN_MS,
  IDLE_PROBE_COOLDOWN_MS,
  MAX_CLOCK_SKEW_MS,
  RELAY_TTL_MS,
  acceptsHopCount,
  canForward,
  isFreshSignedTime,
  shouldProbePeer,
} from '../src/services/MeshRelayPolicy';
import { MAX_RELAY_HOPS } from '../src/services/MeshRelayCrypto';

const NOW = 1_800_000_000_000;

it('allows ten hops', () => {
  expect(MAX_RELAY_HOPS).toBe(10);
});

describe('TTL', () => {
  it('lasts 48 hours', () => {
    expect(RELAY_TTL_MS).toBe(48 * 60 * 60 * 1000);
  });
});

describe('signed send time at the recipient', () => {
  it('accepts a message within the TTL', () => {
    expect(isFreshSignedTime(NOW - RELAY_TTL_MS, NOW)).toBe(true);
  });

  it('allows for a clock that is slightly off', () => {
    expect(isFreshSignedTime(NOW + MAX_CLOCK_SKEW_MS, NOW)).toBe(true);
    expect(isFreshSignedTime(NOW - RELAY_TTL_MS - MAX_CLOCK_SKEW_MS, NOW)).toBe(
      true,
    );
  });

  it('rejects anything older, however many couriers carried it', () => {
    expect(
      isFreshSignedTime(NOW - RELAY_TTL_MS - MAX_CLOCK_SKEW_MS - 1, NOW),
    ).toBe(false);
  });

  it('rejects a time in the future', () => {
    expect(isFreshSignedTime(NOW + MAX_CLOCK_SKEW_MS + 1, NOW)).toBe(false);
  });
});

describe('hop limit', () => {
  it('forwards until the limit is reached', () => {
    expect(canForward(MAX_RELAY_HOPS - 1)).toBe(true);
    expect(canForward(MAX_RELAY_HOPS)).toBe(false);
  });

  it('accepts the last hop and drops anything beyond it', () => {
    expect(acceptsHopCount(MAX_RELAY_HOPS)).toBe(true);
    expect(acceptsHopCount(MAX_RELAY_HOPS + 1)).toBe(false);
  });
});

describe('how often a neighbour is asked again', () => {
  it('always asks a phone it has not met', () => {
    expect(shouldProbePeer(undefined, NOW, false)).toBe(true);
  });

  it('waits longer when there is nothing to pass on', () => {
    const justUnder = NOW - ACTIVE_PROBE_COOLDOWN_MS + 1;
    expect(shouldProbePeer(justUnder, NOW, true)).toBe(false);
    expect(shouldProbePeer(NOW - ACTIVE_PROBE_COOLDOWN_MS, NOW, true)).toBe(
      true,
    );
    expect(shouldProbePeer(NOW - ACTIVE_PROBE_COOLDOWN_MS, NOW, false)).toBe(
      false,
    );
    expect(shouldProbePeer(NOW - IDLE_PROBE_COOLDOWN_MS, NOW, false)).toBe(
      true,
    );
  });
});
