// Чистая логика реакций и геолокации: карта реакций, XMTP-кодек реакций,
// формат [LOCATION:lat:lon], ссылки на карты и получение координат
// (react-native-geolocation-service замокан).
import { Linking, PermissionsAndroid, Platform } from 'react-native';
import Geolocation from 'react-native-geolocation-service';
import {
  MAX_REACTORS,
  REACTION_EMOJIS,
  parseReactions,
  serializeReactions,
  summarizeReactions,
  withReaction,
} from '../src/store/reactions';
import {
  HYBRID_REACTION_TYPE_ID,
  HybridReactionCodec,
} from '../src/services/HybridReactionCodec';
import {
  LocationPermissionError,
  LocationUnavailableError,
  encodeLocation,
  formatCoordinates,
  getCurrentLocation,
  mapsUrl,
  openInMaps,
  parseLocation,
  webMapsUrl,
} from '../src/services/LocationService';
import { LOCATION_PREVIEW, previewText } from '../src/store/messagePreview';

const ALICE = '0x1111111111111111111111111111111111111111';
const geo = Geolocation as unknown as {
  requestAuthorization: jest.Mock;
  getCurrentPosition: jest.Mock;
};

describe('reactions map', () => {
  it('offers ❤️ 👍 🔥 😂 😮', () => {
    expect(REACTION_EMOJIS).toEqual(['❤️', '👍', '🔥', '😂', '😮']);
  });

  it('one reaction per person: a new one replaces, null removes', () => {
    const one = withReaction(undefined, 'me', '❤️');
    expect(one).toEqual({ me: '❤️' });
    const two = withReaction(
      one,
      ALICE.toUpperCase().replace('0X', '0x'),
      '🔥',
    );
    expect(two).toEqual({ me: '❤️', [ALICE]: '🔥' });
    expect(withReaction(two, 'me', '👍')).toEqual({ me: '👍', [ALICE]: '🔥' });
    expect(withReaction(two, ALICE, null)).toEqual({ me: '❤️' });
    expect(withReaction({ me: '❤️' }, 'me', null)).toBeUndefined();
  });

  it('never mutates and ignores unknown emoji or reactors', () => {
    const before = { me: '❤️' };
    withReaction(before, 'me', '🔥');
    expect(before).toEqual({ me: '❤️' });
    expect(withReaction(before, 'me', 'lol')).toBe(before);
    expect(withReaction(before, 'not-an-address', '🔥')).toBe(before);
  });

  it('stops taking new reactors at the cap', () => {
    let reactions: Record<string, string> | undefined;
    for (let i = 0; i < MAX_REACTORS; i++) {
      reactions = withReaction(
        reactions,
        `0x${i.toString(16).padStart(40, '0')}`,
        '👍',
      );
    }
    const full = reactions!;
    expect(Object.keys(full)).toHaveLength(MAX_REACTORS);
    expect(withReaction(full, 'me', '❤️')).toBe(full);
  });

  it('round-trips through SQLite text and drops anything malformed', () => {
    const reactions = { me: '❤️', [ALICE]: '😂' };
    expect(parseReactions(serializeReactions(reactions))).toEqual(reactions);
    expect(serializeReactions(undefined)).toBeNull();
    expect(serializeReactions({})).toBeNull();
    expect(parseReactions(null)).toBeUndefined();
    expect(parseReactions('not json')).toBeUndefined();
    expect(parseReactions('[1,2]')).toBeUndefined();
    expect(
      parseReactions(
        JSON.stringify({ me: '❤️', evil: '🔥', [ALICE]: '<script>' }),
      ),
    ).toEqual({ me: '❤️' });
  });

  it('summarises into pills in menu order with counts and "mine"', () => {
    expect(
      summarizeReactions({
        me: '🔥',
        [ALICE]: '❤️',
        '0x2222222222222222222222222222222222222222': '🔥',
      }),
    ).toEqual([
      { emoji: '❤️', count: 1, mine: false },
      { emoji: '🔥', count: 2, mine: true },
    ]);
    expect(summarizeReactions(undefined)).toEqual([]);
  });
});

