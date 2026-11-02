import { Buffer } from 'buffer';

// A text message that carries the sender's own message id. XMTP gives every
// message its own id, which differs from the id the sender's app made for the
// same text when it first sent it over Bluetooth. Sending that id along lets
// the receiver recognise the XMTP copy of a message it already got by mesh.
// Clients that don't know this type show `fallback`, which is the plain text.

export type HybridText = { id: string; text: string };

export const HYBRID_TEXT_TYPE = {
  authorityId: 'hybridmessenger.app',
  typeId: 'text',
  versionMajor: 1,
  versionMinor: 0,
};

// How DecodedMessage.contentTypeId and the codec registry spell it.
export const HYBRID_TEXT_TYPE_ID = 'hybridmessenger.app/text:1.0';

const MAX_ID_LENGTH = 128;

export class HybridTextCodec {
  contentType = HYBRID_TEXT_TYPE;

  encode(content: HybridText) {
    return {
      type: HYBRID_TEXT_TYPE,
      parameters: {},
      content: new Uint8Array(Buffer.from(JSON.stringify(content), 'utf8')),
    };
  }

  decode(encoded: { content: Uint8Array }): HybridText {
    const parsed = JSON.parse(Buffer.from(encoded.content).toString('utf8'));
    if (
      typeof parsed?.id !== 'string' ||
      parsed.id.length === 0 ||
      parsed.id.length > MAX_ID_LENGTH ||
      typeof parsed.text !== 'string'
    ) {
      throw new Error('Malformed message');
    }
    return { id: parsed.id, text: parsed.text };
  }

  fallback(content: HybridText): string {
    return content.text;
  }

  shouldPush(): boolean {
    return true;
  }
}
