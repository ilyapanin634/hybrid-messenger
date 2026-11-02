import { Buffer } from 'buffer';
import {
  HYBRID_TEXT_TYPE,
  HYBRID_TEXT_TYPE_ID,
  HybridTextCodec,
} from '../src/services/HybridTextCodec';

const codec = new HybridTextCodec();

it('names its type the way XMTP spells content type ids', () => {
  const { authorityId, typeId, versionMajor, versionMinor } = HYBRID_TEXT_TYPE;
  expect(`${authorityId}/${typeId}:${versionMajor}.${versionMinor}`).toBe(
    HYBRID_TEXT_TYPE_ID,
  );
  expect(codec.contentType).toBe(HYBRID_TEXT_TYPE);
});

it('round-trips the id and the text, including non-ASCII', () => {
  const content = { id: 'msg-1-abc', text: 'Привет 👋 **hi**' };

  const encoded = codec.encode(content);

  expect(encoded.type).toBe(HYBRID_TEXT_TYPE);
  expect(encoded.content).toBeInstanceOf(Uint8Array);
  expect(codec.decode(encoded)).toEqual(content);
});

it('falls back to the plain text for apps that do not know the type', () => {
  expect(codec.fallback({ id: 'x', text: 'hello' })).toBe('hello');
});

it.each([
  ['not json', 'nope'],
  ['no id', JSON.stringify({ text: 'a' })],
  ['empty id', JSON.stringify({ id: '', text: 'a' })],
  ['long id', JSON.stringify({ id: 'x'.repeat(129), text: 'a' })],
  ['no text', JSON.stringify({ id: 'a' })],
  ['wrong types', JSON.stringify({ id: 1, text: 2 })],
])('rejects malformed content (%s)', (_name, raw) => {
  expect(() =>
    codec.decode({ content: new Uint8Array(Buffer.from(raw)) }),
  ).toThrow();
});