describe('HybridReactionCodec', () => {
  const codec = new HybridReactionCodec();
  const roundTrip = (content: unknown) =>
    codec.decode(codec.encode(content as never));

  it('has its own content type', () => {
    expect(HYBRID_REACTION_TYPE_ID).toBe('hybridmessenger.app/reaction:1.0');
    expect(codec.contentType.typeId).toBe('reaction');
    expect(codec.shouldPush()).toBe(false);
  });

  it('round-trips a reaction and lower-cases the author', () => {
    expect(
      roundTrip({
        messageId: 'msg-1',
        author: '0xABCDEF0123456789ABCDEF0123456789ABCDEF01',
        emoji: '❤️',
        action: 'added',
      }),
    ).toEqual({
      messageId: 'msg-1',
      author: '0xabcdef0123456789abcdef0123456789abcdef01',
      emoji: '❤️',
      action: 'added',
    });
    expect(
      roundTrip({ messageId: 'xmtp-id', emoji: '😮', action: 'removed' }),
    ).toEqual({ messageId: 'xmtp-id', emoji: '😮', action: 'removed' });
  });

  it.each([
    ['an emoji outside the set', { emoji: '💩' }],
    ['free text as emoji', { emoji: 'hello there' }],
    ['a bad action', { action: 'replaced' }],
    ['a bad author', { author: 'alice' }],
    ['an empty id', { messageId: '' }],
    ['a huge id', { messageId: 'x'.repeat(200) }],
  ])('refuses %s', (_label, change) => {
    expect(() =>
      roundTrip({
        messageId: 'msg-1',
        author: ALICE,
        emoji: '❤️',
        action: 'added',
        ...change,
      }),
    ).toThrow('Malformed reaction');
  });

  it('other XMTP apps see a readable fallback', () => {
    expect(
      codec.fallback({ messageId: 'm', emoji: '🔥', action: 'added' }),
    ).toBe('Реакция 🔥 на сообщение');
  });
});

describe('location format', () => {
  const MOSCOW = { latitude: 55.751244, longitude: 37.618423 };

  it('encodes as [LOCATION:lat:lon] and parses it back', () => {
    const text = encodeLocation(MOSCOW);
    expect(text).toBe('[LOCATION:55.751244:37.618423]');
    expect(parseLocation(text)).toEqual(MOSCOW);
    expect(parseLocation(' [LOCATION:-33.8688:151.2093] ')).toEqual({
      latitude: -33.8688,
      longitude: 151.2093,
    });
  });

  it.each([
    'see [LOCATION:1:2]',
    '[LOCATION:1:2] ok',
    '[LOCATION:91:0]',
    '[LOCATION:0:181]',
    '[LOCATION:abc:def]',
    '[LOCATION:1:2:3]',
    '[location:1:2]',
    '',
  ])('treats %j as plain text', text => {
    expect(parseLocation(text)).toBeNull();
  });

  it('refuses to encode impossible coordinates', () => {
    expect(() => encodeLocation({ latitude: 100, longitude: 0 })).toThrow();
    expect(() => encodeLocation({ latitude: NaN, longitude: 0 })).toThrow();
  });

  it('the chat list shows a label instead of the marker', () => {
    expect(previewText({ text: encodeLocation(MOSCOW) })).toBe(
      LOCATION_PREVIEW,
    );
    expect(previewText({ text: 'hello' })).toBe('hello');
  });

  it('formats coordinates for the card', () => {
    expect(formatCoordinates(MOSCOW)).toBe('55.751244, 37.618423');
  });

  it('opens Apple Maps on iOS and a geo: intent on Android', () => {
    expect(mapsUrl(MOSCOW, 'ios')).toBe(
      'maps://?ll=55.751244,37.618423&q=55.751244,37.618423',
    );
    expect(mapsUrl(MOSCOW, 'android')).toBe(
      'geo:55.751244,37.618423?q=55.751244,37.618423',
    );
    expect(webMapsUrl(MOSCOW)).toBe(
      'https://www.google.com/maps/search/?api=1&query=55.751244,37.618423',
    );
  });
});

describe('openInMaps', () => {
  afterEach(() => jest.restoreAllMocks());

  it('opens the maps app, or the web map when no app takes the link', async () => {
    const open = jest
      .spyOn(Linking, 'openURL')
      .mockRejectedValueOnce(new Error('no app'))
      .mockResolvedValueOnce(undefined);

    expect(await openInMaps({ latitude: 1, longitude: 2 })).toBe(true);
    expect(open).toHaveBeenCalledTimes(2);
    expect(open.mock.calls[1][0]).toMatch(/^https:\/\/www\.google\.com\/maps/);
  });

  it('never throws', async () => {
    jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('nothing'));

    expect(await openInMaps({ latitude: 1, longitude: 2 })).toBe(false);
    expect(await openInMaps({ latitude: 200, longitude: 2 })).toBe(false);
  });
});

