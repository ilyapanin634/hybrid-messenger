import { storeReady } from './store/useChatStore';

// Всё входящее (mesh и XMTP: сообщения, реакции, изменения групп) и
// создание группы пишется строго по одному. Причина — первые два сообщения
// от нового собеседника (или из новой группы), пришедшие почти одновременно,
// иначе создали бы ДВА чата. Очередь также ждёт первой загрузки стора из
// SQLite (storeReady): hydrate() заменяет чаты и сообщения в памяти и спрятал
// бы то, что успели добавить до него.
// Отдельный модуль, чтобы MessengerService, MessengerGroups и
// MessengerReactions делили одну очередь, не импортируя друг друга.

let receiveQueue: Promise<void> = Promise.resolve();

/**
 * Запускает `job` после всех задач, поставленных раньше. Промис завершается,
 * когда задача отработала, и никогда не отклоняется (в лог идёт только
 * причина ошибки).
 */
export const enqueueReceive = (job: () => Promise<void>): Promise<void> => {
  receiveQueue = receiveQueue
    .then(() => storeReady)
    .then(job)
    .catch(error => {
      console.warn(
        'Failed to store an incoming message:',
        error instanceof Error ? error.message : 'unknown error',
      );
    });
  return receiveQueue;
};
