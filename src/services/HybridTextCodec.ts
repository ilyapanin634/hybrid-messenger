import { Buffer } from 'buffer';

// Текстовое сообщение со «своим» id отправителя. XMTP присваивает каждому
// сообщению собственный id, и он не совпадает с тем, что приложение
// отправителя дало этому же тексту при первой отправке по Bluetooth. Передавая
// наш id вместе с текстом, получатель узнаёт XMTP-копию сообщения, которое уже
// пришло по mesh. Клиенты, не знающие этот тип, показывают `fallback`, то есть
// просто текст.

export type HybridText = { id: string; text: string };

export const HYBRID_TEXT_TYPE = {
  authorityId: 'hybridmessenger.app',
  typeId: 'text',
  versionMajor: 1,
  versionMinor: 0,
};

// Так тип записан в DecodedMessage.contentTypeId и в реестре кодеков.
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