describe('getCurrentLocation', () => {
  const originalOS = Platform.OS;

  beforeEach(() => {
    jest.clearAllMocks();
    geo.requestAuthorization.mockResolvedValue('granted');
    geo.getCurrentPosition.mockImplementation(success =>
      success({ coords: { latitude: 10.5, longitude: -20.25 }, timestamp: 0 }),
    );
  });

  afterEach(() => {
    Platform.OS = originalOS;
    jest.restoreAllMocks();
  });

  it('iOS: asks for "when in use" and resolves to the position', async () => {
    Platform.OS = 'ios';

    await expect(getCurrentLocation()).resolves.toEqual({
      latitude: 10.5,
      longitude: -20.25,
    });
    expect(geo.requestAuthorization).toHaveBeenCalledWith('whenInUse');
    expect(geo.getCurrentPosition.mock.calls[0][2]).toMatchObject({
      enableHighAccuracy: true,
      timeout: 15000,
    });
  });

  it('iOS: a refusal is a LocationPermissionError, no position asked', async () => {
    Platform.OS = 'ios';
    geo.requestAuthorization.mockResolvedValue('denied');

    await expect(getCurrentLocation()).rejects.toBeInstanceOf(
      LocationPermissionError,
    );
    expect(geo.getCurrentPosition).not.toHaveBeenCalled();
  });

  it('Android: asks for fine and coarse location together', async () => {
    Platform.OS = 'android';
    const request = jest
      .spyOn(PermissionsAndroid, 'requestMultiple')
      .mockResolvedValue({
        'android.permission.ACCESS_FINE_LOCATION': 'granted',
        'android.permission.ACCESS_COARSE_LOCATION': 'granted',
      } as never);

    await expect(getCurrentLocation()).resolves.toEqual({
      latitude: 10.5,
      longitude: -20.25,
    });
    expect(request).toHaveBeenCalledWith([
      'android.permission.ACCESS_FINE_LOCATION',
      'android.permission.ACCESS_COARSE_LOCATION',
    ]);
  });

  it('Android: "approximate only" is still enough', async () => {
    Platform.OS = 'android';
    jest.spyOn(PermissionsAndroid, 'requestMultiple').mockResolvedValue({
      'android.permission.ACCESS_FINE_LOCATION': 'denied',
      'android.permission.ACCESS_COARSE_LOCATION': 'granted',
    } as never);

    await expect(getCurrentLocation()).resolves.toBeDefined();
  });

  it('Android: refused both is a LocationPermissionError', async () => {
    Platform.OS = 'android';
    jest.spyOn(PermissionsAndroid, 'requestMultiple').mockResolvedValue({
      'android.permission.ACCESS_FINE_LOCATION': 'denied',
      'android.permission.ACCESS_COARSE_LOCATION': 'never_ask_again',
    } as never);

    await expect(getCurrentLocation()).rejects.toThrow(
      'Нет доступа к геолокации',
    );
  });

  it('a timeout or GPS off is a LocationUnavailableError without native text', async () => {
    Platform.OS = 'ios';
    geo.getCurrentPosition.mockImplementation((_success, failure) =>
      failure({ code: 3, message: 'internal /private/path' }),
    );

    const result = getCurrentLocation();

    await expect(result).rejects.toBeInstanceOf(LocationUnavailableError);
    await expect(result).rejects.toThrow(
      'Не удалось определить местоположение',
    );
  });

  it('code 1 from the native side means permission denied', async () => {
    Platform.OS = 'ios';
    geo.getCurrentPosition.mockImplementation((_success, failure) =>
      failure({ code: 1, message: 'denied' }),
    );

    await expect(getCurrentLocation()).rejects.toBeInstanceOf(
      LocationPermissionError,
    );
  });

  it('impossible coordinates from the device are refused', async () => {
    Platform.OS = 'ios';
    geo.getCurrentPosition.mockImplementation(success =>
      success({ coords: { latitude: 500, longitude: 0 }, timestamp: 0 }),
    );

    await expect(getCurrentLocation()).rejects.toBeInstanceOf(
      LocationUnavailableError,
    );
  });
});
