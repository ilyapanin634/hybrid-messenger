import { Buffer } from 'buffer';
import { isAddress } from 'ethers';
import { isReactionEmoji } from '../store/reactions';

// ─── Реакция как отдельный тип контента XMTP. Почему не текст ────────────
//
// В задаче был пример `[REACTION:message_id:emoji]` текстом. Мы отправляем
// то же самое (id сообщения + эмодзи), но своим типом контента
// `hybridmessenger.app/reaction:1.0`, а не обычным текстом, потому что:
//   • текст «[REACTION:…]» другие XMTP-приложения показали бы собеседнику
//     как непонятное сообщение, а у нашего типа есть человеческий fallback;
//   • обычное сообщение, которое случайно (или нарочно) так выглядит, не
//     должно превращаться в реакцию — тип контента нельзя подделать, просто
//     набрав текст;
//   • поля проверяются при декодировании (закрытый набор эмодзи, длины).
//
// Ссылка на сообщение. XMTP даёт сообщению свой id, а у нас у каждого
// сообщения есть id приложения отправителя (HybridText). Поэтому реакция
// ссылается на пару (автор, id приложения автора): у автора сообщение лежит
// под этим id, у остальных — под `mesh-<автор>-<id>` (senderMessageId), и
// каждый получатель находит его у себя. Для сообщений без нашего id
// (файлы, сообщения из других XMTP-приложений) ссылка — XMTP-id (без
// author); она сработает у тех, кто хранит сообщение как `xmtp-<id>`.

export type HybridReaction = {
  // id сообщения в приложении автора (или его XMTP-id, если `author` нет).
  messageId: string;
  // Адрес автора сообщения в нижнем регистре.
  author?: string;
  emoji: string;
  action: 'added' | 'removed';
};

export const HYBRID_REACTION_TYPE = {
  authorityId: 'hybridmessenger.app',
  typeId: 'reaction',
  versionMajor: 1,
  versionMinor: 0,
};

export const HYBRID_REACTION_TYPE_ID = 'hybridmessenger.app/reaction:1.0';

const MAX_ID_LENGTH = 128;

export class HybridReactionCodec {
  contentType = HYBRID_REACTION_TYPE;

  encode(content: HybridReaction) {
    return {
      type: HYBRID_REACTION_TYPE,
      parameters: {},
      content: new Uint8Array(Buffer.from(JSON.stringify(content), 'utf8')),
    };
  }

  decode(encoded: { content: Uint8Array }): HybridReaction {
    const parsed = JSON.parse(Buffer.from(encoded.content).toString('utf8'));
    if (
      typeof parsed?.messageId !== 'string' ||
      parsed.messageId.length === 0 ||
      parsed.messageId.length > MAX_ID_LENGTH ||
      (parsed.author !== undefined &&
        (typeof parsed.author !== 'string' || !isAddress(parsed.author))) ||
      !isReactionEmoji(parsed.emoji) ||
      (parsed.action !== 'added' && parsed.action !== 'removed')
    ) {
      throw new Error('Malformed reaction');
    }
    return {
      messageId: parsed.messageId,
      ...(parsed.author ? { author: parsed.author.toLowerCase() } : {}),
      emoji: parsed.emoji,
      action: parsed.action,
    };
  }

  fallback(content: HybridReaction): string {
    return content.action === 'added'
      ? `Реакция ${content.emoji} на сообщение`
      : 'Реакция снята';
  }

  // Ради реакции пуш не нужен.
  shouldPush(): boolean {
    return false;
  }
}
