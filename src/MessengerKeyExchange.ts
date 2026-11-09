import * as XMTPService from './services/XMTPService';
import { DatabaseService } from './services/DatabaseService';
import { isOnline } from './services/NetworkService';
import { loadWallet } from './services/WalletService';
import {
  shouldAnnounceKey,
  shouldReplyWithKey,
} from './services/MeshRelayPolicy';
import { publicKeyMatchesAddress } from './services/WalletKeyCodec';

// ─── Обмен ключами кошельков через XMTP. Как устроено и почему так ───────
//
// Пока есть интернет, телефоны заранее передают друг другу публичные ключи.
// Ключ ложится в mesh_peers, тот же, что и после встречи по Bluetooth, и
// «Вышка» может запечатать конверт для человека, которого никогда не видела.
//
// Когда: при открытии личного чата и после успешной отправки через XMTP. Один
// раз на собеседника, пока ключ не получен, — не чаще раза в сутки (у человека
// может быть другое XMTP-приложение, и он не ответит никогда).
//
// Незнакомец. Ключ принимаем от любого: он проверяется по адресу, а первое
// текстовое сообщение незнакомца и так создаёт целый чат. Но отвечаем только
// тем, с кем чат уже есть: иначе любой мог бы проверить, что приложение
// сейчас запущено.
//
// Сообщение с ключом никогда не создаёт чат, не даёт уведомления и не
// показывается. Ошибки не мешают ни отправке, ни приёму, поэтому функции здесь
// не отклоняются.

type KeyDecision = (
  announcedAt: number | null,
  now: number,
  hasPeerKey: boolean,
) => boolean;

// Открытие чата и отправка часто совпадают; второе сообщение было бы лишним.
const inFlight = new Set<string>();

const exchange = async (
  address: string,
  shouldSend: KeyDecision,
): Promise<void> => {
  const peer = address.toLowerCase();
  if (inFlight.has(peer)) {
    return;
  }
  inFlight.add(peer);
  try {
    if (!(await isOnline())) {
      return;
    }
    const [announcedAt, peerKey] = await Promise.all([
      DatabaseService.getKeyAnnouncedAt(address),
      DatabaseService.getPeerKey(address),
    ]);
    const now = Date.now();
    if (!shouldSend(announcedAt, now, peerKey !== null)) {
      return;
    }
    const { client } = await XMTPService.initializeXMTP();
    const wallet = await loadWallet();
    await XMTPService.sendWalletKey(client, address, {
      publicKey: wallet.signingKey.compressedPublicKey.slice(2),
      wantsKey: peerKey === null,
    });
    await DatabaseService.setKeyAnnouncedAt(address, now);
  } catch (error) {
    // Только причина: без адреса и ключа.
    console.warn(
      'Wallet key not exchanged:',
      error instanceof Error ? error.message : 'unknown error',
    );
  } finally {
    inFlight.delete(peer);
  }
};

/** Передаёт собеседнику наш ключ, если это ещё нужно. Не отклоняется. */
export const announceWalletKey = (address: string): Promise<void> =>
  exchange(address, shouldAnnounceKey);

/**
 * Сохраняет ключ, пришедший по XMTP, и при необходимости отвечает своим.
 * Вызывать только изнутри очереди приёма. Ответ не ждём: зависшая сеть не должна
 * останавливать приём сообщений. Не отклоняется.
 */
export const receiveWalletKey = async (
  incoming: XMTPService.IncomingXMTPMessage,
  options: { chatExists: boolean; history?: boolean },
): Promise<void> => {
  const key = incoming.walletKey;
  if (!key) {
    return;
  }
  if (!publicKeyMatchesAddress(key.publicKey, incoming.from)) {
    console.warn('Dropped a wallet key that does not match its sender');
    return;
  }
  try {
    await DatabaseService.savePeerKey(incoming.from, key.publicKey);
  } catch {
    console.warn('Could not save a wallet key');
    return;
  }
  if (key.wantsKey && options.chatExists && !options.history) {
    exchange(incoming.from, (announcedAt, now) =>
      shouldReplyWithKey(announcedAt, now, incoming.sentAt),
    );
  }
};
