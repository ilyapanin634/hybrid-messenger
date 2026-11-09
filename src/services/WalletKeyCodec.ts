import { Buffer } from 'buffer';
import { computeAddress } from 'ethers';

// ─── Публичный ключ кошелька как тип контента XMTP. Почему так ───────────
//
// «Вышка» запечатывает конверт на ключ кошелька получателя, а XMTP этот ключ
// не показывает. Раньше узнать его можно было только при встрече по Bluetooth,
// поэтому первое сообщение незнакомому получателю курьерам не передавалось.
//
// Подпись здесь не нужна: адрес кошелька — это хэш его публичного ключа,
// поэтому ключ проверяется сам (publicKeyMatchesAddress). Подсунуть свой ключ
// вместо чужого нельзя, кто бы ни прислал сообщение.
//
// Отдельный тип, а не текст: сообщение нельзя подделать, просто набрав его, и
// оно не появляется в чате. У других XMTP-приложений fallback пуст.

export type WalletKeyMessage = {
  // Сжатый ключ secp256k1 в hex без 0x, как в mesh_peers.
  publicKey: string;
  // У отправителя нет нашего ключа, и он просит прислать его.
  wantsKey: boolean;
};

export const WALLET_KEY_TYPE = {
  authorityId: 'hybridmessenger.app',
  typeId: 'wallet-key',
  versionMajor: 1,
  versionMinor: 0,
};

export const WALLET_KEY_TYPE_ID = 'hybridmessenger.app/wallet-key:1.0';

const COMPRESSED_KEY = /^0[23][0-9a-f]{64}$/;

/** Принадлежит ли ключ этому адресу. Точка вне кривой тоже даёт false. */
export const publicKeyMatchesAddress = (
  publicKey: string,
  address: string,
): boolean => {
  try {
    return (
      computeAddress(`0x${publicKey}`).toLowerCase() === address.toLowerCase()
    );
  } catch {
    return false;
  }
};

export class WalletKeyCodec {
  contentType = WALLET_KEY_TYPE;

  encode(content: WalletKeyMessage) {
    return {
      type: WALLET_KEY_TYPE,
      parameters: {},
      content: new Uint8Array(Buffer.from(JSON.stringify(content), 'utf8')),
    };
  }

  decode(encoded: { content: Uint8Array }): WalletKeyMessage {
    const parsed = JSON.parse(Buffer.from(encoded.content).toString('utf8'));
    if (
      typeof parsed?.publicKey !== 'string' ||
      !COMPRESSED_KEY.test(parsed.publicKey) ||
      typeof parsed.wantsKey !== 'boolean'
    ) {
      throw new Error('Malformed wallet key');
    }
    return { publicKey: parsed.publicKey, wantsKey: parsed.wantsKey };
  }

  // Служебное сообщение: другим приложениям показывать нечего.
  fallback(_content: WalletKeyMessage): undefined {
    return undefined;
  }

  shouldPush(): boolean {
    return false;
  }
}
